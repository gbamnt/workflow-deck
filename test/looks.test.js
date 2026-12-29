import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatStore } from '../server/chat/store.js';
import { createLookService } from '../server/looks/service.js';
import { createNetworkService } from '../server/network/service.js';
import { LOOK_OPTIONS } from '../public/looks.js';
import { parseRoute } from '../public/nav.js';

test('keeps the look of each agent and reads it back after a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-looks-'));
  const file = join(dir, 'looks.json');
  createLookService({ file }).set('ana', { hair: 'long', skin: '#c8956d', accessory: 'glasses' });
  assert.deepEqual(createLookService({ file }).list().looks.ana, { hair: 'long', skin: '#c8956d', accessory: 'glasses' });
  createLookService({ file }).set('ana', {});
  assert.deepEqual(createLookService({ file }).list().looks, {});
  rmSync(dir, { recursive: true, force: true });
});

test('refuses values that are not among the options', () => {
  const looks = createLookService({});
  assert.throws(() => looks.set('ana', { skin: 'url(http://x)' }), (e) => e.code === 'look_invalid');
  assert.throws(() => looks.set('ana', { wings: 'yes' }), (e) => e.code === 'look_invalid');
  assert.throws(() => looks.set('__proto__', { hair: 'long' }), (e) => e.code === 'look_invalid');
  for (const [field, values] of Object.entries(LOOK_OPTIONS)) {
    for (const value of values) looks.set('bia', { [field]: value });
  }
});

test('the team list carries its members and each member keeps its skills', () => {
  const net = createNetworkService({ store: createChatStore(), runner: { subscribe() {}, list: () => [] } });
  net.create({ folder: '.', title: 't', nodes: [{ name: 'ana', role: 'plans', provider: 'claude', skills: ['tdd', 'seo'] }] });
  const [team] = net.list().networks;
  assert.deepEqual(team.members, [{ name: 'ana', role: 'plans', provider: 'claude', agent: 'assistant', status: 'idle' }]);
  assert.deepEqual(net.get(team.id).nodes[0].skills, ['tdd', 'seo']);
  assert.throws(() => net.create({ folder: '.', nodes: [{ name: 'a', skills: ['1', '2', '3', '4', '5'] }] }), (e) => e.code === 'network_nodes_invalid');
});

test('the companies screen has its own address', () => {
  assert.equal(parseRoute('#companies').view, 'companies');
});
