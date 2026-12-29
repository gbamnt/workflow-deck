// Reads what ChatGPT (Codex) agents are doing from ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl.
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { redact } from './activity.js';
import { activityOf } from './transcript.js';
import { describeProject, mergeNested, projectFor } from './projects.js';

/** A run started by the dashboard carries instructions around the request; only the request names it. */
const askedPart = (text) => String(text).replace(/^Your role:[\s\S]*?The request:\s*/, '').replace(/\s*How to work here:[\s\S]*$/, '');

const DEFAULT_WINDOW_MS = 4 * 60 * 60_000;
const ABOUT_TTL_MS = 5 * 60_000;
const MAX_FIRST_READ = 24 * 1024 * 1024;
const MAX_LOG_READ = 6 * 1024 * 1024;
const MAX_LOG_LINES = 250;
const MAX_TEXT = 4000;
const MAX_TARGET = 80;
const HISTORY_LIMIT = 20;
const TASK_LIMIT = 220;

const list = (dir) => readdir(dir, { withFileTypes: true }).catch(() => []);
const modified = (file) => stat(file).then((info) => info.mtimeMs, () => 0);
const bump = (counter, key) => { counter[key] = (counter[key] ?? 0) + 1; };
const counts = (counter) => Object.entries(counter)
  .map(([name, count]) => ({ name, count }))
  .sort((a, b) => b.count - a.count);

