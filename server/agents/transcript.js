// Folds Claude Code transcript records into the current state of one agent.
// The state is an accumulator owned by the reader: records are applied to it in file order.
import { describeTool, redact } from './activity.js';

const HISTORY_LIMIT = 20;
const TASK_LIMIT = 220;
const IDLE_AFTER_MS = 10 * 60_000;

export function createTranscript() {
  return {
    model: null,
    effort: null,
    task: '',
    startedAt: null,
    lastAt: null,
    pending: new Map(),
    tools: {},
    skills: {},
    mcps: {},
    tokens: { input: 0, output: 0 },
    messageIds: new Set(),
    delegations: new Set(),
    files: [],
    history: [],
    action: null,
    turnEnded: false,
  };
}

const bump = (counter, key) => { counter[key] = (counter[key] ?? 0) + 1; };

function applyPrompt(state, record) {
  const text = String(record.message.content).trim();
  // Slash commands, reminders and tool noise arrive as tagged text; they are not the task.
  if (record.isMeta || text.startsWith('<')) return;
  state.task = redact(text).replace(/\s+/g, ' ').slice(0, TASK_LIMIT);
  state.turnEnded = false;
  state.pending.clear();
}

function applyToolUse(state, block, at) {
  const action = { ...describeTool(block.name, block.input), at };
  state.pending.set(block.id, action);
  state.action = action;
  const file = block.input?.file_path ?? block.input?.notebook_path;
  if (typeof file === 'string' && state.files.length < 400) state.files.push(file);
  if (action.group === 'mcp') bump(state.mcps, action.name);
  else bump(state.tools, block.name);
  if (action.group === 'skill') bump(state.skills, action.name);
  if (action.kind === 'delegating') state.delegations.add(block.id);
  state.history.push(action);
  if (state.history.length > HISTORY_LIMIT) state.history.shift();
}

function applyAssistant(state, record) {
  const message = record.message;
  if (message.model && !message.model.startsWith('<')) state.model = message.model;
  if (record.effort) state.effort = record.effort;
  if (message.usage && !state.messageIds.has(message.id)) {
    state.messageIds.add(message.id);
    state.tokens.input += message.usage.input_tokens ?? 0;
    state.tokens.output += message.usage.output_tokens ?? 0;
  }
  state.turnEnded = false;
  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (block.type === 'tool_use') applyToolUse(state, block, record.timestamp);
    if (block.type === 'text' && message.stop_reason === 'end_turn') state.turnEnded = true;
  }
}

export function applyRecord(state, record) {
  if (!record?.message || (record.type !== 'user' && record.type !== 'assistant')) return state;
  if (record.timestamp) {
    state.startedAt ??= record.timestamp;
    state.lastAt = record.timestamp;
  }
  if (record.type === 'assistant') {
    applyAssistant(state, record);
  } else if (typeof record.message.content === 'string') {
    applyPrompt(state, record);
  } else {
    for (const block of record.message.content ?? []) {
      if (block.type === 'tool_result') state.pending.delete(block.tool_use_id);
    }
  }
  return state;
}

export function activityOf(state, now, { status = null, finished = false, subagent = false } = {}) {
  const pending = [...state.pending.values()].at(-1);
  if (finished) return { kind: 'done', action: state.action };
  if (state.turnEnded) return { kind: subagent ? 'done' : 'waiting', action: state.action };
  const silent = !state.lastAt || now - Date.parse(state.lastAt) > IDLE_AFTER_MS;
  if (status === 'idle') return { kind: 'waiting', action: state.action };
  if (silent && status !== 'busy') return { kind: 'idle', action: state.action };
  if (pending) return { kind: pending.kind, action: pending };
  return { kind: 'thinking', action: state.action };
}
