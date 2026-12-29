import { createTerminal } from '../server/terminal.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';
import { readLogRecords } from '../server/agents/log.js';
import { createProviders } from '../server/agents/providers.js';
import { createRunner } from '../server/agents/runner.js';
import { startFolder } from '../server/agents/source.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const SESSION = '11111111-2222-3333-4444-555555555555';

const said = (role, content) => ({ type: role, timestamp: '2026-01-01T10:00:00Z', message: { content } });

test('the log shows requests, steps and tasks, but never tool output or secrets', () => {
  const log = readLogRecords([
    said('user', 'fix it, key=abc123secret'),
    said('user', '<system-reminder>noise</system-reminder>'),
    said('assistant', [
      { type: 'text', text: 'Looking.' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat .env', description: 'Read settings' } },
      { type: 'tool_use', id: 't2', name: 'TaskCreate', input: { subject: 'Fix the bug' } },
    ]),
    said('user', [
      { type: 'tool_result', tool_use_id: 't1', content: 'PASSWORD=hunter2', is_error: true },
      { type: 'tool_result', tool_use_id: 't2', content: 'Task #7 created successfully' },
    ]),
    said('assistant', [{ type: 'tool_use', id: 't3', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } }]),
  ]);
  assert.deepEqual(log.lines.map((line) => line.kind), ['prompt', 'text', 'step', 'step', 'step']);
  assert.equal(log.lines[0].text, 'fix it, •••');
  assert.deepEqual([log.lines[2].text, log.lines[2].ok], ['Read settings', false]);
  assert.deepEqual(log.tasks, [{ id: '7', subject: 'Fix the bug', status: 'completed' }]);
  assert.doesNotMatch(JSON.stringify(log), /hunter2|cat \.env|noise/);
});

test('a follow-up stays read-only and copies a session it did not start', () => {
  const [claude] = createProviders({ claude: 'claude.exe', codex: null });
  const base = { prompt: 'x', model: '', definition: { name: 'assistant', model: 'inherit' }, body: 'b', sessionId: 'new', agentsFile: 'f' };
  const copy = claude.command({ ...base, resume: { id: SESSION, fork: true } }).args;
  assert.match(copy.join(' '), new RegExp(`--resume ${SESSION} --fork-session --session-id new`));
  assert.equal(copy[copy.indexOf('--tools') + 1], 'Read,Grep,Glob');
  const same = claude.command({ ...base, resume: { id: SESSION, fork: false } }).args;
  assert.equal(same.includes('--session-id'), false);
});

test('a session is resumed from the folder it was started in', () => {
  const root = process.platform === 'win32' ? 'E:\\work' : '/work';
  const inner = process.platform === 'win32' ? 'E:\\work\\app' : '/work/app';
  assert.equal(startFolder(inner, root.replace(/[^a-zA-Z0-9]/g, '-')), root);
  assert.equal(startFolder(inner, 'somewhere-else'), inner);
});

function fakeSpawn(calls) {
  return (_cli, args) => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
    calls.push({ args, child });
    return child;
  };
}

test('the terminal endpoints need the token and continue the chosen session', async () => {
  const calls = [];
  const runner = createRunner({ providers: createProviders({ claude: 'claude.exe', codex: null }), spawn: fakeSpawn(calls) });
  const agent = { id: `s:${SESSION}`, parentId: null, kind: 'session', provider: 'claude', type: 'Claude Code', cwd: process.cwd(), activity: 'waiting' };
  const agents = {
    snapshot: async () => ({ agents: [agent, { ...agent, id: 'a:sub', kind: 'subagent', parentId: agent.id }] }),
    log: async (id) => (id === agent.id ? { version: '1', lines: [], tasks: [] } : null),
  };
  const app = createApp({ adapter: createDemoAdapter({ tickMs: 0 }), agents, runner, publicDir: PUBLIC_DIR, token: 'test-token' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api/agents`;
  const call = (path, method = 'GET', body, token = 'test-token') => fetch(`${base}/${path}`, { method, headers: { 'x-wd-token': token, origin: new URL(base).origin }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await call(`s:${SESSION}/log`, 'GET', undefined, 'wrong')).status, 403);
    assert.equal((await call(`s:${SESSION}/command`, 'POST', { prompt: 'x' }, 'wrong')).status, 403);
    assert.equal((await call('s:unknown/log')).status, 404);
    assert.equal((await call('a:sub/command', 'POST', { prompt: 'x' })).status, 400);
    assert.equal(calls.length, 0);

    const { run } = await (await call(`s:${SESSION}/command`, 'POST', { prompt: 'and now?' })).json();
    assert.notEqual(run.sessionId, SESSION);
    assert.ok(calls[0].args.includes('--fork-session'));
    // The copy has no transcript yet, and takes nothing more until it finishes.
    assert.equal((await (await call(`s:${run.sessionId}/log`)).json()).run.status, 'running');
    assert.equal((await call(`s:${run.sessionId}/command`, 'POST', { prompt: 'more' })).status, 409);

    calls[0].child.stdout.end(JSON.stringify({ result: 'done' }));
    calls[0].child.emit('close', 0);
    await call(`s:${run.sessionId}/command`, 'POST', { prompt: 'more' });
    assert.equal(calls[1].args[calls[1].args.indexOf('--resume') + 1], run.sessionId);
    assert.equal(calls[1].args.includes('--fork-session'), false);
  } finally {
    await app.close();
  }
});

test('signing in opens the program of that AI, and only a known one', async () => {
  const calls = [];
  const spawn = (command, args) => { calls.push(args); return { on() {}, unref() {} }; };
  const terminal = createTerminal({ clis: { claude: () => "C:\\a'b\\claude.exe" }, spawn, platform: 'win32' });
  await terminal.login('claude');
  const script = Buffer.from(calls[0].at(-1), 'base64').toString('utf16le');
  assert.equal(script, "& 'C:\\a''b\\claude.exe' auth login");
  await assert.rejects(terminal.login('codex'), /not installed/);
  await assert.rejects(terminal.login('toString'), /Unknown account/);
  assert.equal(calls.length, 1);
});
