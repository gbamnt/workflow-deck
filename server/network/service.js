// A network is a set of agents, each with its own engine and conversation, that message each other.
// One message log holds everything: an agent's chat is its slice of it, and the map is drawn from it.
// Questions work like calls: `chain` lists who is waiting for an answer, the last one first in line.
import { randomBytes, randomUUID } from 'node:crypto';
import { redact } from '../agents/activity.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';
import { buildNodePrompt, MAX_MESSAGE_CHARS, parseReply } from './protocol.js';

export const PERSON = 'user';
const PROVIDERS = new Set(['claude', 'codex', 'gemini', 'open']);
const NODE_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u;
const MAX_NODES = 8;
const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 40;
const MAX_LOG = 300;
const RETRY_MS = 5000;

function cleanNodes(nodes, previous = []) {
  const list = Array.isArray(nodes) ? nodes : [];
  const names = new Set();
  const clean = list.map((node) => {
    const name = String(node?.name ?? '').trim();
    const provider = String(node?.provider ?? 'claude');
    if (!NODE_NAME.test(name) || name.toLowerCase() === PERSON || names.has(name.toLowerCase()) || !PROVIDERS.has(provider)) return null;
    names.add(name.toLowerCase());
    const agent = String(node.agent || 'assistant');
    const before = previous.find((item) => item.name === name && item.provider === provider && item.agent === agent);
    return {
      name, provider, agent,
      model: String(node.model ?? ''),
      role: String(node.role ?? '').trim().slice(0, 400),
      sessionId: before?.sessionId ?? '',
      status: 'idle',
    };
  });
  if (!clean.length || clean.length > MAX_NODES || clean.includes(null)) {
    throw new ValidationError(`Add 1 to ${MAX_NODES} agents, each with its own name (letters, numbers, - or _)`, 'network_nodes_invalid', { max: MAX_NODES });
  }
  return clean;
}

function cleanFields({ title, folder, limit }, current = {}, projects = null) {
  const projectId = current.projectId ?? '';
  const wanted = String(folder ?? current.folder ?? '').trim();
  const nextFolder = projectId ? projects.folderFor(projectId, wanted) : wanted;
  if (!nextFolder) throw new ValidationError('Folder must be an existing project folder', 'folder_invalid');
  const turns = Number(limit ?? current.limit ?? DEFAULT_LIMIT);
  return {
    projectId,
    title: String(title ?? current.title ?? '').trim().slice(0, 60),
    folder: nextFolder,
    limit: Number.isInteger(turns) ? Math.min(MAX_LIMIT, Math.max(1, turns)) : DEFAULT_LIMIT,
  };
}

