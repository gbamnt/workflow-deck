import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daysFromMask, mapTask, mapTrigger } from '../server/adapters/windows-map.js';
import { classify, createOriginResolver } from '../server/origin.js';

const task = (overrides = {}) => ({
  name: 'Sample', path: '\\', state: 'Ready', description: '',
  lastRun: '2026-01-01T09:00:00', nextRun: '2026-01-02T09:00:00', lastResult: 0,
  triggers: [], actions: [], ...overrides,
});

test('daysFromMask orders days Monday first', () => {
  assert.deepEqual(daysFromMask(1 | 2 | 16), ['Mon', 'Thu', 'Sun']);
  assert.deepEqual(daysFromMask(null), []);
});

test('mapTrigger recognizes each schedule kind', () => {
  assert.equal(mapTrigger({ type: 'Daily', start: '2026-01-01T06:00:00', daysInterval: 1 }).kind, 'daily');
  assert.deepEqual(mapTrigger({ type: 'Weekly', start: '2026-01-01T06:00:00', daysOfWeek: 2 }).daysOfWeek, ['Mon']);
  assert.equal(mapTrigger({ type: 'Time', start: '2026-01-01T06:00:00' }).kind, 'once');
  const repeating = mapTrigger({ type: 'Time', start: '2026-01-01T06:00:00', repeatMinutes: 10 });
  assert.equal(repeating.kind, 'interval');
  assert.equal(repeating.everyMinutes, 10);
  assert.equal(repeating.time, '06:00');
});

test('mapTrigger marks system triggers as not editable', () => {
  const logon = mapTrigger({ type: 'Logon', start: '' });
  assert.equal(logon.editable, false);
  assert.equal(logon.time, null);
  assert.equal(mapTrigger({ type: 'Something' }).kind, 'other');
});

test('mapTask derives status from state and next run', () => {
  assert.equal(mapTask(task()).status, 'scheduled');
  assert.equal(mapTask(task({ nextRun: null })).status, 'ready');
  assert.equal(mapTask(task({ state: 'Disabled' })).status, 'disabled');
  assert.equal(mapTask(task({ state: 'Disabled' })).nextRun, null);
  const running = mapTask(task({ state: 'Running', lastResult: 267009 }));
  assert.equal(running.status, 'running');
  assert.equal(running.startedAt, '2026-01-01T09:00:00');
  assert.equal(running.lastRun.ok, null);
});

test('mapTask reports failures and never-run tasks', () => {
  assert.equal(mapTask(task({ lastResult: 1 })).lastRun.ok, false);
  assert.equal(mapTask(task({ lastResult: 267011 })).lastRun, null);
});

test('mapTask flags Microsoft system tasks as read-only', () => {
  assert.equal(mapTask(task({ path: '\\Microsoft\\Windows\\' })).readOnly, true);
  const own = mapTask(task({ path: '\\Studio\\' }));
  assert.equal(own.readOnly, false);
  assert.equal(own.folder, '\\Studio');
  assert.equal(own.id, '\\Studio\\Sample');
});

test('mapTask does not report a refused duplicate start as a failure', () => {
  // 0x800710E0: Windows refused to start a second instance of a task that is already running.
  const refused = mapTask(task({ state: 'Running', lastResult: 2147946720 }));
  assert.equal(refused.lastRun.ok, null);
  assert.equal(refused.startedAt, null, 'lastRun is the refused attempt, not the real start');
  assert.equal(mapTask(task({ lastResult: 2147946720 })).lastRun.ok, false);
});

test('mapTask treats a task stopped on request as neutral', () => {
  assert.equal(mapTask(task({ lastResult: 267014 })).lastRun.ok, null);
});

const flow = (command, args = '', extra = {}) => ({ id: '\\x', name: 'x', folder: '\\', description: '', actions: [{ command, args, ...extra }] });
const noFiles = { exists: () => false, readText: () => '' };

test('classify tells installed programs and Windows apart from personal scripts', () => {
  assert.deepEqual(classify(flow('"C:\\Program Files (x86)\\Common Files\\Adobe\\ARM\\AdobeARM.exe"'), noFiles), { type: 'app', label: 'Adobe' });
  assert.deepEqual(classify(flow('%localappdata%\\Microsoft\\OneDrive\\Updater.exe'), noFiles), { type: 'app', label: 'OneDrive' });
  assert.equal(classify(flow('C:/Program Files (x86)/Ubisoft/Launcher/upc.exe'), noFiles).label, 'Ubisoft');
  assert.equal(classify(flow('C:\\Program Files\\NVIDIA Corporation\\App\\app.exe'), noFiles).label, 'NVIDIA');
  assert.equal(classify(flow('C:\\WINDOWS\\system32\\msfeedssync.exe'), noFiles).type, 'windows');
  assert.deepEqual(classify(flow('conhost.exe', '--headless powershell.exe -File "E:\\work\\backup\\run.ps1"'), noFiles), { type: 'script', label: 'backup' });
});

test('classify recognizes AI work from the project or the script, not from folder names', () => {
  const project = { exists: (path) => path === 'E:\\Claude\\studio\\CLAUDE.md', readText: () => '' };
  assert.deepEqual(classify(flow('powershell.exe', '-File E:\\Claude\\studio\\jobs\\daily.ps1'), project), { type: 'script', label: 'studio' });
  // A folder called like an AI is only a folder name.
  const paths = { exists: () => false, readText: () => String.raw`$cofre = 'E:\\Claude'` };
  assert.equal(classify(flow('powershell.exe', '-File C:\\scripts\\watch.ps1'), paths).type, 'script');
  assert.equal(classify(flow('powershell.exe', '-File E:\\Claude\\other\\daily.ps1'), noFiles).type, 'script');
  const calls = { exists: () => false, readText: () => 'gemini --prompt "hi"' };
  assert.equal(classify(flow('node.exe', 'dist\\server.js', { workdir: 'E:\\office' }), calls).type, 'ai');
});

test('a manual origin wins and can be cleared', () => {
  const origins = createOriginResolver({ files: noFiles });
  const workflow = flow('C:\\Program Files\\Acme\\acme.exe');
  origins.set('\\x', 'ai');
  assert.deepEqual(origins.resolve(workflow), { type: 'ai', label: 'Acme', manual: true });
  origins.set('\\x', null);
  assert.equal(origins.resolve(workflow).type, 'app');
  assert.throws(() => origins.set('\\x', 'nope'), /Unknown origin/);
});

test('classify names the project, not the folder that collects all projects', () => {
  const hub = { exists: (path) => path === 'E:\\Claude\\CLAUDE.md', readText: () => '' };
  assert.equal(classify(flow('powershell.exe', '-File E:\\Claude\\studio\\jobs\\daily.ps1'), hub).label, 'studio');
  assert.equal(classify(flow('powershell.exe', '-File E:\\Claude\\scripts\\daily.ps1'), hub).label, 'Claude');
});
