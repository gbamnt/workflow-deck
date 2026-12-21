// Turns one Claude Code transcript into what the agent terminal shows: the requests, what the agent
// said, each step it took and its task list. Tool output is never included, only whether it failed.
import { open, stat } from 'node:fs/promises';
import { describeTool, redact } from './activity.js';

const MAX_READ = 6 * 1024 * 1024;
const MAX_LINES = 250;
const MAX_TEXT = 4000;

const clip = (text) => {
  const clean = redact(text).trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT - 1)}…` : clean;
};

const textOf = (content) => (typeof content === 'string'
  ? content
  : (Array.isArray(content) ? content : []).filter((block) => block.type === 'text').map((block) => block.text).join('\n'));

function createLog() {
  return { lines: [], steps: new Map(), tasks: new Map(), creating: new Map() };
}

/** Both task tools Claude Code has had: one rewrites the whole list, the other edits one item. */
function applyTask(log, block) {
  const input = block.input ?? {};
  if (block.name === 'TodoWrite' && Array.isArray(input.todos)) {
    log.tasks = new Map(input.todos.map((todo, index) => [String(index + 1), { subject: clip(todo.content), status: todo.status }]));
  } else if (block.name === 'TaskCreate') {
    log.creating.set(block.id, clip(input.subject));
  } else if (block.name === 'TaskUpdate' && input.taskId !== undefined) {
    const id = String(input.taskId);
    if (input.status === 'deleted') {
      log.tasks.delete(id);
      return;
    }
    const task = log.tasks.get(id) ?? { subject: `#${id}`, status: 'pending' };
    log.tasks.set(id, {
      subject: input.subject ? clip(input.subject) : task.subject,
      status: input.status ?? task.status,
    });
  }
}

function applyResult(log, block) {
  const step = log.steps.get(block.tool_use_id);
  if (step) step.ok = !block.is_error;
  const subject = log.creating.get(block.tool_use_id);
  if (subject === undefined) return;
  log.creating.delete(block.tool_use_id);
  if (block.is_error) return;
  const id = /#(\d+)/.exec(textOf(block.content))?.[1] ?? String(log.tasks.size + 1);
  log.tasks.set(id, { subject, status: 'pending' });
}

function addSaid(log, kind, text, at) {
  const clean = clip(text);
  // Reminders, slash commands and other machine notes arrive as tagged text.
  if (!clean || (kind === 'prompt' && clean.startsWith('<'))) return;
  log.lines.push({ kind, text: clean, at });
}

function applyLogRecord(log, record) {
  const content = record?.message?.content;
  if (!content || record.isMeta || record.isCompactSummary) return;
  const at = record.timestamp ?? null;
  if (record.type === 'user') {
    addSaid(log, 'prompt', textOf(content), at);
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === 'tool_result') applyResult(log, block);
    }
  } else if (record.type === 'assistant') {
    for (const block of Array.isArray(content) ? content : []) {
      if (block.type === 'text') addSaid(log, 'text', block.text, at);
      if (block.type !== 'tool_use') continue;
      const { kind, target, name } = describeTool(block.name, block.input);
      const step = { kind: 'step', tool: block.name.startsWith('mcp__') ? name : block.name, action: kind, text: target, at, ok: null };
      log.steps.set(block.id, step);
      log.lines.push(step);
      applyTask(log, block);
    }
  }
}

export function readLogRecords(records) {
  const log = createLog();
  for (const record of records) applyLogRecord(log, record);
  return {
    lines: log.lines.slice(-MAX_LINES),
    tasks: [...log.tasks].map(([id, task]) => ({ id, ...task })),
  };
}

const parse = (line) => {
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) return null;
  try { return JSON.parse(line); } catch { return null; }
};

/** Reads the end of the file only; `known` lets an unchanged transcript answer without being read. */
export async function readLog(file, known = '') {
  const info = await stat(file);
  const version = `${info.size}`;
  if (version === known) return { version };
  const start = Math.max(0, info.size - MAX_READ);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    // Starting in the middle of the file leaves a broken first line.
    if (start > 0) lines.shift();
    return { version, ...readLogRecords(lines.map(parse).filter(Boolean)) };
  } finally {
    await handle.close();
  }
}