const clip = (text, max = MAX_TARGET) => {
  const clean = redact(text).replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const clipMultiline = (text) => {
  const clean = redact(text).trim();
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT - 1)}…` : clean;
};

const parseJson = (text) => {
  if (typeof text !== 'string') return text && typeof text === 'object' ? text : {};
  try { return JSON.parse(text); } catch { return {}; }
};

const KINDS = {
  reading: ['read_file', 'view_image'],
  writing: ['apply_patch', 'write_file', 'edit_file'],
  running: ['shell', 'shell_command', 'exec_command', 'write_stdin'],
  web: ['web_search', 'open_url'],
  delegating: ['spawn_agent', 'send_input', 'wait'],
  planning: ['update_plan'],
};

const KIND_BY_TOOL = new Map(Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind])));

export function describeCodexTool(name, rawArgs = '') {
  if (String(name).startsWith('mcp__')) {
    const [, server, ...rest] = String(name).split('__');
    return { kind: 'mcp', target: clip(rest.join('__')), group: 'mcp', name: server || 'mcp' };
  }
  const args = parseJson(rawArgs);
  let target = '';
  if (args.path || args.file_path) target = basename(String(args.path ?? args.file_path));
  else if (name === 'web_search') target = args.q ?? args.query ?? '';
  else if (name === 'spawn_agent') target = args.agent_type ?? args.role ?? '';
  else if (name === 'update_plan') target = args.explanation ?? '';
  // Never expose raw shell commands in target.
  return {
    kind: KIND_BY_TOOL.get(name) ?? 'working',
    target: clip(target),
    group: 'tool',
    name: String(name ?? 'tool'),
    args,
  };
}

function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block && (block.type === 'input_text' || block.type === 'output_text' || block.type === 'text'))
    .map((block) => block.text ?? '')
    .join('\n');
}

function cleanUserText(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.startsWith('<') || text.startsWith('# AGENTS.md')) return '';
  return redact(text).replace(/\s+/g, ' ');
}

export function createCodexTranscript() {
  return {
    sessionId: null,
    cwd: '',
    model: null,
    effort: null,
    task: '',
    firstTask: '',
    startedAt: null,
    lastAt: null,
    pending: new Map(),
    tools: {},
    skills: {},
    mcps: {},
    tokens: { input: 0, output: 0 },
    files: [],
    history: [],
    action: null,
    turnEnded: false,
  };
}

export function applyCodexRecord(state, record) {
  if (!record || typeof record !== 'object') return state;
  const at = record.timestamp ?? null;
  if (at) {
    state.startedAt ??= at;
    state.lastAt = at;
  }
  const payload = record.payload ?? {};

  if (record.type === 'session_meta') {
    state.sessionId = payload.id ?? payload.session_id ?? state.sessionId;
    if (payload.cwd) state.cwd = payload.cwd;
    return state;
  }

  if (record.type === 'turn_context') {
    if (payload.model) state.model = payload.model;
    if (payload.effort) state.effort = payload.effort;
    if (payload.cwd) state.cwd = payload.cwd;
    return state;
  }

  if (record.type === 'token_usage_record') {
    if (payload.model) state.model = payload.model;
    const total = payload.thread_token_usage ?? payload.usage;
    if (total) {
      state.tokens.input = Number(total.input_tokens ?? state.tokens.input);
      state.tokens.output = Number(total.output_tokens ?? state.tokens.output);
    }
    return state;
  }

  if (record.type === 'event_msg') {
    if (payload.type === 'task_started') {
      state.turnEnded = false;
      state.pending.clear();
    } else if (payload.type === 'task_complete') {
      state.turnEnded = true;
      state.pending.clear();
    } else if (payload.type === 'user_message') {
      const text = cleanUserText(payload.message ?? payload.text);
      if (text) {
        state.task = askedPart(text).slice(0, TASK_LIMIT);
        if (!state.firstTask) state.firstTask = state.task;
      }
      state.turnEnded = false;
      state.pending.clear();
    } else if (payload.type === 'token_count') {
      const total = payload.info?.total_token_usage;
      if (total) {
        state.tokens.input = Number(total.input_tokens ?? state.tokens.input);
        state.tokens.output = Number(total.output_tokens ?? state.tokens.output);
      }
    }
    return state;
  }

  if (record.type === 'response_item') {
    if (payload.type === 'message' && payload.role === 'user') {
      const text = cleanUserText(extractMessageText(payload.content));
      if (text) {
        state.task = askedPart(text).slice(0, TASK_LIMIT);
        if (!state.firstTask) state.firstTask = state.task;
      }
    } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
      const info = describeCodexTool(payload.name, payload.arguments ?? payload.input);
      const id = payload.call_id ?? payload.id ?? `${at}:${payload.name}`;
      const action = { kind: info.kind, target: info.target, group: info.group, name: info.name, at };
      state.pending.set(id, action);
      state.action = action;
      state.turnEnded = false;
      const file = info.args?.path ?? info.args?.file_path;
      if (typeof file === 'string' && state.files.length < 400) state.files.push(file);
      if (info.group === 'mcp') bump(state.mcps, info.name);
      else bump(state.tools, payload.name);
      state.history.push(action);
      if (state.history.length > HISTORY_LIMIT) state.history.shift();
    } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
      if (payload.call_id) state.pending.delete(payload.call_id);
    }
  }
  return state;
}

function createReader() {
  const files = new Map();

  return {
    async read(file) {
      const info = await stat(file);
      let entry = files.get(file);
      if (!entry || info.size < entry.offset) {
        entry = { offset: Math.max(0, info.size - MAX_FIRST_READ), transcript: createCodexTranscript() };
        files.set(file, entry);
      }
      if (info.size === entry.offset) return entry;

      const handle = await open(file, 'r');
      try {
        const buffer = Buffer.alloc(info.size - entry.offset);
        await handle.read(buffer, 0, buffer.length, entry.offset);
        const end = buffer.lastIndexOf(10);
        if (end < 0) return entry;
        entry.offset += end + 1;
        for (const line of buffer.toString('utf8', 0, end).split('\n')) {
          if (!line.trim()) continue;
          try {
            applyCodexRecord(entry.transcript, JSON.parse(line));
          } catch { /* a damaged line must not stop the dashboard */ }
        }
      } finally {
        await handle.close();
      }
      return entry;
    },
  };
}

/** Walks YYYY/MM/DD session folders looking for rollout-*.jsonl modified since `since`. */
async function findSessions(dir, since, depth = 3) {
  const entries = await list(dir);
  if (depth === 0) {
    const found = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const file = join(dir, entry.name);
      if (await modified(file) >= since) found.push(file);
    }
    return found;
  }
  const dirs = entries.filter((entry) => entry.isDirectory()).sort((a, b) => b.name.localeCompare(a.name));
  const found = [];
  for (const entry of dirs) {
    found.push(...await findSessions(join(dir, entry.name), since, depth - 1));
  }
  return found;
}

export function readCodexLogRecords(records) {
  const lines = [];
  let tasks = [];
  const steps = new Map();

  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const at = record.timestamp ?? null;
    const payload = record.payload ?? {};

    if (record.type === 'event_msg') {
      if (payload.type === 'user_message') {
        const text = cleanUserText(payload.message ?? payload.text);
        if (text) lines.push({ kind: 'prompt', text: clipMultiline(text), at });
      } else if (payload.type === 'task_complete' && typeof payload.last_agent_message === 'string' && payload.last_agent_message.trim()) {
        lines.push({ kind: 'text', text: clipMultiline(payload.last_agent_message), at });
      }
    } else if (record.type === 'response_item') {
      if (payload.type === 'message' && payload.role === 'user') {
        const text = cleanUserText(extractMessageText(payload.content));
        if (text) lines.push({ kind: 'prompt', text: clipMultiline(text), at });
      } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        const info = describeCodexTool(payload.name, payload.arguments ?? payload.input);
        const step = { kind: 'step', tool: info.group === 'mcp' ? info.name : payload.name, action: info.kind, text: info.target, at, ok: null };
        if (payload.call_id) steps.set(payload.call_id, step);
        lines.push(step);
        if (payload.name === 'update_plan' && Array.isArray(info.args?.plan)) {
          tasks = info.args.plan.map((item, index) => ({
            id: String(index + 1),
            subject: clipMultiline(item.step ?? ''),
            status: item.status ?? 'pending',
          }));
        }
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        const step = steps.get(payload.call_id);
        if (step) step.ok = !String(payload.output ?? '').startsWith('Error');
      }
    }
  }
  return { lines: lines.slice(-MAX_LOG_LINES), tasks };
}

export async function readCodexLog(file, known = '') {
  const info = await stat(file);
  const version = `${info.size}`;
  if (version === known) return { version };
  const start = Math.max(0, info.size - MAX_LOG_READ);
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(info.size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    const records = lines.map((line) => {
      if (!line.trim()) return null;
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
    return { version, ...readCodexLogRecords(records) };
  } finally {
    await handle.close();
  }
}

export function createCodexSource({ codexHome = join(homedir(), '.codex'), windowMs = DEFAULT_WINDOW_MS, now = Date.now } = {}) {
  const reader = createReader();
  const abouts = new Map();
  const folders = new Set();
  let transcripts = new Map();

  function aboutOf(dir) {
    if (!dir) return '';
    let cached = abouts.get(dir);
    if (!cached || now() - cached.at > ABOUT_TTL_MS) {
      cached = { at: now(), text: describeProject(dir) };
      abouts.set(dir, cached);
    }
    return cached.text;
  }

  async function snapshot() {
    const since = now() - windowMs;
    const files = new Map();
    const agents = [];

    for (const file of await findSessions(join(codexHome, 'sessions'), since)) {
      const read = await reader.read(file);
      const { transcript } = read;
      const rawId = transcript.sessionId || basename(file, '.jsonl');
      const id = `c:${rawId}`;
      const project = projectFor(transcript.cwd, transcript.files);
      if (project.dir) folders.add(project.dir);
      const activity = activityOf(transcript, now());
      files.set(id, file);
      agents.push({
        id,
        parentId: null,
        kind: 'session',
        type: 'ChatGPT (Codex)',
        title: clip(transcript.firstTask || transcript.task || 'ChatGPT (Codex)', 60),
        provider: 'codex',
        project: project.name || 'ChatGPT',
        cwd: transcript.cwd,
        projectDir: project.dir,
        projectAbout: aboutOf(project.dir),
        model: transcript.model,
        effort: transcript.effort,
        activity: activity.kind,
        target: activity.action?.target ?? '',
        tool: activity.action?.name ?? '',
        task: transcript.task,
        startedAt: transcript.startedAt,
        lastAt: transcript.lastAt,
        tools: counts(transcript.tools),
        skills: counts(transcript.skills),
        mcps: counts(transcript.mcps),
        tokens: { ...transcript.tokens },
        history: transcript.history.slice(-12).reverse(),
        definition: null,
      });
    }

    transcripts = files;
    return { agents: mergeNested(agents) };
  }

  return {
    id: 'codex',
    demo: false,
    snapshot,
    log: async (id, known) => (transcripts.has(id) ? readCodexLog(transcripts.get(id), known) : null),
    folders: () => [...folders],
  };
}
