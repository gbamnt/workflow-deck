import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';
import { createChatService } from '../server/chat/service.js';
import { createChatStore } from '../server/chat/store.js';
import { createDemoRunner } from '../server/agents/runner.js';

// The only protection left on changes: they must come from the dashboard's own page.
let app;
let base;
let folder;

before(async () => {
  folder = mkdtempSync(join(tmpdir(), 'wd-own-page-'));
  const chat = createChatService({ store: createChatStore({ dir: null }), runner: createDemoRunner() });
  app = createApp({ adapter: createDemoAdapter({ tickMs: 0 }), chat, publicDir: tmpdir(), token: 'test-token' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
  rmSync(folder, { recursive: true, force: true });
});

const call = (path, { method = 'GET', body, headers = {} } = {}) => fetch(`${base}/api/${path}`, {
  method,
  headers: { 'x-wd-token': 'test-token', ...headers },
  body: body && JSON.stringify(body),
});

test('a change is accepted only when the browser says it came from this page', async () => {
  assert.equal((await call('chat', { method: 'POST', body: {} })).status, 403, 'no Origin');
  for (const origin of ['http://evil.example', 'http://127.0.0.1:1', 'http://localhost:1', 'null']) {
    assert.equal((await call('chat', { method: 'POST', body: {}, headers: { origin } })).status, 403, origin);
  }
  assert.equal((await call('chat', { method: 'POST', body: {}, headers: { origin: base, 'sec-fetch-site': 'same-site' } })).status, 403);
  assert.equal((await call('chat', { method: 'POST', body: {}, headers: { origin: base, 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('the session token is not handed to other sites, but a second launch can still find the deck', async () => {
  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await fetch(`${base}/api/session`, { headers: { 'sec-fetch-site': site } })).status, 403, site);
  }
  assert.equal((await fetch(`${base}/api/session`, { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await fetch(`${base}/api/session`)).status, 200);
});

test('file editing turns on with no code to type', async () => {
  const own = { origin: base };
  const created = await (await call('chat', { method: 'POST', body: { folder }, headers: own })).json();
  const updated = await call(`chat/${created.conversation.id}`, { method: 'PUT', body: { allowEdit: true }, headers: own });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).conversation.allowEdit, true);
  assert.equal((await call('chat/unlock', { method: 'POST', body: { pin: '000000' }, headers: own })).status, 404);
});
