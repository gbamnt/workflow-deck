// How much of each plan is left, read only from files the tools already write on this computer.
// No credentials and no network. Sources: the /usage cache of Claude Code, the statusline capture
// of Habblaud when it is installed, and the session files of the Codex CLI.
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const STALE_AFTER_MS = 30 * 60_000;
const FIVE_HOURS = 300;
const WEEK = 10_080;
const TAIL_BYTES = 256 * 1024;
const CODEX_FILES_TRIED = 5;

const toEpochMs = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? null : parsed;
};

const readJson = async (file) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
};

const list = async (dir) => {
  try { return await readdir(dir); } catch { return []; }
};

const windowOf = (minutes, used, resetsAt) => (Number.isFinite(used) && Number.isFinite(minutes)
  ? { minutes, used: Math.min(100, Math.max(0, used)), resetsAt: toEpochMs(resetsAt) }
  : null);

function claudeReading(raw, fetchedAt) {
  const windows = [[raw?.five_hour, FIVE_HOURS], [raw?.seven_day, WEEK]]
    .map(([item, minutes]) => windowOf(minutes, item?.utilization, item?.resets_at))
    .filter(Boolean);
  return windows.length && Number.isFinite(fetchedAt) ? { fetchedAt, windows } : null;
}

const samePath = (a, b) => {
  const normal = (path) => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));
  return normal(a) === normal(b);
};

async function readClaude({ home, config, tapDir }) {
  const cache = (await readJson(config))?.cachedUsageUtilization;
  const taps = await Promise.all((await list(tapDir)).filter((name) => name.endsWith('.json'))
    .map((name) => readJson(join(tapDir, name))));
  const readings = [
    claudeReading(cache?.utilization, cache?.fetchedAtMs),
    ...taps.filter((tap) => typeof tap?.configDir === 'string' && samePath(tap.configDir, home))
      .map((tap) => claudeReading(tap, tap.fetchedAt)),
  ].filter(Boolean);
  return readings.sort((a, b) => b.fetchedAt - a.fetchedAt)[0] ?? null;
}

/** Session files are filed as year/month/day, so the newest ones are found without listing them all. */
async function newestSessions(dir, depth, wanted) {
  const names = (await list(dir)).sort().reverse();
  if (depth === 0) {
    const files = await Promise.all(names.filter((name) => name.endsWith('.jsonl')).map(async (name) => {
      const file = join(dir, name);
      return { file, changed: (await stat(file).catch(() => null))?.mtimeMs ?? 0 };
    }));
    return files.sort((a, b) => b.changed - a.changed).slice(0, wanted).map((item) => item.file);
  }
  const found = [];
  for (const name of names) {
    if (found.length >= wanted) break;
    found.push(...await newestSessions(join(dir, name), depth - 1, wanted - found.length));
  }
  return found;
}

async function tailOf(file) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

function codexReading(line) {
  if (!line.includes('"rate_limits"')) return null;
  try {
    const record = JSON.parse(line);
    const limits = record.payload?.rate_limits;
    const windows = [limits?.primary, limits?.secondary]
      .map((item) => windowOf(item?.window_minutes, item?.used_percent, item?.resets_at))
      .filter(Boolean);
    const fetchedAt = toEpochMs(record.timestamp);
    return windows.length && fetchedAt ? { fetchedAt, windows } : null;
  } catch {
    return null;
  }
}

async function readCodex({ codexHome }) {
  for (const file of await newestSessions(join(codexHome, 'sessions'), 3, CODEX_FILES_TRIED)) {
    const lines = (await tailOf(file).catch(() => '')).split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const reading = codexReading(lines[i]);
      if (reading) return reading;
    }
  }
  return null;
}

/*
 * Google: the Antigravity app runs a small server on this computer while it is open, and its limits
 * come from there. The port and the access code are in <root>/daemon/hub_<n>.json, and the code is
 * sent only to 127.0.0.1. Many old hub files pile up, so only the newest few are tried.
 */
const HUBS_TRIED = 5;
const HUB_TIMEOUT_MS = 2000;
const GOOGLE_EVERY_MS = 60_000;
const NOT_GOOGLE = /claude|gpt/i;
const QUOTA_URL_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';

