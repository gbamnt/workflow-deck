// A network is a set of agents, each with its own engine and conversation, that message each other.
// One message log holds everything: an agent's chat is its slice of it, and the map is drawn from it.
// Questions work like calls: `chain` lists who is waiting for an answer, the last one first in line.
import { randomBytes, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redact } from '../agents/activity.js';
import { applyFileEditBlocks, buildFileEditPrompt, createEditToken, summarizeFileEditBlocks } from '../chat/file-blocks.js';
import { assertEditableFolder } from '../chat/paths.js';
import { finalizeTurnChanges, undoTurn } from '../chat/undo.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';
import { runCommand } from './commands.js';
import { backupFolder, restoreFolder, runSandboxed } from './sandbox.js';
import { buildNodePrompt, MAX_MESSAGE_CHARS, parseCommands, parseReply } from './protocol.js';

export const PERSON = 'user';
const PROVIDERS = new Set(['claude', 'codex', 'gemini', 'open']);
const NODE_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u;
const MAX_NODES = 8;
const MAX_SKILLS = 4;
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
    const skills = Array.isArray(node?.skills) ? node.skills.map(String) : [];
    if (skills.length > MAX_SKILLS) return null;
    if (!NODE_NAME.test(name) || name.toLowerCase() === PERSON || names.has(name.toLowerCase()) || !PROVIDERS.has(provider)) return null;
    names.add(name.toLowerCase());
    const agent = String(node.agent || 'assistant');
    const before = previous.find((item) => item.name === name && item.provider === provider && item.agent === agent);
    return {
      name, provider, agent, skills,
      model: String(node.model ?? ''),
      role: String(node.role ?? '').trim().slice(0, 1500),
      sessionId: before?.sessionId ?? '',
      status: 'idle',
    };
  });
  if (!clean.length || clean.length > MAX_NODES || clean.includes(null)) {
    throw new ValidationError(`Add 1 to ${MAX_NODES} agents, each with its own name (letters, numbers, - or _)`, 'network_nodes_invalid', { max: MAX_NODES });
  }
  return clean;
}

function cleanFields({ title, folder, limit, allowEdit, allowCommands, forgetAllowed }, current = {}, projects = null, pathOptions = {}) {
  const projectId = current.projectId ?? '';
  const wanted = String(folder ?? current.folder ?? '').trim();
  const nextFolder = projectId ? projects.folderFor(projectId, wanted) : wanted;
  if (!nextFolder) throw new ValidationError('Folder must be an existing project folder', 'folder_invalid');
  const turns = Number(limit ?? current.limit ?? DEFAULT_LIMIT);
  const edits = Boolean(allowEdit ?? current.allowEdit);
  if (edits) assertEditableFolder(nextFolder, pathOptions);
  return {
    projectId,
    allowEdit: edits,
    allowCommands: Boolean(allowCommands ?? current.allowCommands),
    // Commands the person said may always run outside. They belong to the folder they were allowed in.
    allowed: forgetAllowed || nextFolder !== current.folder ? [] : (current.allowed ?? []),
    title: String(title ?? current.title ?? '').trim().slice(0, 60),
    folder: nextFolder,
    limit: Number.isInteger(turns) ? Math.min(MAX_LIMIT, Math.max(1, turns)) : DEFAULT_LIMIT,
  };
}

