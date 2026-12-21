import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDefinition, withSetup } from '../server/agents/definitions.js';
import { parseSkillHead } from '../server/agents/catalog.js';
import { scheduledProject } from '../server/agents/projects.js';
import { createTerminal, terminalScript, workflowFolder } from '../server/terminal.js';
import { validateAction } from '../server/schedule.js';
import { createRunner } from '../server/agents/runner.js';

const AGENT = '---\nname: critic\ndescription: Reviews\ntools:\n  - Read\n  - Grep\nmodel: opus\n---\nBody\n';
const SESSION = '12345678-1234-1234-1234-123456789abc';

test('tools written one per line are read and replaced in place', () => {
  assert.deepEqual(parseDefinition(AGENT).tools, ['Read', 'Grep']);
  const next = withSetup(AGENT, { tools: ['Read', 'Bash'], skills: ['code-review'] });
  assert.equal(next, '---\nname: critic\ndescription: Reviews\ntools: Read, Bash\nmodel: opus\nskills: code-review\n---\nBody\n');
});

test('an empty list removes the field, which gives the agent every tool', () => {
  const next = withSetup(AGENT, { tools: [], skills: [] });
  assert.equal(next, '---\nname: critic\ndescription: Reviews\nmodel: opus\n---\nBody\n');
});

test('a tool name that could add other fields is refused', () => {
  assert.throws(() => withSetup(AGENT, { tools: ['Read\nmodel: x'], skills: [] }), /lists of names/);
});

test('skill descriptions split over several lines are joined', () => {
  assert.deepEqual(parseSkillHead('---\nname: a\ndescription: >\n  Does one\n  thing.\n---\n'), { name: 'a', about: 'Does one thing.' });
});

test('a scheduled task is placed in the project its source names', () => {
  const action = { command: 'conhost.exe', args: '--headless powershell.exe -File "E:\\work\\studio\\jobs\\run.ps1"', workdir: 'E:\\work' };
  const folder = workflowFolder({ actions: [action] });
  assert.equal(folder, 'E:\\work\\studio\\jobs');
  assert.equal(scheduledProject(folder, 'studio').projectDir, 'E:\\work\\studio');
});

test('only a session id can be resumed, and a live one is copied', () => {
  assert.equal(terminalScript({ claude: "C:\\a'b\\claude.exe", resume: SESSION, fork: true }), `& 'C:\\a''b\\claude.exe' --resume ${SESSION} --fork-session`);
  assert.throws(() => terminalScript({ claude: 'claude.exe', resume: 'x; calc', fork: false }), /Session not found/);
});

test('the terminal opens in the folder with the command encoded', async () => {
  const calls = [];
  const spawn = (command, args, options) => { calls.push({ command, args, options }); return { on() {}, unref() {} }; };
  const terminal = createTerminal({ claude: 'claude.exe', spawn, platform: 'win32' });
  await terminal.open(process.cwd(), { resume: SESSION });
  assert.equal(calls[0].options.cwd, process.cwd());
  assert.ok(!calls[0].args.join(' ').includes(SESSION));
  await assert.rejects(terminal.open('Z:\\nowhere'), /no longer exists/);
});

test('an edited command must be one line and not empty', () => {
  assert.deepEqual(validateAction({ command: ' node ', args: 'a.js' }), { command: 'node', args: 'a.js', workdir: '' });
  assert.throws(() => validateAction({ command: '' }), /empty/);
  assert.throws(() => validateAction({ command: 'node', args: 'a\nb' }), /Invalid args/);
});

test('a run cannot be given a tool outside the read-only set', async () => {
  const provider = { id: 'claude', cli: 'claude', models: () => [], command: () => { throw new Error('never'); } };
  const runner = createRunner({ providers: [provider] });
  await assert.rejects(runner.start({ agent: 'assistant', folder: process.cwd(), prompt: 'x', tools: ['Read', 'Bash'] }), /Choose at least one/);
});
