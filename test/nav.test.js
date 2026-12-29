import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_NOW_MODE,
  MINE_ORIGINS,
  ALL_ORIGINS,
  parseRoute,
  shortcutHash,
  parseShowOthers,
  visibleOrigins,
  normalizeOrigin,
  filterWorkflowsByOrigin,
  normalizeNowMode,
  prepareNowList,
} from '../public/nav.js';

test('parseRoute defaults to the start page when hash is empty or unknown, and preserves old hashes', () => {
  assert.deepEqual(parseRoute(''), { screen: 'companies', view: 'companies', routineTab: null });
  assert.deepEqual(parseRoute('#'), { screen: 'companies', view: 'companies', routineTab: null });
  assert.deepEqual(parseRoute('#chat'), { screen: 'chat', view: 'chat', routineTab: null });
  assert.deepEqual(parseRoute('#unknown'), { screen: 'companies', view: 'companies', routineTab: null });
  assert.deepEqual(parseRoute('#agents'), { screen: 'now', view: 'agents', routineTab: null });
  assert.deepEqual(parseRoute('#now'), { screen: 'now', view: 'agents', routineTab: null });
  assert.deepEqual(parseRoute('#team'), { screen: 'team', view: 'team', routineTab: null });
  assert.deepEqual(parseRoute('#flows'), { screen: 'routines', view: 'flows', routineTab: 'flows' });
  assert.deepEqual(parseRoute('#routines'), { screen: 'routines', view: 'flows', routineTab: 'flows' });
  assert.deepEqual(parseRoute('#tasks'), { screen: 'routines', view: 'tasks', routineTab: 'tasks' });
});

test('shortcutHash maps 1 to 5 to screens unless typing or holding modifiers', () => {
  assert.equal(shortcutHash('1'), '#companies');
  assert.equal(shortcutHash('2'), '#chat');
  assert.equal(shortcutHash('3'), '#agents');
  assert.equal(shortcutHash('4'), '#team');
  assert.equal(shortcutHash('5'), '#flows');
  assert.equal(shortcutHash('6'), null);
  assert.equal(shortcutHash('a'), null);

  assert.equal(shortcutHash('1', { activeTag: 'INPUT' }), null);
  assert.equal(shortcutHash('2', { activeTag: 'textarea' }), null);
  assert.equal(shortcutHash('3', { activeTag: 'SELECT' }), null);
  assert.equal(shortcutHash('4', { isContentEditable: true }), null);
  assert.equal(shortcutHash('1', { ctrlKey: true }), null);
  assert.equal(shortcutHash('2', { metaKey: true }), null);
  assert.equal(shortcutHash('3', { altKey: true }), null);
  assert.equal(shortcutHash('4', { activeTag: 'BUTTON' }), '#team');
});

test('a team agent is listed by its name, not by the prompt it received', () => {
  const [item] = prepareNowList([{ id: '1', kind: 'session', title: 'You are "critico", one agent in a team that works together.' }]);
  assert.equal(item.name, 'critico (time)');
});

test('parseShowOthers defaults to false and only enables on explicit "true"', () => {
  assert.equal(parseShowOthers(null), false);
  assert.equal(parseShowOthers(undefined), false);
  assert.equal(parseShowOthers(''), false);
  assert.equal(parseShowOthers('all'), false);
  assert.equal(parseShowOthers('false'), false);
  assert.equal(parseShowOthers('true'), true);
});

test('PC schedule hides installed programs and Windows tasks by default, even if old origin was "all" or "app"', () => {
  const workflows = [
    { id: '1', origin: { type: 'ai' } },
    { id: '2', origin: { type: 'script' } },
    { id: '3', origin: { type: 'app' } },
    { id: '4', origin: { type: 'windows' } },
  ];

  assert.deepEqual(visibleOrigins(false), MINE_ORIGINS);
  assert.deepEqual(visibleOrigins(true), ALL_ORIGINS);

  assert.equal(normalizeOrigin('all', false), 'all');
  assert.equal(normalizeOrigin('ai', false), 'ai');
  assert.equal(normalizeOrigin('app', false), 'all');
  assert.equal(normalizeOrigin('windows', false), 'all');
  assert.equal(normalizeOrigin('app', true), 'app');

  const defaultResult = filterWorkflowsByOrigin(workflows, { origin: 'all', showOthers: false });
  assert.deepEqual(defaultResult.map((w) => w.id), ['1', '2']);
  // Does not mutate input array
  assert.equal(workflows.length, 4);

  const clampedResult = filterWorkflowsByOrigin(workflows, { origin: 'windows', showOthers: false });
  assert.deepEqual(clampedResult.map((w) => w.id), ['1', '2']);

  const aiOnly = filterWorkflowsByOrigin(workflows, { origin: 'ai', showOthers: false });
  assert.deepEqual(aiOnly.map((w) => w.id), ['1']);

  const allShown = filterWorkflowsByOrigin(workflows, { origin: 'all', showOthers: true });
  assert.deepEqual(allShown.map((w) => w.id), ['1', '2', '3', '4']);

  const windowsShown = filterWorkflowsByOrigin(workflows, { origin: 'windows', showOthers: true });
  assert.deepEqual(windowsShown.map((w) => w.id), ['4']);
});

test('normalizeNowMode defaults to list and accepts map', () => {
  assert.equal(DEFAULT_NOW_MODE, 'list');
  assert.equal(normalizeNowMode(null), 'list');
  assert.equal(normalizeNowMode(''), 'list');
  assert.equal(normalizeNowMode('other'), 'list');
  assert.equal(normalizeNowMode('list'), 'list');
  assert.equal(normalizeNowMode('map'), 'map');
});

test('prepareNowList sorts working first, supports activeOnly, and returns copies without mutating input', () => {
  const items = [
    { id: 'a', kind: 'session', project: 'beta', title: 'Idle one', type: 'assistant', activity: 'done', target: '' },
    { id: 'b', kind: 'session', project: 'alpha', title: 'Waiter', type: 'assistant', activity: 'waiting', target: '' },
    { id: 'c', kind: 'subagent', project: 'zeta', title: 'Reader', type: 'researcher', activity: 'reading', target: 'app.js' },
    { id: 'w:t1', kind: 'task', project: 'alpha', activity: 'scheduled', workflow: { id: 't1', name: 'Nightly', enabled: true, triggers: [] } },
  ];
  const snapshot = JSON.stringify(items);

  const full = prepareNowList(items);
  assert.deepEqual(full.map((row) => row.id), ['c', 'b', 'w:t1', 'a']);
  assert.equal(full[0].project, 'zeta');
  assert.equal(full[0].name, 'Reader');
  assert.equal(full[0].role, 'researcher');
  assert.equal(full[0].target, 'app.js');
  assert.equal(full[2].name, 'Nightly');
  assert.equal(full[2].kind, 'task');

  const active = prepareNowList(items, { activeOnly: true });
  assert.deepEqual(active.map((row) => row.id), ['c', 'b']);

  assert.equal(JSON.stringify(items), snapshot);
});
