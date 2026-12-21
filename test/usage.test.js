import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createUsageSource } from '../server/agents/usage.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const LATER = NOW / 1000 + 3600;

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'wd-usage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = {
    home: join(root, '.claude'),
    config: join(root, '.claude.json'),
    tapDir: join(root, 'tap'),
    codexHome: join(root, '.codex'),
    antigravityRoot: join(root, 'antigravity'),
  };
  await mkdir(paths.home, { recursive: true });
  await mkdir(paths.tapDir, { recursive: true });
  return paths;
}

const tapFile = (paths, data) => writeFile(join(paths.tapDir, '.claude.json'), JSON.stringify({ configDir: paths.home, ...data }));
const read = (paths) => createUsageSource({ ...paths, now: () => NOW }).snapshot();

test('returns no accounts when nothing was recorded', async (t) => {
  const paths = await sandbox(t);
  assert.deepEqual(await read(paths), { accounts: [] });
});

test('reports what is left of the Claude windows', async (t) => {
  const paths = await sandbox(t);
  await tapFile(paths, {
    fetchedAt: NOW - 1000,
    five_hour: { utilization: 23, resets_at: LATER },
    seven_day: { utilization: 53, resets_at: LATER },
  });

  const [claude] = (await read(paths)).accounts;

  assert.equal(claude.provider, 'claude');
  assert.equal(claude.stale, false);
  assert.deepEqual(claude.windows.map((w) => [w.minutes, w.free]), [[300, 77], [10080, 47]]);
  assert.equal(claude.windows[0].resetsAt, new Date(LATER * 1000).toISOString());
});

test('keeps the newest of the statusline file and the /usage cache', async (t) => {
  const paths = await sandbox(t);
  await tapFile(paths, { fetchedAt: NOW - 60_000, five_hour: { utilization: 10, resets_at: LATER } });
  await writeFile(paths.config, JSON.stringify({
    cachedUsageUtilization: {
      fetchedAtMs: NOW - 1000,
      utilization: { five_hour: { utilization: 40, resets_at: '2026-12-17T13:00:00+00:00' } },
    },
  }));

  const [claude] = (await read(paths)).accounts;

  assert.equal(claude.windows[0].free, 60);
});

test('does not invent a number for a window that has already renewed', async (t) => {
  const paths = await sandbox(t);
  await tapFile(paths, { fetchedAt: NOW - 45 * 60_000, five_hour: { utilization: 90, resets_at: NOW / 1000 - 1 } });

  const [claude] = (await read(paths)).accounts;

  assert.equal(claude.windows[0].free, null);
  assert.equal(claude.windows[0].resetsAt, null);
  assert.equal(claude.stale, true);
});

test('ignores the statusline file of another account and broken files', async (t) => {
  const paths = await sandbox(t);
  await writeFile(join(paths.tapDir, 'other.json'), JSON.stringify({ configDir: join(paths.home, 'x'), fetchedAt: NOW, five_hour: { utilization: 1 } }));
  await writeFile(join(paths.tapDir, 'broken.json'), '{');

  assert.deepEqual(await read(paths), { accounts: [] });
});

test('reads the last limit ChatGPT wrote in its newest session', async (t) => {
  const paths = await sandbox(t);
  const day = join(paths.codexHome, 'sessions', '2026', '12', '17');
  await mkdir(day, { recursive: true });
  const line = (used) => JSON.stringify({
    timestamp: new Date(NOW - 1000).toISOString(),
    payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 43200, resets_at: LATER }, secondary: null } },
  });
  await writeFile(join(day, 'rollout-a.jsonl'), `${line(5)}\n${line(12)}\n{"cut`);

  const [codex] = (await read(paths)).accounts;

  assert.equal(codex.provider, 'chatgpt');
  assert.deepEqual(codex.windows.map((w) => [w.minutes, w.free]), [[43200, 88]]);
});

const QUOTA = {
  response: {
    groups: [
      { displayName: 'Gemini 3 Pro', buckets: [
        { window: '5h', remainingFraction: 0.8, resetTime: '2026-12-17T13:00:00Z' },
        { window: 'weekly', remainingFraction: 0.5, resetTime: '2026-12-20T00:00:00Z' },
      ] },
      { displayName: 'Claude Sonnet', buckets: [{ window: '5h', remainingFraction: 0.1, resetTime: '2026-12-17T13:00:00Z' }] },
    ],
  },
};

/** A stand-in for the local server the Antigravity app runs while it is open. */
async function fakeAntigravity(t, paths, { token = 'tok' } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, token: req.headers['x-codeium-csrf-token'] });
    const ok = req.headers['x-codeium-csrf-token'] === token && req.url.endsWith('/RetrieveUserQuotaSummary');
    res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(ok ? QUOTA : {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await mkdir(join(paths.antigravityRoot, 'daemon'), { recursive: true });
  await writeFile(join(paths.antigravityRoot, 'daemon', 'hub_1.json'), JSON.stringify({ httpPort: server.address().port, csrfToken: 'tok' }));
  return { seen, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('shows what is left of the Google AI limits, leaving out the Claude models Antigravity also offers', async (t) => {
  const paths = await sandbox(t);
  const app = await fakeAntigravity(t, paths);

  const [google] = (await read(paths)).accounts;

  assert.equal(google.provider, 'google');
  assert.deepEqual(google.windows.map((w) => [w.minutes, w.free]), [[300, 80], [10080, 50]]);
  assert.equal(google.windows[0].resetsAt, '2026-12-17T13:00:00.000Z');
  assert.equal(app.seen[0].token, 'tok');
});

test('keeps the last Google numbers, marked old, once Antigravity is closed', async (t) => {
  const paths = await sandbox(t);
  const app = await fakeAntigravity(t, paths);
  let now = NOW;
  const source = createUsageSource({ ...paths, now: () => now, googleEveryMs: 0 });
  await source.snapshot();
  await app.close();
  now += 45 * 60_000;

  const [google] = (await source.snapshot()).accounts;

  assert.deepEqual(google.windows.map((w) => w.free), [80, 50]);
  assert.equal(google.stale, true);
});

test('skips Antigravity entirely when it was never installed, and ignores stale hub files', async (t) => {
  const paths = await sandbox(t);
  assert.deepEqual(await read(paths), { accounts: [] });
  await mkdir(join(paths.antigravityRoot, 'daemon'), { recursive: true });
  await writeFile(join(paths.antigravityRoot, 'daemon', 'hub_9.json'), JSON.stringify({ httpPort: 1, csrfToken: 'x' }));
  await writeFile(join(paths.antigravityRoot, 'daemon', 'hub_8.json'), '{');

  assert.deepEqual(await read(paths), { accounts: [] });
});
