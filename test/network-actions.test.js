import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatStore } from '../server/chat/store.js';
import { runCommand } from '../server/network/commands.js';
import { parseCommands } from '../server/network/protocol.js';
import { createNetworkService } from '../server/network/service.js';

const settle = () => new Promise((resolve) => { setTimeout(resolve, 80); });
const NODES = [{ name: 'ana', provider: 'claude' }, { name: 'bia', provider: 'codex' }];

/** A runner whose replies are written by the test from the prompt it receives. */
function fakeRunner(reply) {
  const runs = [];
  const prompts = [];
  const listeners = new Set();
  return {
    prompts,
    subscribe: (listener) => { listeners.add(listener); },
    list: () => runs.map((run) => ({ ...run })),
    async start(request) {
      const run = { id: `run-${runs.length + 1}`, status: 'running', sessionId: 's', conversationId: 'c' };
      runs.push(run);
      prompts.push(request.prompt);
      setImmediate(() => {
        Object.assign(run, { status: 'done', result: reply(request.prompt, prompts.length) });
        for (const listener of listeners) listener();
      });
      return { ...run };
    },
    stop() {},
  };
}

const commandToken = (prompt) => /<<<WD-CMD (\S+?)>>>/.exec(prompt)[1];
const fileToken = (prompt) => /<<<WD_FILE:([0-9a-f]+):/.exec(prompt)[1];

function setup(reply) {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-net-'));
  const folder = join(sandbox, 'work');
  mkdirSync(folder);
  const ran = [];
  const runner = fakeRunner(reply);
  const net = createNetworkService({
    store: createChatStore(),
    runner,
    undoRoot: join(sandbox, 'undo'),
    pathOptions: { home: join(sandbox, 'home'), appRoot: join(sandbox, 'app') },
    execute: async (command, cwd) => { ran.push({ command, cwd }); return { code: 0, output: 'it worked' }; },
  });
  return { net, runner, ran, folder, done: () => rmSync(sandbox, { recursive: true, force: true }) };
}

const writeBlock = (prompt) => {
  const token = fileToken(prompt);
  return `Saved.\n<<<WD_FILE:${token}:note.txt\nhello\nWD_FILE_END:${token}>>>`;
};
const commandBlock = (prompt, command) => {
  const token = commandToken(prompt);
  return `I need to check.\n<<<WD-CMD ${token}>>>\n${command}\n<<<WD-END ${token}>>>`;
};

test('a team that may edit writes the file and can undo it', async () => {
  const { net, folder, done } = setup(writeBlock);
  const { id } = net.create({ folder, nodes: NODES, allowEdit: true });
  await net.send(id, { to: 'ana', text: 'write it' });
  await settle();
  const answer = net.get(id).messages.at(-1);
  assert.equal(readFileSync(join(folder, 'note.txt'), 'utf8'), 'hello');
  assert.deepEqual(answer.changes, [{ path: 'note.txt', kind: 'created' }]);
  assert.ok(!answer.text.includes('WD_FILE'));
  assert.equal(net.undo(id, answer.turnId).undone, true);
  assert.equal(existsSync(join(folder, 'note.txt')), false);
  assert.ok(net.get(id).messages.at(-1).undoneAt);
  done();
});

test('a read-only team is offered neither files nor commands', async () => {
  const { net, runner, folder, done } = setup(() => 'ok');
  const { id } = net.create({ folder, nodes: NODES });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.doesNotMatch(runner.prompts[0], /WD_FILE|WD-CMD/);
  done();
});

test('a proposed command waits for the person and its output goes back to the agent', async () => {
  const { net, runner, ran, folder, done } = setup((prompt, turn) => (turn === 1 ? commandBlock(prompt, 'npm test') : 'All good'));
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'test it' });
  await settle();
  const proposal = net.get(id).messages.find((m) => m.command);
  assert.equal(proposal.command.text, 'npm test');
  assert.equal(proposal.command.state, 'pending');
  assert.equal(ran.length, 0);
  net.decide(id, proposal.id, { run: true });
  assert.throws(() => net.decide(id, proposal.id, { run: true }), (e) => e.code === 'network_command_decided');
  await settle();
  assert.deepEqual(ran, [{ command: 'npm test', cwd: folder }]);
  assert.match(runner.prompts[1], /it worked/);
  assert.equal(net.get(id).messages.find((m) => m.command).command.state, 'done');
  assert.equal(net.get(id).messages.at(-1).text, 'All good');
  done();
});

test('a refused command never runs and the agent is told', async () => {
  const { net, runner, ran, folder, done } = setup((prompt, turn) => (turn === 1 ? commandBlock(prompt, 'del x') : 'Fine'));
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  net.decide(id, net.get(id).messages.find((m) => m.command).id, { run: false });
  await settle();
  assert.equal(ran.length, 0);
  assert.match(runner.prompts[1], /refused/i);
  done();
});

test('commands with hidden characters are not offered', () => {
  const block = (body) => `<<<WD-CMD t>>>\n${body}\n<<<WD-END t>>>`;
  assert.deepEqual(parseCommands(block('echo \u202e hi'), 't').commands, []);
  assert.deepEqual(parseCommands(block('echo a\rrm b'), 't').commands, []);
  assert.deepEqual(parseCommands(block('echo hi'), 't').commands, ['echo hi']);
});

test('runs a real command in the folder', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'wd-cmd-'));
  const result = await runCommand('echo deck', folder);
  assert.equal(result.code, 0);
  assert.match(result.output, /deck/);
  rmSync(folder, { recursive: true, force: true });
});
