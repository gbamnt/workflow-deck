import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createEmptyAdapter } from '../server/adapters/none.js';
import { findRunningDeck } from '../server/running.js';
import { NotFoundError } from '../server/errors.js';

const readJson = async (path) => JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'));

async function serve(body, status = 200) {
  const server = http.createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

const session = (demo) => ({ token: 'abc', version: '0.1.0', source: { id: demo ? 'demo' : 'windows', demo } });

test('without a task scheduler the list is empty and nothing can be run', async () => {
  const adapter = createEmptyAdapter();

  assert.deepEqual(await adapter.list(), []);
  assert.equal(adapter.id, 'none');
  assert.equal(adapter.demo, false);
  await assert.rejects(adapter.run('x'), NotFoundError);
});

test('a dashboard already open on the port is found, so a second one is not started', async () => {
  const deck = await serve(session(false));
  try {
    assert.equal(await findRunningDeck(deck.port, { demo: false }), `http://127.0.0.1:${deck.port}`);
    assert.equal(await findRunningDeck(deck.port, { demo: true }), null);
  } finally {
    await deck.close();
  }
});

test('another program on the port is not mistaken for the dashboard', async () => {
  for (const [body, status] of [['not json', 200], [{ hello: true }, 200], [session(false), 404]]) {
    const other = await serve(body, status);
    try {
      assert.equal(await findRunningDeck(other.port, { demo: false }), null);
    } finally {
      await other.close();
    }
  }
});

test('the plugin, its marketplace and the package agree on name and version', async () => {
  const [pkg, plugin, market] = await Promise.all(
    ['package.json', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json'].map(readJson),
  );
  const command = await readFile(new URL('../commands/open.md', import.meta.url), 'utf8');

  assert.equal(plugin.name, pkg.name);
  assert.equal(plugin.version, pkg.version);
  assert.deepEqual(market.plugins.map((item) => [item.name, item.source]), [[pkg.name, './']]);
  assert.match(command, /\$\{CLAUDE_PLUGIN_ROOT\}\/server\/index\.js/);
});