export function createNetworkService({
  store, runner, projects = null, onChange = () => {}, retryMs = RETRY_MS,
  undoRoot = join(homedir(), '.workflow-deck', 'undo'), pathOptions = {}, execute = runCommand, executeInside = runSandboxed,
}) {
  /* Live runs: runId -> { id, node, messageId, token }. `busy` also covers a run that is still starting. */
  const running = new Map();
  const busy = new Set();
  /* Approved commands still running: message id -> { id, abort }. */
  const commands = new Map();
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
    const left = (item) => item.status === 'queued' || item.status === 'working' || item.command?.state === 'running';
    if (!network.messages.some(left)) continue;
    const cancelled = cancelPending(network);
    store.save({
      ...cancelled,
      messages: cancelled.messages.map((item) => (item.command?.state === 'running'
        ? { ...item, command: { ...item.command, state: 'interrupted' } }
        : item)),
    });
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
      provider: node.provider, model: node.model, agent: node.agent, folder: network.folder, skills: node.skills ?? [],
      prompt: buildNodePrompt({ node, nodes: network.nodes, from, text, token, asked: item.chain?.at(-1) ?? '', commands: network.allowCommands }),
    };
    // Every engine edits the same way: the reply carries the file and the server checks, backs up and writes it.
    const editToken = network.allowEdit ? createEditToken() : '';
    if (editToken) request.prompt += `\n\n${buildFileEditPrompt(editToken)}`;
    const internal = {
      chat: true, label: `${node.name}: ${text.slice(0, 60)}`,
      ...(scope ? { scope } : {}), ...(editToken ? { editToken, rawResult: true } : {}),
      ...(editToken || network.allowCommands ? { blocks: true } : {}),
    };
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
      running.set(run.id, { id, node: node.name, messageIds: [...ids], chain: item.chain ?? [], token, editToken });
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

  /** Writes the files of a finished turn. Returns the reply without their contents and what changed. */
  function writeFiles(meta, run, runId) {
    if (!meta.editToken) return { reply: run.result, extra: {} };
    const raw = runner.consumeRawResult?.(runId) ?? null;
    const text = raw ? raw.text : run.result;
    const turnId = randomUUID();
    const undoDir = join(undoRoot, meta.id, turnId);
    const result = raw?.overflow
      ? { ok: false, applied: 0, errorCode: 'chat_edit_block_too_large', error: 'The reply was too large; no files were changed' }
      : applyFileEditBlocks({ text, token: meta.editToken, rootDir: store.get(meta.id).folder, undoDir, pathOptions });
    const reply = summarizeFileEditBlocks(text, meta.editToken, { written: result.ok && result.applied > 0 });
    if (!result.ok) return { reply, extra: { editError: result.error, editErrorCode: result.errorCode } };
    const changes = result.applied ? finalizeTurnChanges(undoDir) : [];
    return { reply, extra: changes.length ? { turnId, changes } : {} };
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
      const { reply, extra } = writeFiles(meta, run, runId);
      const toRun = [];
      edit(meta.id, (network) => {
        const node = network.nodes.find((item) => item.name === meta.node);
        if (!node) return network;
        const others = network.nodes.map((item) => item.name).filter((name) => name !== meta.node);
        const none = { rest: reply, commands: [] };
        const inside = network.allowCommands ? parseCommands(reply, meta.token) : none;
        const outside = network.allowCommands ? parseCommands(inside.rest, meta.token, 'WD-OUT') : none;
        const { answer, messages, unknown } = parseReply(outside.rest, meta.token, others);
        const asker = meta.chain.at(-1) ?? '';
        const back = meta.chain.slice(0, -1);
        const sent = messages.map((item) => (item.to === asker
          ? message(meta.node, item.to, item.text, 'queued', { kind: 'reply', chain: back })
          : message(meta.node, item.to, item.text, 'queued', { kind: 'ask', chain: [...meta.chain, meta.node] })));
        const note = unknown.length ? { unknown } : {};
        // With nothing left to ask, the answer goes to whoever is waiting for it; otherwise to the person.
        let said = [];
        // A turn that waits on a command does not answer yet: the output comes back first.
        const propose = (text, isOutside) => message(meta.node, PERSON, '', 'done', { command: { text, outside: isOutside, state: 'pending' }, chain: meta.chain });
        // The same command already waiting for the person is not offered a second time.
        const isNew = (isOutside) => (text) => !network.messages.some((item) => item.from === meta.node && item.command?.state === 'pending' && item.command.outside === isOutside && item.command.text === text);
        const proposals = [...inside.commands.filter(isNew(false)).map((text) => propose(text, false)), ...outside.commands.filter(isNew(true)).map((text) => propose(text, true))];
        for (const item of proposals) toRun.push(item);
        if (proposals.length) said = answer ? [message(meta.node, PERSON, answer, 'done', note)] : [];
        else if (asker && !sent.length) said = [message(meta.node, asker, answer || '(no answer)', 'queued', { kind: 'reply', chain: back, ...note })];
        else if (answer || !sent.length) said = [message(meta.node, PERSON, answer, 'done', note)];
        let next = network;
        for (const messageId of meta.messageIds) next = setMessage(next, messageId, { status: 'done' });
        next = setNode(next, meta.node, {
          status: 'idle',
          sessionId: (node.provider === 'claude' ? run.sessionId : run.conversationId) || node.sessionId,
        });
        // What happened to the files is shown on the first message of the turn.
        const [first, ...rest] = [...said, ...proposals, ...sent];
        return { ...next, messages: [...next.messages, ...(first ? [{ ...first, ...extra }, ...rest] : [])] };
      });
      if (toRun.length) autoRun(meta.id, toRun);
    }
    if (finished) pump();
  }

  runner.subscribe(collect);

  /** Runs one command where it belongs. Returns what to tell the agent, or '' if the person stopped it. */
  async function perform(id, proposal) {
    const network = store.get(id);
    const { text, outside } = proposal.command;
    const abort = new AbortController();
    commands.set(proposal.id, { id, abort });
    setCommand(id, proposal.id, { state: 'running' });
    let result;
    try {
      const cwd = network.projectId ? projects.folderFor(network.projectId, network.folder) : network.folder;
      result = await (outside ? execute : executeInside)(text, cwd, { signal: abort.signal });
    } catch (error) {
      result = { code: -1, output: error.message };
    }
    commands.delete(proposal.id);
    const output = redact(result.output || '');
    setCommand(id, proposal.id, { state: 'done', code: result.code, output });
    return abort.signal.aborted ? '' : `Command:\n${text}\nExit code: ${result.code}\nOutput:\n${output || '(empty)'}`;
  }

  /** What needs no click: commands confined to the folder, and those the person said may always run. */
  async function autoRun(id, proposals) {
    const network = store.get(id);
    const inside = proposals.filter((item) => !item.command.outside);
    const ready = [...inside, ...proposals.filter((item) => item.command.outside && network.allowed?.includes(item.command.text))];
    if (!ready.length) return;
    if (inside.length) {
      // Without a copy to go back to, the person decides.
      const snapshot = `before-${inside[0].id}`;
      let copied = false;
      try { copied = backupFolder(network.folder, join(undoRoot, id, snapshot)); } catch { /* unreadable: ask */ }
      if (!copied) {
        for (const item of inside) setCommand(id, item.id, { noBackup: true });
        return;
      }
      for (const item of inside) setCommand(id, item.id, { snapshot });
    }
    const results = [];
    for (const item of ready) {
      // Stop, or a click, may have got there first.
      if (store.get(id).messages.find((entry) => entry.id === item.id)?.command.state !== 'pending') continue;
      const result = await perform(id, item);
      if (!result) return;
      results.push(result);
    }
    const waiting = proposals.filter((item) => !ready.includes(item)).map((item) => item.command.text);
    if (waiting.length) results.push(`Still waiting for the person to allow these, so do not ask for them again:\n${waiting.join('\n')}`);
    if (results.length) report(id, ready[0], results.join('\n\n'));
  }

  /** Tells the agent what became of its command. It does not open a new round of turns. */
  function report(id, proposal, text) {
    edit(id, (network) => ({
      ...network,
      messages: [...network.messages, message(PERSON, proposal.from, text, 'queued', { chain: proposal.chain ?? [] })],
    }));
    pump();
  }

  const setCommand = (id, messageId, patch) => edit(id, (network) => ({
    ...network,
    messages: network.messages.map((item) => (item.id === messageId ? { ...item, command: { ...item.command, ...patch } } : item)),
  }));

  return {
    list: () => ({
      networks: store.list().map(({ id, projectId = '', title, folder, nodes, updatedAt }) => ({
        id, projectId, title, folder, updatedAt, agents: nodes.length, working: nodes.some((node) => node.status === 'working'),
        members: nodes.map(({ name, role, provider, agent, status }) => ({ name, role, provider, agent, status })),
      })),
    }),
    get: (id) => store.get(id),
    create(input = {}) {
      const saved = store.save({
        id: randomUUID(), ...cleanFields(input, { projectId: String(input.projectId ?? '') }, projects, pathOptions), nodes: cleanNodes(input.nodes),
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
      const fields = cleanFields(input, current, projects, pathOptions);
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
    /** The person runs or refuses one command. "always" lets this exact one run outside from now on. */
    decide(id, messageId, { run, always = false } = {}) {
      const network = store.get(id);
      const proposal = network.messages.find((item) => item.id === messageId && item.command);
      if (!proposal) throw new NotFoundError('That command is not in this team', 'network_command_unknown');
      if (proposal.command.state !== 'pending') throw new ConflictError('That command was already decided', 'network_command_decided');
      const { text, outside } = proposal.command;
      if (run !== true) {
        setCommand(id, messageId, { state: 'refused' });
        report(id, proposal, `The person refused to run this command:\n${text}`);
        return store.get(id);
      }
      if (!network.allowCommands) throw new ConflictError('This team may not run commands', 'network_command_disabled');
      if (always && outside) edit(id, (current) => ({ ...current, allowed: [...new Set([...(current.allowed ?? []), text])].slice(-50) }));
      perform(id, proposal).then((result) => { if (result) report(id, proposal, result); });
      return store.get(id);
    },
    /** Puts the folder back as it was before a command that ran on its own. */
    restore(id, messageId) {
      const network = store.get(id);
      const item = network.messages.find((entry) => entry.id === messageId);
      if (!item?.command?.snapshot) throw new NotFoundError('There is no copy from before that command', 'chat_undo_not_found');
      restoreFolder(join(undoRoot, id, item.command.snapshot), network.folder);
      setCommand(id, messageId, { restored: true });
      return store.get(id);
    },
    undo(id, turnId, { force = false } = {}) {
      if (!store.get(id).messages.some((item) => item.turnId === turnId)) {
        throw new NotFoundError('There are no saved file backups for this reply', 'chat_undo_not_found');
      }
      const result = undoTurn(join(undoRoot, id, turnId), { force });
      if (result.undone) {
        const at = now();
        edit(id, (network) => ({
          ...network,
          messages: network.messages.map((item) => (item.turnId === turnId ? { ...item, undoneAt: at } : item)),
        }));
      }
      return result;
    },
    stop(id) {
      edit(id, cancelPending);
      for (const meta of commands.values()) if (meta.id === id) meta.abort.abort();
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
