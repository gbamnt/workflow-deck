import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { describeTool, redact } from '../server/agents/activity.js';
import { createTranscript, applyRecord, activityOf } from '../server/agents/transcript.js';
import { parseDefinition, withModel } from '../server/agents/definitions.js';
import { createClaudeSource } from '../server/agents/source.js';
import { createDemoAgents } from '../server/agents/demo.js';
import { createRunner, createDemoRunner } from '../server/agents/runner.js';
import { createProviders } from '../server/agents/providers.js';
import { projectFor, describeProject, mergeNested } from '../server/agents/projects.js';
import { layoutBoard, CARD_WIDTH, CARD_HEIGHT } from '../public/agents-layout.js';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';

const at = '2026-01-01T10:00:00.000Z';
const NOW = Date.parse(at) + 1000;
const prompt = (text) => ({ type: 'user', timestamp: at, message: { role: 'user', content: text } });
const toolUse = (id, name, input, messageId = `m-${id}`) => ({
  type: 'assistant', timestamp: at, effort: 'high',
  message: { id: messageId, model: 'claude-x', usage: { input_tokens: 2, output_tokens: 50 }, content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (id) => ({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const reply = (messageId = 'final') => ({
  type: 'assistant', timestamp: at,
  message: { id: messageId, model: 'claude-x', stop_reason: 'end_turn', usage: { output_tokens: 5 }, content: [{ type: 'text', text: 'done' }] },
});
const fold = (...records) => records.reduce((state, record) => applyRecord(state, record), createTranscript());

test('describeTool classifies the work and never exposes shell commands', () => {
  assert.deepEqual(describeTool('Read', { file_path: 'E:\\a\\b\\app.js' }), { kind: 'reading', target: 'app.js', group: 'tool', name: 'Read' });
  const shell = describeTool('Bash', { command: 'curl -H "x: AIzaSECRETSECRETSECRETSECRET" url', description: 'Call the API' });
  assert.equal(shell.kind, 'running');
  assert.equal(shell.target, 'Call the API');
  assert.equal(describeTool('Bash', { command: 'echo secret' }).target, '');
  assert.equal(describeTool('WebFetch', { url: 'https://example.com/a?k=1' }).target, 'example.com');
  assert.equal(describeTool('Skill', { skill: 'graphify' }).group, 'skill');
  assert.deepEqual(describeTool('mcp__vercel__list_projects', {}), { kind: 'mcp', target: 'list_projects', group: 'mcp', name: 'vercel' });
  assert.equal(describeTool('Agent', { description: 'Research' }).kind, 'delegating');
  assert.equal(describeTool('Edit', {}).kind, 'writing');
  assert.equal(describeTool('Grep', { pattern: 'foo' }).kind, 'searching');
  assert.equal(describeTool('AskUserQuestion', {}).kind, 'asking');
  assert.equal(describeTool('Whatever', {}).kind, 'working');
});

test('redact hides common credential shapes', () => {
  assert.equal(redact('token=abc123 and sk-abcdefghij'), '••• and •••');
});

test('the transcript tracks model, tools, skills, tokens and the pending action', () => {
  const state = fold(prompt('Fix the bug'), toolUse('1', 'Read', { file_path: '/x/a.js' }));
  assert.equal(state.model, 'claude-x');
  assert.equal(state.effort, 'high');
  assert.equal(state.task, 'Fix the bug');
  assert.equal(activityOf(state, NOW).kind, 'reading');

  applyRecord(state, toolResult('1'));
  assert.equal(activityOf(state, NOW).kind, 'thinking');

  applyRecord(state, toolUse('2', 'Skill', { skill: 'tdd' }, 'same'));
  applyRecord(state, toolUse('3', 'mcp__db__query', {}, 'same'));
  assert.deepEqual(state.tools, { Read: 1, Skill: 1 });
  assert.deepEqual(state.skills, { tdd: 1 });
  assert.deepEqual(state.mcps, { db: 1 });
  assert.equal(state.tokens.output, 100, 'records of the same message count once');
});

test('activity reports the end of a turn, finished subagents and silence', () => {
  const state = fold(prompt('Go'), reply());
  assert.equal(activityOf(state, NOW).kind, 'waiting');
  assert.equal(activityOf(state, NOW, { subagent: true }).kind, 'done');
  const busy = fold(prompt('Go'), toolUse('1', 'Read', {}));
  assert.equal(activityOf(busy, NOW, { finished: true }).kind, 'done');
  assert.equal(activityOf(busy, NOW + 3_600_000).kind, 'idle');
  assert.equal(activityOf(busy, NOW + 3_600_000, { status: 'busy' }).kind, 'reading');
});

const DEFINITION = '---\nname: critic\ndescription: Reviews work\ntools: Read, Grep\nmodel: opus\n---\n\nmodel: not this one\n';

test('agent definitions are parsed and only the frontmatter model changes', () => {
  assert.deepEqual(parseDefinition(DEFINITION), { name: 'critic', description: 'Reviews work', tools: ['Read', 'Grep'], skills: [], model: 'opus' });
  assert.equal(parseDefinition('no frontmatter'), null);
  const changed = withModel(DEFINITION, 'haiku');
  assert.equal(changed, DEFINITION.replace('model: opus', 'model: haiku'));
  assert.equal(parseDefinition(withModel('---\r\nname: a\r\n---\r\nbody', 'sonnet')).model, 'sonnet');
  assert.throws(() => withModel(DEFINITION, 'gpt'), /Unknown model/);
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'wd-agents-'));
  const project = join(home, 'projects', 'demo');
  const subagents = join(project, 's1', 'subagents');
  await mkdir(subagents, { recursive: true });
  await mkdir(join(home, 'agents'), { recursive: true });
  await mkdir(join(home, 'sessions'), { recursive: true });
  await writeFile(join(home, 'agents', 'critic.md'), DEFINITION);
  await writeFile(join(home, 'sessions', '1.json'), JSON.stringify({ sessionId: 's1', name: 'My session', status: 'busy', cwd: home }));
  const lines = (...records) => records.map((record) => `${JSON.stringify(record)}\n`).join('');
  await writeFile(join(project, 's1.jsonl'), lines(prompt('Review it'), toolUse('t1', 'Agent', { description: 'Review', subagent_type: 'critic' })));
  await writeFile(join(subagents, 'agent-a.jsonl'), lines(prompt('Please review'), toolUse('r1', 'Read', { file_path: 'x.js' })));
  await writeFile(join(subagents, 'agent-a.meta.json'), JSON.stringify({ agentType: 'critic', description: 'Review', toolUseId: 't1' }));
  return { home, project, lines };
}

test('the Claude source links subagents to their parent and reads new lines only once', async () => {
  const { home, project, lines } = await fixture();
  const backupDir = join(home, 'agent-backups');
  const source = createClaudeSource({ home, backupDir, now: () => NOW });
  let { agents } = await source.snapshot();
  const session = agents.find((agent) => agent.kind === 'session');
  const sub = agents.find((agent) => agent.kind === 'subagent');
  assert.equal(session.title, 'My session');
  assert.equal(session.activity, 'delegating');
  assert.equal(sub.parentId, session.id);
  assert.equal(sub.type, 'critic');
  assert.equal(sub.activity, 'reading');
  assert.equal(sub.definition.model, 'opus');

  await appendFile(join(project, 's1.jsonl'), lines(toolResult('t1'), toolUse('t2', 'Edit', { file_path: 'x.js' })));
  ({ agents } = await source.snapshot());
  const again = agents.find((agent) => agent.kind === 'session');
  assert.equal(again.activity, 'writing');
  assert.equal(again.tools.find((tool) => tool.name === 'Agent').count, 1);

  await source.setModel('critic', 'haiku');
  assert.match(await readFile(join(home, 'agents', 'critic.md'), 'utf8'), /^model: haiku$/m);
  await assert.rejects(source.setModel('../x', 'haiku'), /not found/);
  await rm(home, { recursive: true, force: true });
});

test('the source is empty when Claude Code is not installed', async () => {
  const source = createClaudeSource({ home: join(tmpdir(), 'wd-missing-home') });
  assert.deepEqual((await source.snapshot()).agents, []);
});

test('the demo cast has a parent for every subagent and changes over time', async () => {
  let clock = Date.parse(at);
  const demo = createDemoAgents({ now: () => clock });
  const first = await demo.snapshot();
  const ids = new Set(first.agents.map((agent) => agent.id));
  assert.ok(first.agents.filter((agent) => agent.parentId).every((agent) => ids.has(agent.parentId)));
  clock += 7000;
  const later = await demo.snapshot();
  assert.notDeepEqual(later.agents.map((agent) => agent.activity), first.agents.map((agent) => agent.activity));
  await demo.setModel('researcher', 'haiku');
  assert.equal((await demo.snapshot()).agents.find((agent) => agent.type === 'researcher').definition.model, 'haiku');
  await assert.rejects(demo.setModel('nobody', 'haiku'), /not found/);
});

test('the server exposes agents and protects the model and setup changes', async () => {
  const app = createApp({ adapter: createDemoAdapter(), agents: createDemoAgents(), publicDir: join(tmpdir()), token: 'secret' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api/agents`;
  const put = (model, token) => fetch(`${base}/definitions/researcher/model`, {
    method: 'PUT',
    headers: { 'x-wd-token': token, origin: new URL(base).origin },
    body: JSON.stringify({ model }),
  });
  const putSetup = (body, token) => fetch(`${base}/definitions/researcher/setup`, {
    method: 'PUT',
    headers: { 'x-wd-token': token, origin: new URL(base).origin },
    body: JSON.stringify(body),
  });
  const listed = await (await fetch(base)).json();
  assert.ok(listed.agents.length > 1);
  assert.equal((await put('haiku', 'wrong')).status, 403);
  assert.equal((await put('gpt', 'secret')).status, 400);
  assert.equal((await put('haiku', 'secret')).status, 200);
  // Setup refuses granting new tools or clearing tools to "all"
  const escalated = await putSetup({ tools: ['Read', 'Bash'], skills: [] }, 'secret');
  assert.equal(escalated.status, 403);
  assert.equal((await escalated.json()).code, 'setup_tools_escalation');
  const cleared = await putSetup({ tools: [], skills: [] }, 'secret');
  assert.equal(cleared.status, 403);
  assert.equal((await cleared.json()).code, 'setup_tools_escalation');
  assert.equal((await putSetup({ tools: ['Read'], skills: [] }, 'secret')).status, 200);
  await app.close();
});

test('a session whose process is gone is finished, not waiting for the person', async () => {
  const { home, project, lines } = await fixture();
  await rm(join(home, 'sessions'), { recursive: true, force: true });
  await appendFile(join(project, 's1.jsonl'), lines(toolResult('t1'), reply()));
  const { agents } = await createClaudeSource({ home, now: () => NOW }).snapshot();
  assert.equal(agents.find((agent) => agent.kind === 'session').activity, 'done');
  await rm(home, { recursive: true, force: true });
});

/** A stand-in for the CLI process, so no test ever starts a real agent. */
function fakeSpawn() {
  const calls = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    const call = { file, args, options, child, input: '', agentsFile: null };
    child.stdin.on('data', (chunk) => { call.input += chunk; });
    child.kill = () => { call.killed = true; child.emit('close', null); };
    call.agents = JSON.parse(readFileSync(args[args.indexOf('--agents') + 1], 'utf8'));
    call.finish = (body, code = 0) => { child.stdout.end(JSON.stringify(body)); setImmediate(() => child.emit('close', code)); };
    calls.push(call);
    return child;
  };
  return { calls, spawn };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

test('the agent list includes the agents of every folder above the project, so a sub-project sees the shared ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wd-up-'));
  const home = join(root, 'home');
  const shared = join(root, 'projects', '.claude', 'agents');
  const project = join(root, 'projects', 'app');
  await mkdir(join(home, 'agents'), { recursive: true });
  await mkdir(shared, { recursive: true });
  await mkdir(join(project, '.claude', 'agents'), { recursive: true });
  const agent = (name) => `---\nname: ${name}\ndescription: d\n---\nbody`;
  await writeFile(join(home, 'agents', 'mine.md'), agent('mine'));
  await writeFile(join(shared, 'shared.md'), agent('shared'));
  await writeFile(join(project, '.claude', 'agents', 'local.md'), agent('local'));
  const runner = createRunner({ cli: 'claude.exe', home, spawn: fakeSpawn().spawn });
  const { agents } = await runner.options(project);
  assert.deepEqual(agents.map((item) => item.name), ['assistant', 'local', 'mine', 'shared']);
  await rm(root, { recursive: true, force: true });
});

test('the runner only ever starts read-only agents and reads their answer', async () => {
  const { home } = await fixture();
  const { calls, spawn } = fakeSpawn();
  const runner = createRunner({ cli: 'claude.exe', home, spawn });
  const { agents } = await runner.options(home);
  assert.deepEqual(agents.map((agent) => agent.name), ['assistant', 'critic']);

  const run = await runner.start({ agent: 'critic', folder: home, prompt: 'Review "this"; rm -rf /' });
  const [call] = calls;
  assert.ok(call.args.includes('--restricted') && call.args.includes('--strict-mcp-config'));
  assert.equal(flag(call, '--tools'), 'Read,Grep,Glob');
  assert.equal(flag(call, '--permission-mode'), 'dontAsk');
  assert.equal(flag(call, '--permission-prompts'), 'none');
  assert.equal(flag(call, '--model'), 'opus');
  assert.equal(call.options.cwd, home);
  assert.deepEqual(call.agents.critic.tools, ['Read', 'Grep', 'Glob']);
  assert.match(call.agents.critic.prompt, /model: not this one/);
  assert.ok(!call.args.join(' ').includes('rm -rf'), 'the request travels on stdin only');
  assert.match(call.input, /rm -rf/);
  assert.equal(runner.list()[0].status, 'running');
  assert.equal(runner.describe(run.sessionId).agent, 'critic');

  call.finish({ result: 'Looks fine', total_cost_usd: 0.02, is_error: false });
  await tick();
  assert.equal(runner.list()[0].status, 'done');
  assert.equal(runner.list()[0].result, 'Looks fine');
  assert.equal(runner.list()[0].costUsd, 0.02);
  await rm(home, { recursive: true, force: true });
});

test('the runner validates the request, limits parallel runs and can stop one', async () => {
  const { home } = await fixture();
  const { calls, spawn } = fakeSpawn();
  const runner = createRunner({ cli: 'claude.exe', home, spawn, maxRunning: 1 });
  await assert.rejects(runner.start({ agent: 'critic', folder: home, prompt: '  ' }), /Describe/);
  await assert.rejects(runner.start({ agent: 'nobody', folder: home, prompt: 'x' }), /not found/);
  await assert.rejects(runner.start({ agent: 'critic', folder: join(home, 'nope'), prompt: 'x' }), /Folder/);
  await assert.rejects(runner.start({ agent: 'critic', folder: parse(home).root, prompt: 'x' }), /Folder/);
  const run = await runner.start({ agent: 'assistant', folder: home, prompt: 'x' });
  await assert.rejects(runner.start({ agent: 'assistant', folder: home, prompt: 'y' }), /running/);
  runner.stop(run.id);
  await tick();
  assert.equal(calls[0].killed, true);
  assert.equal(runner.list()[0].status, 'stopped');

  await runner.start({ agent: 'assistant', folder: home, prompt: 'z' });
  calls[1].child.stderr.write('boom\n');
  calls[1].child.emit('close', 1);
  await tick();
  assert.equal(runner.list()[0].status, 'failed');
  assert.equal(runner.list()[0].error, 'boom');
  await rm(home, { recursive: true, force: true });
});

test('without the CLI the runner says it is unavailable', async () => {
  const runner = createRunner({ cli: null });
  assert.equal(runner.available, false);
  await assert.rejects(runner.start({ agent: 'assistant', folder: tmpdir(), prompt: 'x' }), /not found/);
});

test('starting a run over HTTP needs the session token', async () => {
  const app = createApp({ adapter: createDemoAdapter(), agents: createDemoAgents(), runner: createDemoRunner(), publicDir: tmpdir(), token: 'secret' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api/runs`;
  const post = (token) => fetch(base, {
    method: 'POST', headers: { 'x-wd-token': token, origin: new URL(base).origin }, body: JSON.stringify({ agent: 'critic', folder: 'demo', prompt: 'go' }),
  });
  assert.equal((await post('wrong')).status, 403);
  assert.equal((await post('secret')).status, 200);
  assert.equal((await fetch(base)).status, 403);
  const listed = await (await fetch(base, { headers: { 'x-wd-token': 'secret' } })).json();
  assert.equal(listed.available, true);
  assert.equal(listed.runs.length, 1);
  assert.ok((await (await fetch(`${base}/options?folder=demo`)).json()).agents.length > 1);
  assert.equal((await fetch(`${base}/${listed.runs[0].id}`, { method: 'DELETE', headers: { 'x-wd-token': 'secret', origin: new URL(base).origin } })).status, 200);
  await app.close();
});

test('the project comes from the files touched when the session starts in a folder of projects', () => {
  const files = ['E:\\Claude\\studio\\a.md', 'E:\\Claude\\studio\\b\\c.js', 'E:\\Claude\\notes.md', 'E:\\Claude\\wiki\\x.md'];
  assert.deepEqual(projectFor('E:\\Claude', files), { name: 'studio', dir: 'E:\\Claude\\studio', fromFiles: true });
  assert.equal(projectFor('E:\\Claude', []).name, 'Claude');
  assert.equal(projectFor('E:\\work\\shop', ['E:\\work\\shop\\src\\a.js']).name, 'shop');
  assert.equal(projectFor('/home/me/app', []).name, 'app');
  assert.equal(describeProject('E:\\x', (file) => (file.endsWith('README.md') ? '# Title\n\nMakes **videos**\nfrom scripts.\n\nMore.' : '')), 'Makes videos from scripts.');
});

test('a ChatGPT run is read-only, takes the chosen model and reports what it is doing', async () => {
  const { home } = await fixture();
  await writeFile(join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-a' }, { slug: 'gpt-hidden', visibility: 'hide' }] }));
  const calls = [];
  const spawn = (file, args) => {
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
    const call = { file, args, child, input: '' };
    child.stdin.on('data', (chunk) => { call.input += chunk; });
    calls.push(call);
    return child;
  };
  const providers = createProviders({ claude: null, codex: 'codex.exe', gemini: null, open: null, codexHome: home });
  const runner = createRunner({ home, spawn, providers });
  const { providers: listed } = await runner.options(home);
  assert.deepEqual(listed.map((item) => [item.id, item.available]), [['claude', false], ['codex', true], ['gemini', false], ['open', false]]);
  assert.deepEqual(listed[1].models, ['gpt-a']);
  await assert.rejects(runner.start({ provider: 'gemini', agent: 'critic', folder: home, prompt: 'x' }), /not enabled/);
  await assert.rejects(runner.start({ provider: 'codex', model: 'gpt-hidden', agent: 'critic', folder: home, prompt: 'x' }), /Unknown model/);

  await runner.start({ provider: 'codex', model: 'gpt-a', agent: 'critic', folder: home, prompt: 'Look around' });
  const [call] = calls;
  assert.equal(flag(call, '-s'), 'read-only');
  assert.equal(flag(call, '-m'), 'gpt-a');
  assert.match(call.input, /Your role:[\s\S]*Look around/);
  const event = (body) => call.child.stdout.write(`${JSON.stringify(body)}\n`);
  event({ type: 'item.started', item: { type: 'command_execution' } });
  await tick();
  assert.equal(runner.cards()[0].activity, 'running');
  event({ type: 'item.completed', item: { type: 'agent_message', text: 'All good' } });
  event({ type: 'turn.completed', usage: { output_tokens: 42 } });
  call.child.stdout.end();
  await tick();
  call.child.emit('close', 0);
  await tick();
  assert.equal(runner.list()[0].status, 'done');
  assert.equal(runner.list()[0].result, 'All good');
  assert.equal(runner.cards()[0].tokens.output, 42);
  await rm(home, { recursive: true, force: true });
});

test('a Gemini run can read but is barred from writing, editing and running commands', async () => {
  const { home } = await fixture();
  const calls = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
    calls.push({ file, args, options, child, settings: JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8')) });
    return child;
  };
  const providers = createProviders({
    claude: null, codex: null, gemini: 'agy.exe', geminiModels: () => ['gemini-4-carbon-low', 'claude-opus-5-5-low', 'gpt-oss-120b'],
  });
  const runner = createRunner({ home, spawn, providers });
  const { providers: listed } = await runner.options(home);
  const gemini = listed.find((item) => item.id === 'gemini');
  assert.equal(gemini.available, true);
  assert.deepEqual(gemini.models, ['gemini-4-carbon-low'], 'only the Google models, not the Claude and GPT ones Antigravity also offers');
  await assert.rejects(runner.start({ provider: 'gemini', model: 'claude-opus-5-5-low', agent: 'critic', folder: home, prompt: 'x' }), /Unknown model/);
  await assert.rejects(runner.start({ provider: 'gemini', agent: 'critic', folder: home, prompt: 'y', resume: { id: 'abc' } }), /cannot be continued/);

  await runner.start({ provider: 'gemini', model: 'gemini-4-carbon-low', agent: 'critic', folder: home, prompt: 'Say "hi"\nthen stop' });
  const [call] = calls;
  const deny = call.settings.permissions.deny;
  for (const rule of ['write_file(*)', 'edit_file(*)', 'command(*)', 'mcp(*)']) assert.ok(deny.includes(rule), rule);
  assert.ok(!call.args.includes('--dangerously-skip-permissions'));
  assert.ok(call.args.includes('--no-server') && call.args.includes('--disable-slash-commands'));
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'gemini-4-carbon-low');
  assert.equal(call.options.cwd, home);
  const prompt = call.args.find((arg) => arg.startsWith('-p='));
  assert.match(prompt, /Your role:[\s\S]*Say "hi"\nthen stop[\s\S]*cannot change files/);

  call.child.stdout.end(JSON.stringify({ status: 'SUCCESS', response: 'All good', usage: { output_tokens: 7 } }));
  await tick();
  call.child.emit('close', 0);
  await tick();
  assert.equal(runner.list()[0].status, 'done');
  assert.equal(runner.list()[0].result, 'All good');
  assert.equal(runner.cards()[0].tokens.output, 7);

  await runner.start({ provider: 'gemini', agent: 'critic', folder: home, prompt: 'again' });
  calls[1].child.stdout.end(JSON.stringify({ status: 'ERROR', response: 'half', error: 'print timeout' }));
  await tick();
  calls[1].child.emit('close', 3);
  await tick();
  assert.equal(runner.list()[0].status, 'failed');
  assert.equal(runner.list()[0].error, 'print timeout');

  // Antigravity can end as SUCCESS with no text when it refuses a tool; that is a failure, and the reason is shown.
  assert.ok(call.settings.permissions.allow.includes('read_file(*)'));
  await runner.start({ provider: 'gemini', agent: 'critic', folder: home, prompt: 'silent' });
  calls[2].child.stdout.end(JSON.stringify({ status: 'SUCCESS', response: '', denied_actions: [{ action: 'read_file' }] }));
  await tick();
  calls[2].child.emit('close', 0);
  await tick();
  assert.equal(runner.list()[0].status, 'failed');
  assert.match(runner.list()[0].error, /no answer \(refused: read_file\)/);
  await rm(home, { recursive: true, force: true });
});

test('a request too long for the command line is refused for Gemini instead of being cut', async () => {
  const { home } = await fixture();
  const providers = createProviders({ claude: null, codex: null, gemini: 'agy.exe', geminiModels: () => [] });
  const runner = createRunner({ home, spawn: () => { throw new Error('must not start'); }, providers });
  await assert.rejects(
    // Only the workflows may send more than 8000 characters, and the command line cannot carry all of it.
    runner.start({ provider: 'gemini', agent: 'critic', folder: home, prompt: 'x'.repeat(29_000) }, { internal: { label: 'big' } }),
    /too long/,
  );
  await rm(home, { recursive: true, force: true });
});

const worker = (id, parentId, project, activity = 'reading') => ({ id, parentId, project, projectDir: `/p/${project}`, activity, kind: parentId ? 'subagent' : 'session' });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the board groups agents by project, without overlaps, working projects first', () => {
  const { projects, width, height } = layoutBoard([
    worker('z', null, 'parked', 'idle'), worker('s', null, 'video'), worker('a', 's', 'video'), worker('b', 's', 'video'), worker('c', 'a', 'video'),
    worker('w', null, 'plugin', 'waiting'),
  ]);
  assert.deepEqual(projects.map((p) => [p.name, p.status]), [['video', 'working'], ['plugin', 'waiting'], ['parked', 'parked']]);
  const video = projects[0];
  const at = (id) => video.nodes.find((node) => node.id === id);
  assert.ok(at('a').x >= at('s').x + CARD_WIDTH && at('c').x >= at('a').x + CARD_WIDTH);
  assert.ok(Math.abs(at('a').y - at('b').y) >= CARD_HEIGHT);
  for (const list of [projects, ...projects.map((p) => p.nodes)]) {
    list.forEach((box, i) => list.slice(i + 1).forEach((other) => assert.ok(!overlaps(box, other), `${box.id ?? box.name} overlaps ${other.id ?? other.name}`)));
  }
  assert.ok(projects.every((p) => p.x + p.width <= width && p.y + p.height <= height));
  assert.deepEqual(layoutBoard([]).projects, []);
});

test('finished subagents are folded away until asked for, keeping anyone with work below', () => {
  const team = [worker('s', null, 'x'), worker('old', 's', 'x', 'done'), worker('mid', 's', 'x', 'done'), worker('leaf', 'mid', 'x')];
  const ids = (layout) => layout.projects[0].nodes.map((node) => node.id).sort();
  const folded = layoutBoard(team);
  assert.deepEqual(ids(folded), ['leaf', 'mid', 's', 'you']);
  assert.equal(folded.projects[0].finished, 1);
  assert.deepEqual(ids(layoutBoard(team, { expanded: new Set(['/p/x']) })), ['leaf', 'mid', 'old', 's', 'you']);
});

test('a subfolder joins its project, and files on another drive are ignored', () => {
  assert.equal(projectFor('E:\\Claude', ['C:\\Users\\me\\a.txt']).name, 'Claude');
  const agent = (project, projectDir) => ({ project, projectDir, projectAbout: project });
  const merged = mergeNested([agent('Claude', 'E:\\Claude'), agent('studio', 'E:\\Claude\\studio'), agent('show', 'E:\\Claude\\studio\\series\\show'), agent('studio2', 'E:\\Claude\\studio2')]);
  assert.deepEqual(merged.map((a) => a.project), ['Claude', 'studio', 'studio', 'studio2']);
});
