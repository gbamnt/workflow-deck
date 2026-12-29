import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';
import { ConflictError } from '../server/errors.js';
import { composePrompt, createFlowEngine } from '../server/flows/engine.js';
import { validateFlow } from '../server/flows/model.js';
import { createFlowStore } from '../server/flows/store.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

const step = (id, extra = {}) => ({ id, agent: 'assistant', prompt: `do ${id}`, after: [], ...extra });
const flowOf = (steps, extra = {}) => ({ name: 'Weekly review', folder: process.cwd(), steps, ...extra });

/** A runner whose runs finish when the test says so. */
function fakeRunner({ slots = 2 } = {}) {
  const runs = [];
  const listeners = [];
  const calls = [];
  return {
    available: true,
    runs,
    calls,
    list: () => [...runs].reverse(),
    subscribe: (listener) => listeners.push(listener),
    stop(id) {
      Object.assign(runs.find((run) => run.id === id), { status: 'stopped' });
    },
    async start(request, options) {
      if (runs.filter((run) => run.status === 'running').length >= slots) throw new ConflictError('busy');
      const run = { id: `r${runs.length + 1}`, status: 'running', result: '', error: '', costUsd: null };
      runs.push(run);
      calls.push({ request, options });
      return { ...run };
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function engineWith(runner, extra = {}) {
  const store = createFlowStore();
  const engine = createFlowEngine({ runner, store, tickMs: 10_000, ...extra });
  engine.start();
  return { engine, store };
}

test('a workflow only accepts steps that are fed by earlier steps and read-only tools', () => {
  assert.throws(() => validateFlow(flowOf([step('s1', { after: ['s2'] }), step('s2')])), /does not come before/);
  assert.throws(() => validateFlow(flowOf([step('s1'), step('s1')])), /own id/);
  assert.throws(() => validateFlow(flowOf([step('s1', { tools: ['Read', 'Bash'] })])), /choose at least one/);
  assert.throws(() => validateFlow(flowOf([step('s1', { prompt: '  ' })])), /instruction is required/);
  assert.throws(() => validateFlow(flowOf([])), /between 1 and 12/);
  const valid = validateFlow(flowOf([step('s1'), step('s2', { after: ['s1'] })], { triggers: [{ kind: 'daily', time: '09:00' }] }));
  assert.equal(valid.steps[1].agent, 'assistant');
  assert.deepEqual(valid.steps[0].tools, ['Read', 'Grep', 'Glob']);
});

test('a step names the provider that runs it, and its model must suit that provider', () => {
  assert.equal(validateFlow(flowOf([step('s1')])).steps[0].provider, 'claude', 'older workflows keep running on Claude');
  const mixed = validateFlow(flowOf([
    step('s1', { provider: 'codex', model: 'gpt-5.5' }),
    step('s2', { provider: 'gemini', model: 'gemini-3-pro-high', after: ['s1'] }),
    step('s3', { provider: 'claude', model: 'opus', after: ['s2'] }),
  ]));
  assert.deepEqual(mixed.steps.map((item) => [item.provider, item.model]), [['codex', 'gpt-5.5'], ['gemini', 'gemini-3-pro-high'], ['claude', 'opus']]);
  assert.throws(() => validateFlow(flowOf([step('s1', { provider: 'grok' })])), /unknown provider/);
  assert.throws(() => validateFlow(flowOf([step('s1', { provider: 'claude', model: 'gpt-5.5' })])), /unknown model/);
  assert.throws(() => validateFlow(flowOf([step('s1', { provider: 'codex', model: 'x; rm -rf /' })])), /unknown model/);
});

test('a step starts on the provider it names and a Gemini step is kept within its command line', async () => {
  const runner = fakeRunner({ slots: 3 });
  const { engine } = engineWith(runner);
  const flow = engine.create(flowOf([
    step('s1', { provider: 'codex', model: 'gpt-5.5' }),
    step('s2', { provider: 'claude' }),
    step('s3', { provider: 'gemini', after: ['s1', 's2'], prompt: 'x'.repeat(4000) }),
  ]));
  await engine.run(flow.id);
  assert.deepEqual(runner.calls.map((call) => [call.request.provider, call.request.model]), [['codex', 'gpt-5.5'], ['claude', '']]);
  runner.runs[0].result = 'a'.repeat(30_000);
  runner.runs[1].result = 'b'.repeat(30_000);
  for (const run of runner.runs) Object.assign(run, { status: 'done' });
  await engine.process();
  const gemini = runner.calls[2].request;
  assert.equal(gemini.provider, 'gemini');
  assert.ok(gemini.prompt.length <= 24_000, `prompt has ${gemini.prompt.length} characters`);
  engine.close();
});

test('each step starts after the steps that feed it and receives their answers', async () => {
  const runner = fakeRunner();
  const { engine, store } = engineWith(runner);
  const flow = engine.create(flowOf([step('s1'), step('s2'), step('s3', { after: ['s1', 's2'], label: 'Final' })]));
  await engine.run(flow.id);
  // The first two have nothing to wait for and start together.
  assert.deepEqual(runner.calls.map((call) => call.request.prompt.split('\n')[2]), ['do s1', 'do s2']);

  runner.runs[0].result = 'FINDINGS-A';
  runner.runs[1].result = 'FINDINGS-B';
  for (const run of runner.runs) Object.assign(run, { status: 'done' });
  await engine.process();
  assert.equal(runner.calls.length, 3);
  const last = runner.calls[2].request.prompt;
  assert.match(last, /step 3 of 3 in the workflow "Weekly review"/);
  assert.match(last, /FINDINGS-A[\s\S]*FINDINGS-B/);
  // Long texts go through the internal path with a short label for the board.
  assert.equal(runner.calls[2].options.internal.label, 'Final');

  Object.assign(runner.runs[2], { status: 'done', result: 'REPORT', costUsd: 0.25 });
  await engine.process();
  const finished = engine.snapshot().runs[0];
  assert.equal(finished.status, 'done');
  assert.equal(finished.costUsd, 0.25);
  assert.equal(engine.getRun(finished.id).steps[2].result, 'REPORT');
  assert.equal(store.runs().length, 1);
  engine.close();
});

test('a failed step skips what depends on it and keeps the independent branch', async () => {
  const runner = fakeRunner();
  const { engine } = engineWith(runner);
  const flow = engine.create(flowOf([step('s1'), step('s2'), step('s3', { after: ['s1'] })]));
  await engine.run(flow.id);
  Object.assign(runner.runs[0], { status: 'failed', error: 'budget' });
  Object.assign(runner.runs[1], { status: 'done', result: 'ok' });
  await engine.process();
  const run = engine.snapshot().runs[0];
  assert.deepEqual(run.steps.map((item) => item.status), ['failed', 'done', 'skipped']);
  assert.equal(run.status, 'failed');
  assert.equal(runner.calls.length, 2);
  engine.close();
});

test('a step waits for a free slot instead of failing', async () => {
  const runner = fakeRunner({ slots: 1 });
  const { engine } = engineWith(runner);
  const flow = engine.create(flowOf([step('s1'), step('s2')]));
  await engine.run(flow.id);
  assert.deepEqual(engine.snapshot().runs[0].steps.map((item) => item.status), ['running', 'pending']);
  Object.assign(runner.runs[0], { status: 'done', result: 'x' });
  await engine.process();
  assert.deepEqual(engine.snapshot().runs[0].steps.map((item) => item.status), ['done', 'running']);
  engine.close();
});

test('stopping a workflow stops its running step and leaves nothing pending', async () => {
  const runner = fakeRunner();
  const { engine } = engineWith(runner);
  const flow = engine.create(flowOf([step('s1'), step('s2', { after: ['s1'] })]));
  await engine.run(flow.id);
  await assert.rejects(engine.run(flow.id), /already running/);
  engine.stop(flow.id);
  assert.equal(runner.runs[0].status, 'stopped');
  assert.deepEqual(engine.snapshot().runs[0].steps.map((item) => item.status), ['stopped', 'stopped']);
  assert.equal(engine.snapshot().runs[0].status, 'stopped');
  engine.close();
});

test('a schedule starts the workflow once at its time and never replays missed times', async () => {
  const runner = fakeRunner();
  let clock = new Date(2026, 5, 1, 8, 59, 50);
  const { engine } = engineWith(runner, { now: () => clock });
  const flow = engine.create(flowOf([step('s1')], { triggers: [{ kind: 'daily', time: '09:00' }] }));
  engine.fireDueSchedules();
  assert.equal(runner.calls.length, 0);
  clock = new Date(2026, 5, 1, 9, 0, 5);
  engine.fireDueSchedules();
  await settle();
  assert.equal(runner.calls.length, 1);
  assert.equal(engine.snapshot().runs[0].trigger, 'schedule');
  Object.assign(runner.runs[0], { status: 'done' });
  await engine.process();
  clock = new Date(2026, 5, 1, 9, 0, 25);
  engine.fireDueSchedules();
  await settle();
  assert.equal(runner.calls.length, 1);
  // The computer slept through the next day's time: that run is skipped, not started late.
  clock = new Date(2026, 5, 2, 15, 0, 0);
  engine.fireDueSchedules();
  await settle();
  assert.equal(runner.calls.length, 1);
  assert.ok(engine.snapshot().flows.find((item) => item.id === flow.id).nextRun);
  engine.close();
});

test('a disabled workflow never starts on its own', async () => {
  const runner = fakeRunner();
  let clock = new Date(2026, 5, 1, 8, 59, 50);
  const { engine } = engineWith(runner, { now: () => clock });
  engine.create(flowOf([step('s1')], { enabled: false, triggers: [{ kind: 'daily', time: '09:00' }] }));
  clock = new Date(2026, 5, 1, 9, 0, 5);
  engine.fireDueSchedules();
  await settle();
  assert.equal(runner.calls.length, 0);
  engine.close();
});

test('history survives a restart, an interrupted run is marked, and the report hides secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wd-flows-'));
  try {
    const runner = fakeRunner();
    const engine = createFlowEngine({ runner, store: createFlowStore({ dir }) });
    const flow = engine.create(flowOf([step('s1'), step('s2', { after: ['s1'] })]));
    await engine.run(flow.id);
    Object.assign(runner.runs[0], { status: 'done', result: 'first answer key=abc123secret' });
    await engine.process();
    assert.equal(runner.runs.length, 2);

    // The dashboard is closed while the second step is still working.
    const reopened = createFlowEngine({ runner: fakeRunner(), store: createFlowStore({ dir }) });
    const interrupted = reopened.snapshot().runs[0];
    assert.equal(interrupted.status, 'stopped');
    assert.deepEqual(interrupted.steps.map((item) => item.status), ['done', 'stopped']);
    assert.equal(reopened.snapshot().flows[0].name, 'Weekly review');

    const fresh = fakeRunner();
    const again = createFlowEngine({ runner: fresh, store: createFlowStore({ dir }) });
    await again.run(flow.id);
    Object.assign(fresh.runs[0], { status: 'done', result: 'first answer key=abc123secret' });
    await again.process();
    Object.assign(fresh.runs[1], { status: 'done', result: 'second answer' });
    await again.process();
    const folder = join(dir, 'reports', 'weekly-review');
    const text = readFileSync(join(folder, readdirSync(folder)[0]), 'utf8');
    assert.match(text, /# Weekly review/);
    assert.match(text, /second answer/);
    assert.doesNotMatch(text, /abc123secret/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the handed-over text is shared out so a long answer cannot crowd out the others', () => {
  const run = {
    name: 'Flow',
    steps: [
      { id: 's1', agent: 'a', label: '', after: [], result: 'x'.repeat(30_000) },
      { id: 's2', agent: 'b', label: '', after: [], result: 'y'.repeat(30_000) },
      { id: 's3', agent: 'c', label: '', after: ['s1', 's2'], prompt: 'merge' },
    ],
  };
  const prompt = composePrompt(run, run.steps[2]);
  assert.ok(prompt.length < 21_000);
  assert.match(prompt, /x{100}[\s\S]*y{100}/);
});

test('the workflow endpoints need the page token to change or read an answer', async () => {
  const runner = fakeRunner();
  const flows = createFlowEngine({ runner, store: createFlowStore() });
  const app = createApp({ adapter: createDemoAdapter({ tickMs: 0 }), flows, publicDir: PUBLIC_DIR, token: 'test-token' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api/flows`;
  const call = (path, method = 'GET', body, token = 'test-token') => fetch(`${base}${path}`, { method, headers: { 'x-wd-token': token, origin: new URL(base).origin }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await call('', 'POST', flowOf([step('s1')]), 'wrong')).status, 403);
    assert.equal((await call('', 'POST', flowOf([]))).status, 400);
    const { flow } = await (await call('', 'POST', flowOf([step('s1')]))).json();
    assert.equal((await (await call('')).json()).flows.length, 1);
    assert.equal((await call(`/${flow.id}/run`, 'POST', undefined, 'wrong')).status, 403);
    const { run } = await (await call(`/${flow.id}/run`, 'POST')).json();
    assert.equal((await call(`/runs/${run.id}`, 'GET', undefined, 'wrong')).status, 403);
    assert.equal((await (await call(`/runs/${run.id}`)).json()).run.steps[0].id, 's1');
    assert.equal((await call(`/${flow.id}`, 'DELETE')).status, 409);
    await call(`/${flow.id}/stop`, 'POST');
    assert.equal((await call(`/${flow.id}`, 'DELETE')).status, 200);
    assert.equal((await call('/runs/unknown')).status, 404);
  } finally {
    await app.close();
  }
});
