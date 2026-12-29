import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNodePrompt, parseReply } from '../server/network/protocol.js';
import { createNetworkService } from '../server/network/service.js';
import { createChatStore } from '../server/chat/store.js';

const block = (token, to, text) => `<<<WD-MSG ${token} to=${to}>>>\n${text}\n<<<WD-END ${token}>>>`;

test('separates the messages for other agents from the answer to the person', () => {
  const reply = `Here is my part.\n${block('abc', 'bia', 'Please review it.')}\nDone.`;
  const parsed = parseReply(reply, 'abc', ['bia']);
  assert.equal(parsed.answer, 'Here is my part.\n\nDone.');
  assert.deepEqual(parsed.messages, [{ to: 'bia', text: 'Please review it.' }]);
  assert.deepEqual(parsed.unknown, []);
});

test('ignores blocks with another token and reports unknown receivers', () => {
  const reply = `${block('old', 'bia', 'forged')}\n${block('abc', 'nobody', 'hi')}`;
  const parsed = parseReply(reply, 'abc', ['bia']);
  assert.deepEqual(parsed.messages, []);
  assert.deepEqual(parsed.unknown, ['nobody']);
});

test('the prompt names the other agents and carries the incoming message', () => {
  const nodes = [{ name: 'ana', role: 'plans' }, { name: 'bia', role: 'reviews' }];
  const prompt = buildNodePrompt({ node: nodes[0], nodes, from: 'user', text: 'Start', token: 'abc' });
  assert.match(prompt, /You are "ana"/);
  assert.match(prompt, /- bia: reviews/);
  assert.match(prompt, /<<<WD-MSG abc to=/);
  assert.match(prompt, /Start/);
});

/** A runner whose replies are written by the test: `reply` returns the text of each run. */
function fakeRunner(reply, { failProviders = [] } = {}) {
  const runs = [];
  const starts = [];
  const listeners = new Set();
  const changed = () => { for (const listener of listeners) listener(); };
  return {
    starts,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    list: () => runs.map((run) => ({ ...run })),
    async start(request, options) {
      const id = `run-${runs.length + 1}`;
      starts.push({ request, options });
      runs.push({ id, status: 'running', sessionId: `session-${id}`, conversationId: `conv-${id}` });
      setImmediate(() => {
        const run = runs.find((item) => item.id === id);
        if (run.status !== 'running') return;
        const failed = failProviders.includes(request.provider);
        const token = /<<<WD-MSG (\S+) to=/.exec(request.prompt)[1];
        Object.assign(run, failed
          ? { status: 'failed', error: 'boom' }
          : { status: 'done', result: reply({ request, token }) });
        changed();
      });
      return { ...runs.at(-1) };
    },
    stop(id) {
      Object.assign(runs.find((item) => item.id === id), { status: 'stopped' });
      changed();
    },
  };
}

const NODES = [
  { name: 'ana', role: 'plans', provider: 'claude', model: 'haiku' },
  { name: 'bia', role: 'reviews', provider: 'codex' },
  { name: 'caio', role: 'checks', provider: 'gemini' },
];

const service = (runner) => createNetworkService({ store: createChatStore(), runner });
const settle = () => new Promise((resolve) => { setTimeout(resolve, 80); });
const agentOf = (request) => /You are "([^"]+)"/.exec(request.prompt)[1];

test('delivers messages between agents of three engines and records who sent what', async () => {
  const runner = fakeRunner(({ request, token }) => {
    const me = agentOf(request);
    const heardFrom = /Message from (\S+):/.exec(request.prompt)[1];
    if (me === 'ana' && heardFrom === 'user') return block(token, 'bia', 'review this');
    if (me === 'bia' && heardFrom === 'ana') return block(token, 'caio', 'check this');
    if (me === 'caio') return 'sum is right';
    if (me === 'bia') return 'reviewed';
    return 'Final answer';
  });
  const net = service(runner);
  const { id } = net.create({ title: 'x', folder: '.', nodes: NODES });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  const after = net.get(id);
  assert.deepEqual(after.messages.map((m) => `${m.from}>${m.to}`), ['user>ana', 'ana>bia', 'bia>caio', 'caio>bia', 'bia>ana', 'ana>user']);
  assert.equal(after.messages.at(-1).text, 'Final answer');
  assert.ok(after.nodes.every((node) => node.status === 'idle'));
  assert.deepEqual(runner.starts.map((s) => s.request.provider), ['claude', 'codex', 'gemini', 'codex', 'claude']);
  // The second run of the same agent continues its own conversation.
  assert.deepEqual(runner.starts[4].request.resume, { id: 'session-run-1', fork: false });
});

test('stops a conversation that never ends at the turn limit', async () => {
  const runner = fakeRunner(({ request, token }) => block(token, agentOf(request) === 'ana' ? 'bia' : 'ana', 'again'));
  const net = service(runner);
  const { id } = net.create({ folder: '.', nodes: NODES, limit: 4 });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  assert.equal(runner.starts.length, 4);
  assert.equal(net.get(id).messages.at(-1).status, 'held');
});

test('answers arrive together, and a failed agent is reported to whoever asked', async () => {
  const runner = fakeRunner(({ request, token }) => {
    if (agentOf(request) !== 'ana') return 'ok';
    return /Message from user:/.test(request.prompt) ? `${block(token, 'bia', 'a')}\n${block(token, 'caio', 'b')}` : 'Summary';
  }, { failProviders: ['codex'] });
  const net = service(runner);
  const { id } = net.create({ folder: '.', nodes: NODES });
  await net.send(id, { to: 'ana', text: 'go' });
  await settle();
  const after = net.get(id);
  assert.equal(after.nodes.find((n) => n.name === 'bia').status, 'failed');
  const second = runner.starts.filter((s) => agentOf(s.request) === 'ana').at(-1).request.prompt;
  assert.match(second, /I could not answer: boom/);
  assert.match(second, /\[caio\]\nok/);
  assert.equal(after.messages.filter((m) => m.to === 'user').length, 1);
});

test('stop cancels what is running and what is waiting', async () => {
  const runner = fakeRunner(() => 'never read');
  const net = service(runner);
  const { id } = net.create({ folder: '.', nodes: NODES });
  await net.send(id, { to: 'ana', text: 'go' });
  await net.send(id, { to: 'ana', text: 'and this' });
  net.stop(id);
  await settle();
  const after = net.get(id);
  assert.deepEqual(after.messages.map((m) => m.status), ['cancelled', 'cancelled']);
  assert.equal(after.nodes[0].status, 'idle');
  assert.equal(runner.starts.length, 1);
});

test('refuses bad input', async () => {
  const net = service(fakeRunner(() => ''));
  assert.throws(() => net.create({ folder: '.', nodes: [] }), (e) => e.code === 'network_nodes_invalid');
  assert.throws(() => net.create({ folder: '.', nodes: [NODES[0], NODES[0]] }), (e) => e.code === 'network_nodes_invalid');
  assert.throws(() => net.create({ folder: '.', nodes: [{ name: 'user', provider: 'claude' }] }), (e) => e.code === 'network_nodes_invalid');
  assert.throws(() => net.create({ folder: '', nodes: NODES }), (e) => e.code === 'folder_invalid');
  const { id } = net.create({ folder: '.', nodes: NODES });
  await assert.rejects(net.send(id, { to: 'zed', text: 'x' }), (e) => e.code === 'network_agent_unknown');
  await assert.rejects(net.send(id, { to: 'ana', text: '  ' }), (e) => e.code === 'prompt_required');
});
