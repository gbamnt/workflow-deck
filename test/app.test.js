import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
let app;
let base;

before(async () => {
  const adapter = createDemoAdapter({ tickMs: 0 });
  app = createApp({ adapter, publicDir: PUBLIC_DIR, token: 'test-token' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(() => app.close());

const list = async () => (await fetch(`${base}/api/workflows`)).json();
const find = async (name) => (await list()).workflows.find((w) => w.name === name);
const send = (method, path, { body, headers = {} } = {}) => fetch(`${base}${path}`, {
  method,
  headers: { 'x-wd-token': 'test-token', origin: base, ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const url = (workflow, suffix) => `/api/workflows/${encodeURIComponent(workflow.id)}/${suffix}`;

test('serves the dashboard with a strict content security policy', async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await response.text(), /Workflow Deck/);
});

test('does not serve files outside the public folder', async () => {
  const response = await fetch(`${base}/..%2Fpackage.json`);
  assert.equal(response.status, 404);
});

test('rejects requests with a foreign Host header', async () => {
  const status = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port: app.server.address().port, path: '/api/session', headers: { host: 'evil.example' } },
      (response) => { response.resume(); resolve(response.statusCode); });
  });
  assert.equal(status, 421);
});

test('rejects writes without the session token or from another origin', async () => {
  const workflow = await find('Log cleanup');
  const noToken = await fetch(`${base}${url(workflow, 'enable')}`, { method: 'POST' });
  assert.equal(noToken.status, 403);
  const crossOrigin = await send('POST', url(workflow, 'enable'), { headers: { origin: 'http://evil.example' } });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await find('Log cleanup')).enabled, false);
});

test('runs and stops a workflow', async () => {
  const workflow = await find('AI news radar');
  assert.equal((await send('POST', url(workflow, 'run'))).status, 200);
  assert.equal((await find('AI news radar')).status, 'running');
  assert.equal((await send('POST', url(workflow, 'run'))).status, 409);
  assert.equal((await send('POST', url(workflow, 'stop'))).status, 200);
  assert.equal((await find('AI news radar')).lastRun.ok, false);
});

test('enables a disabled workflow and returns the new snapshot', async () => {
  const workflow = await find('Log cleanup');
  const response = await send('POST', url(workflow, 'enable'));
  const body = await response.json();
  const updated = body.snapshot.workflows.find((w) => w.id === workflow.id);
  assert.equal(updated.status, 'scheduled');
  assert.ok(updated.nextRun);
});

test('replaces, adds and removes schedules', async () => {
  const workflow = await find('Nightly backup');
  const replaced = await send('PUT', url(workflow, 'triggers/0'), { body: { kind: 'weekly', time: '04:15', daysOfWeek: ['Fri'] } });
  assert.equal(replaced.status, 200);
  assert.equal((await find('Nightly backup')).triggers[0].kind, 'weekly');

  await send('PUT', url(workflow, 'triggers/1'), { body: { kind: 'interval', time: '00:00', everyMinutes: 20 } });
  assert.equal((await find('Nightly backup')).triggers.length, 2);

  assert.equal((await send('DELETE', url(workflow, 'triggers/1'))).status, 200);
  assert.equal((await find('Nightly backup')).triggers.length, 1);
});

test('returns a clear error for invalid input and unknown ids', async () => {
  const workflow = await find('Nightly backup');
  const invalid = await send('PUT', url(workflow, 'triggers/0'), { body: { kind: 'daily', time: '99:99' } });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /time/);
  assert.equal((await send('PUT', url(workflow, 'triggers/9'), { body: { kind: 'daily', time: '01:00' } })).status, 404);
  assert.equal((await send('POST', '/api/workflows/nope/run')).status, 404);
});

test('streams a snapshot over server-sent events', async () => {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { signal: controller.signal });
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('event: snapshot')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  controller.abort();
  assert.match(text, /event: snapshot/);
});
