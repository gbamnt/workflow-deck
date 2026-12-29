import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatStore } from '../server/chat/store.js';
import { runCommand } from '../server/network/commands.js';
import { parseCommands } from '../server/network/protocol.js';
import { backupFolder, restoreFolder, sandboxArgs, toWslPath } from '../server/network/sandbox.js';
import { createNetworkService } from '../server/network/service.js';

const settle = () => new Promise((resolve) => { setTimeout(resolve, 120); });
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

const tokenOf = (prompt, tag) => new RegExp(`<<<${tag} (\\S+?)>>>`).exec(prompt)[1];
const fileToken = (prompt) => /<<<WD_FILE:([0-9a-f]+):/.exec(prompt)[1];
const commandBlock = (prompt, command, tag = 'WD-CMD') => {
  const token = tokenOf(prompt, tag);
  return `Checking.\n<<<${tag} ${token}>>>\n${command}\n<<<WD-END ${token}>>>`;
};

function setup(reply) {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-net-'));
  const folder = join(sandbox, 'work');
  mkdirSync(folder);
  writeFileSync(join(folder, 'keep.txt'), 'original');
  const inside = [];
  const outside = [];
  const runner = fakeRunner(reply);
  const net = createNetworkService({
    store: createChatStore(),
    runner,
    undoRoot: join(sandbox, 'undo'),
    pathOptions: { home: join(sandbox, 'home'), appRoot: join(sandbox, 'app') },
    execute: async (command) => { outside.push(command); return { code: 0, output: 'ran outside' }; },
    executeInside: async (command, cwd) => {
      inside.push(command);
      writeFileSync(join(cwd, 'keep.txt'), 'changed');
      return { code: 0, output: 'ran inside' };
    },
  });
  return { net, runner, inside, outside, folder, done: () => rmSync(sandbox, { recursive: true, force: true }) };
}

test('a team that may edit writes the file and can undo it', async () => {
  const { net, folder, done } = setup((prompt) => {
    const token = fileToken(prompt);
    return `Saved.\n<<<WD_FILE:${token}:note.txt\nhello\nWD_FILE_END:${token}>>>`;
  });
  const { id } = net.create({ folder, nodes: NODES, allowEdit: true });
  await net.send(id, { to: 'ana', text: 'write it' });
  await settle();
  const answer = net.get(id).messages.at(-1);
  assert.equal(readFileSync(join(folder, 'note.txt'), 'utf8'), 'hello');
  assert.equal(net.undo(id, answer.turnId).undone, true);
  assert.equal(existsSync(join(folder, 'note.txt')), false);
  done();
});

test('a read-only team is offered neither files nor commands', async () => {
  const { net, runner, folder, done } = setup(() => 'ok');
  const { id } = net.create({ folder, nodes: NODES });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.doesNotMatch(runner.prompts[0], /WD_FILE|WD-CMD|WD-OUT/);
  done();
});

test('a command inside the folder runs on its own, and the folder can be put back', async () => {
  const { net, runner, inside, outside, folder, done } = setup((prompt, turn) => (turn === 1 ? commandBlock(prompt, 'npm test') : 'All good'));
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'test it' });
  await settle();
  assert.deepEqual(inside, ['npm test']);
  assert.deepEqual(outside, []);
  assert.match(runner.prompts[1], /ran inside/);
  assert.equal(net.get(id).messages.at(-1).text, 'All good');
  assert.equal(readFileSync(join(folder, 'keep.txt'), 'utf8'), 'changed');
  net.restore(id, net.get(id).messages.find((m) => m.command).id);
  assert.equal(readFileSync(join(folder, 'keep.txt'), 'utf8'), 'original');
  done();
});

test('a command outside the folder waits for the person; "always" lets the same one through next time', async () => {
  const { net, outside, folder, done } = setup((prompt) => (/Message from user:\ngo/.test(prompt) ? commandBlock(prompt, 'git push', 'WD-OUT') : 'Done'));
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  const proposal = net.get(id).messages.find((m) => m.command);
  assert.equal(proposal.command.outside, true);
  assert.equal(proposal.command.state, 'pending');
  assert.deepEqual(outside, []);
  net.decide(id, proposal.id, { run: true, always: true });
  assert.throws(() => net.decide(id, proposal.id, { run: true }), (e) => e.code === 'network_command_decided');
  await settle();
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.deepEqual(outside, ['git push', 'git push']);
  net.update(id, { forgetAllowed: true });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.equal(outside.length, 2);
  done();
});

test('an agent told a command still waits does not get a second card for it', async () => {
  const { net, runner, folder, done } = setup((prompt, turn) => {
    if (turn === 1) return `${commandBlock(prompt, 'npm test')}\n${commandBlock(prompt, 'git push', 'WD-OUT')}`;
    return commandBlock(prompt, 'git push', 'WD-OUT');
  });
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.match(runner.prompts[1], /Still waiting[\s\S]*git push/);
  assert.equal(net.get(id).messages.filter((m) => m.command?.outside).length, 1);
  done();
});

test('a refused command never runs and the agent is told', async () => {
  const { net, runner, outside, folder, done } = setup((prompt, turn) => (turn === 1 ? commandBlock(prompt, 'del x', 'WD-OUT') : 'Fine'));
  const { id } = net.create({ folder, nodes: NODES, allowCommands: true });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  net.decide(id, net.get(id).messages.find((m) => m.command).id, { run: false });
  await settle();
  assert.equal(outside.length, 0);
  assert.match(runner.prompts[1], /refused/i);
  done();
});

test('the confined shell gets the folder and nothing else of the computer', () => {
  assert.equal(toWslPath('E:\\Claude\\loja\\'), '/mnt/e/Claude/loja');
  assert.equal(toWslPath('\\\\server\\share'), null);
  const args = sandboxArgs('/mnt/e/Claude/loja', 'ls');
  assert.ok(args.includes('--unshare-all') && args.includes('--clearenv'));
  assert.ok(!args.includes('--share-net'));
  assert.deepEqual(args.filter((arg) => arg.startsWith('/mnt')), ['/mnt/e/Claude/loja']);
});

test('the folder copy brings back changed and deleted files, accented names included', () => {
  const base = mkdtempSync(join(tmpdir(), 'wd-cópia-'));
  const folder = join(base, 'produção');
  mkdirSync(join(folder, 'seção'), { recursive: true });
  writeFileSync(join(folder, 'seção', 'ação.txt'), 'antes');
  assert.equal(backupFolder(folder, join(base, 'copy')), true);
  rmSync(join(folder, 'seção'), { recursive: true });
  writeFileSync(join(folder, 'seção'), 'a file where the folder was');
  restoreFolder(join(base, 'copy'), folder);
  assert.equal(readFileSync(join(folder, 'seção', 'ação.txt'), 'utf8'), 'antes');
  rmSync(base, { recursive: true, force: true });
});

test('commands with hidden characters are not offered', () => {
  const block = (body) => `<<<WD-CMD t>>>\n${body}\n<<<WD-END t>>>`;
  assert.deepEqual(parseCommands(block('echo ‮ hi'), 't').commands, []);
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