export function createNetworkService({ store, runner, projects = null, onChange = () => {}, retryMs = RETRY_MS }) {
  /* Live runs: runId -> { id, node, messageId, token }. `busy` also covers a run that is still starting. */
  const running = new Map();
  const busy = new Set();
  let retry = null;

  const key = (id, node) => `${id}\n${node}`;
  const now = () => new Date().toISOString();
  const message = (from, to, text, status, extra = {}) => ({ id: randomUUID(), from, to, text, status, at: now(), ...extra });

  function edit(id, change) {
    let current;
    try { current = store.get(id); } catch { return null; }
    const next = change(current);
    const saved = store.save({ ...next, messages: next.messages.slice(-MAX_LOG), updatedAt: now() });
    onChange();
    return saved;
  }

  const setNode = (network, name, patch) => ({
    ...network,
    nodes: network.nodes.map((node) => (node.name === name ? { ...node, ...patch } : node)),
  });
  const setMessage = (network, messageId, patch) => ({
    ...network,
    messages: network.messages.map((item) => (item.id === messageId ? { ...item, ...patch } : item)),
  });
  const cancelPending = (network) => ({
    ...network,
    nodes: network.nodes.map((node) => ({ ...node, status: 'idle' })),
    messages: network.messages.map((item) => (item.status === 'queued' || item.status === 'working' ? { ...item, status: 'cancelled' } : item)),
  });

  // Whatever was on its way when the dashboard closed is not resumed on its own: it spends the plan.
  for (const network of store.list()) {
    if (network.messages.some((item) => item.status === 'queued' || item.status === 'working')) store.save(cancelPending(network));
  }

  function fail(id, name, messageId, error, errorCode = null) {
    edit(id, (network) => {
      const item = network.messages.find((entry) => entry.id === messageId);
      const next = setMessage(setNode(network, name, { status: 'failed' }), messageId, { status: 'failed', error: redact(error || ''), errorCode });
      const chain = item?.chain ?? [];
      if (!chain.length) return next;
      // Whoever asked is told, so it can still answer with what it has.
      const notice = message(name, chain.at(-1), `I could not answer: ${redact(error || 'the run failed').slice(0, 300)}`, 'queued', { kind: 'reply', chain: chain.slice(0, -1) });
      return { ...next, messages: [...next.messages, notice] };
    });
  }

  /** An answer waits until everything else asked on behalf of the same agent is finished, so they arrive together. */
  const ready = (network, item) => !busy.has(key(network.id, item.to)) && (item.kind !== 'reply' || !network.messages.some(
    (other) => (other.status === 'queued' || other.status === 'working') && other.chain?.includes(item.to),
  ));

  async function deliver(id, node, items) {
    const ids = new Set(items.map((item) => item.id));
    const mark = (network, status) => ({ ...network, messages: network.messages.map((item) => (ids.has(item.id) ? { ...item, status } : item)) });
    const item = items[0];
    const from = items.map((entry) => entry.from).join(', ');
    let text = items.length === 1 ? item.text : items.map((entry) => `[${entry.from}]\n${entry.text}`).join('\n\n');
    const token = randomBytes(6).toString('hex');
    const network = store.get(id);
    busy.add(key(id, node.name));
    edit(id, (current) => mark(setNode({ ...current, used: current.used + 1 }, node.name, { status: 'working' }), 'working'));
    let scope = null;
    try {
      if (network.projectId) scope = projects.scope(network.projectId, projects.folderFor(network.projectId, network.folder));
    } catch (error) {
      busy.delete(key(id, node.name));
      for (const entry of items) fail(id, node.name, entry.id, error.message, error.code ?? null);
      return;
    }
    // Open models keep no conversation of their own, so their recent messages go along.
    if (node.provider === 'open') {
      const before = network.messages
        .filter((entry) => entry.status === 'done' && (entry.from === node.name || entry.to === node.name))
        .slice(-6).map((entry) => `${entry.from} to ${entry.to}: ${entry.text.slice(0, 700)}`);
      if (before.length) text = `Earlier messages:\n${before.join('\n')}\n\nNow:\n${text}`;
    }
    const request = {
      provider: node.provider, model: node.model, agent: node.agent, folder: network.folder,
      prompt: buildNodePrompt({ node, nodes: network.nodes, from, text, token, asked: item.chain?.at(-1) ?? '' }),
    };
    const internal = { chat: true, label: `${node.name}: ${text.slice(0, 60)}`, ...(scope ? { scope } : {}) };
    if (node.sessionId && node.provider === 'claude') request.resume = { id: node.sessionId, fork: false };
    else if (node.sessionId) internal.conversationId = node.sessionId;
    try {
      const run = await runner.start(request, { internal });
      // Stop may have been pressed while the command line was starting.
      if (store.get(id).messages.find((entry) => entry.id === item.id)?.status !== 'working') {
        busy.delete(key(id, node.name));
        runner.stop(run.id);
        return;
      }
      running.set(run.id, { id, node: node.name, messageIds: [...ids], chain: item.chain ?? [], token });
      collect();
    } catch (error) {
      busy.delete(key(id, node.name));
      if (error?.code === 'run_limit_reached') {
        // Another part of the dashboard is using the slots; the message goes back to the queue.
        edit(id, (current) => mark(setNode({ ...current, used: current.used - 1 }, node.name, { status: 'waiting' }), 'queued'));
        retry ??= setTimeout(() => { retry = null; pump(); }, retryMs);
        retry.unref?.();
        return;
      }
      for (const entry of items) fail(id, node.name, entry.id, error.message, error.code ?? null);
      pump();
    }
  }

  /** Starts every agent that has a message waiting and is not already working. */
  function pump() {
    for (const { id } of store.list()) {
      for (;;) {
        const network = store.get(id);
        const item = network.messages.find((entry) => entry.status === 'queued' && ready(network, entry));
        if (!item) break;
        const node = network.nodes.find((entry) => entry.name === item.to);
        if (!node) { edit(id, (current) => setMessage(current, item.id, { status: 'cancelled' })); continue; }
        if (network.used >= network.limit) { edit(id, (current) => setMessage(current, item.id, { status: 'held' })); continue; }
        // Answers to the same agent are handed over in one turn.
        const items = item.kind === 'reply'
          ? network.messages.filter((entry) => entry.status === 'queued' && entry.kind === 'reply' && entry.to === item.to)
          : [item];
        deliver(id, node, items);
        // Not busy any more means it could not start; stop here instead of trying it again right away.
        if (!busy.has(key(id, node.name))) break;
      }
    }
  }

  function collect() {
    if (!running.size) return;
    const runs = new Map(runner.list().map((run) => [run.id, run]));
    let finished = false;
    for (const [runId, meta] of [...running]) {
      const run = runs.get(runId);
      if (!run || run.status === 'running') continue;
      running.delete(runId);
      busy.delete(key(meta.id, meta.node));
      finished = true;
      if (run.status !== 'done') {
        for (const messageId of meta.messageIds) fail(meta.id, meta.node, messageId, run.error, run.errorCode ?? null);
        continue;
      }
      edit(meta.id, (network) => {
        const node = network.nodes.find((item) => item.name === meta.node);
        if (!node) return network;
        const others = network.nodes.map((item) => item.name).filter((name) => name !== meta.node);
        const { answer, messages, unknown } = parseReply(run.result, meta.token, others);
        const asker = meta.chain.at(-1) ?? '';
        const back = meta.chain.slice(0, -1);
        const sent = messages.map((item) => (item.to === asker
          ? message(meta.node, item.to, item.text, 'queued', { kind: 'reply', chain: back })
          : message(meta.node, item.to, item.text, 'queued', { kind: 'ask', chain: [...meta.chain, meta.node] })));
        const note = unknown.length ? { unknown } : {};
        // With nothing left to ask, the answer goes to whoever is waiting for it; otherwise to the person.
        let said = [];
        if (asker && !sent.length) said = [message(meta.node, asker, answer || '(no answer)', 'queued', { kind: 'reply', chain: back, ...note })];
        else if (answer || !sent.length) said = [message(meta.node, PERSON, answer, 'done', note)];
        let next = network;
        for (const messageId of meta.messageIds) next = setMessage(next, messageId, { status: 'done' });
        next = setNode(next, meta.node, {
          status: 'idle',
          sessionId: (node.provider === 'claude' ? run.sessionId : run.conversationId) || node.sessionId,
        });
        return { ...next, messages: [...next.messages, ...said, ...sent] };
      });
    }
    if (finished) pump();
  }

  runner.subscribe(collect);

  return {
    list: () => ({
      networks: store.list().map(({ id, projectId = '', title, folder, nodes, updatedAt }) => ({
        id, projectId, title, folder, updatedAt, agents: nodes.length, working: nodes.some((node) => node.status === 'working'),
      })),
    }),
    get: (id) => store.get(id),
    create(input = {}) {
      const saved = store.save({
        id: randomUUID(), ...cleanFields(input, { projectId: String(input.projectId ?? '') }, projects), nodes: cleanNodes(input.nodes),
        messages: [], used: 0, createdAt: now(), updatedAt: now(),
      });
      onChange();
      return saved;
    },
    update(id, input = {}) {
      const current = store.get(id);
      if (current.nodes.some((node) => busy.has(key(id, node.name)))) {
        throw new ConflictError('Stop the agents before changing this network', 'network_busy');
      }
      const fields = cleanFields(input, current, projects);
      // A conversation belongs to its folder, so moving the network starts them over.
      const previous = fields.folder === current.folder ? current.nodes : [];
      const nodes = cleanNodes(input.nodes ?? current.nodes, previous);
      return edit(id, (network) => ({ ...network, ...fields, nodes }));
    },
    remove(id) {
      this.stop(id);
      store.remove(id);
      onChange();
    },
    async send(id, { to, text } = {}) {
      const network = store.get(id);
      if (!network.nodes.some((node) => node.name === to)) throw new NotFoundError('That agent is not in this network', 'network_agent_unknown');
      const body = String(text ?? '').trim();
      if (!body || body.length > MAX_MESSAGE_CHARS) {
        throw new ValidationError(`Write a message of up to ${MAX_MESSAGE_CHARS} characters`, body ? 'prompt_invalid' : 'prompt_required', { max: MAX_MESSAGE_CHARS });
      }
      // A message from the person opens a new round of turns.
      edit(id, (current) => ({ ...current, used: 0, messages: [...current.messages, message(PERSON, to, body, 'queued')] }));
      pump();
      return store.get(id);
    },
    stop(id) {
      edit(id, cancelPending);
      for (const [runId, meta] of [...running]) {
        if (meta.id !== id) continue;
        running.delete(runId);
        busy.delete(key(id, meta.node));
        try { runner.stop(runId); } catch { /* already finished */ }
      }
      return store.get(id);
    },
  };
}