async function newestHubs(root) {
  const dir = join(root, 'daemon');
  const files = await Promise.all((await list(dir)).filter((name) => /^hub_\d+\.json$/.test(name)).map(async (name) => {
    const file = join(dir, name);
    return { hub: await readJson(file), changed: (await stat(file).catch(() => null))?.mtimeMs ?? 0 };
  }));
  return files
    .filter(({ hub }) => Number.isInteger(hub?.httpPort) && hub.httpPort > 0 && hub.httpPort < 65_536 && typeof hub.csrfToken === 'string' && hub.csrfToken)
    .sort((a, b) => b.changed - a.changed)
    .slice(0, HUBS_TRIED)
    .map(({ hub }) => hub);
}

async function askHub(hub) {
  const response = await fetch(`http://127.0.0.1:${hub.httpPort}${QUOTA_URL_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': hub.csrfToken },
    body: '{}',
    signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Antigravity answered ${response.status}`);
  return response.json();
}

/** Where a model family has several groups, the window that is closest to running out is the one that matters. */
function googleReading(body, fetchedAt) {
  const tightest = new Map();
  for (const group of body?.response?.groups ?? []) {
    if (NOT_GOOGLE.test(group?.displayName ?? '')) continue;
    for (const bucket of group?.buckets ?? []) {
      const minutes = bucket?.window === '5h' ? FIVE_HOURS : bucket?.window === 'weekly' ? WEEK : null;
      // The service leaves a zero out, so a missing fraction means the window is used up.
      const left = typeof bucket?.remainingFraction === 'number' ? Math.min(1, Math.max(0, bucket.remainingFraction)) : 0;
      const item = windowOf(minutes, (1 - left) * 100, bucket?.resetTime);
      if (item && item.used >= (tightest.get(minutes)?.used ?? -1)) tightest.set(minutes, item);
    }
  }
  const windows = [...tightest.values()].sort((a, b) => a.minutes - b.minutes);
  return windows.length ? { fetchedAt, windows } : null;
}

/** A renewed window has an unknown use, so it is shown as unknown rather than as full. */
function toAccount(provider, reading, now) {
  return {
    provider,
    fetchedAt: new Date(reading.fetchedAt).toISOString(),
    stale: now - reading.fetchedAt > STALE_AFTER_MS,
    windows: reading.windows.map(({ minutes, used, resetsAt }) => {
      const renewed = resetsAt !== null && resetsAt <= now;
      return {
        minutes,
        free: renewed ? null : Math.round(100 - used),
        resetsAt: renewed || resetsAt === null ? null : new Date(resetsAt).toISOString(),
      };
    }),
  };
}

export function createUsageSource({ home, config, tapDir, codexHome, antigravityRoot = null, googleEveryMs = GOOGLE_EVERY_MS, now = Date.now }) {
  // The limits only come while Antigravity is open, so the last ones are kept and shown as old after that.
  let google = null;
  let googleTriedAt = -Infinity;

  async function readGoogle() {
    if (!antigravityRoot || now() - googleTriedAt < googleEveryMs) return google;
    googleTriedAt = now();
    for (const hub of await newestHubs(antigravityRoot)) {
      try {
        google = googleReading(await askHub(hub), now()) ?? google;
        if (google) break;
      } catch {
        // A hub file left behind by an Antigravity that was closed: try the next one.
      }
    }
    return google;
  }

  return {
    async snapshot() {
      const [claude, codex, gemini] = await Promise.all([readClaude({ home, config, tapDir }), readCodex({ codexHome }), readGoogle()]);
      const found = [['claude', claude], ['chatgpt', codex], ['google', gemini]].filter(([, reading]) => reading);
      return { accounts: found.map(([provider, reading]) => toAccount(provider, reading, now())) };
    },
  };
}

export function createDemoUsage(now = Date.now) {
  const at = (minutes) => new Date(now() + minutes * 60_000).toISOString();
  const resets = [at(150), at(3 * 1440)];
  return {
    async snapshot() {
      return {
        accounts: [{
          provider: 'claude',
          fetchedAt: at(0),
          stale: false,
          windows: [{ minutes: FIVE_HOURS, free: 72, resetsAt: resets[0] }, { minutes: WEEK, free: 41, resetsAt: resets[1] }],
        }],
      };
    },
  };
}
