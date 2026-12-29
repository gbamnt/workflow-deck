// Reads what Google Antigravity agents are doing from ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl.
import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { redact } from './activity.js';
import { activityOf } from './transcript.js';
import { describeProject, mergeNested } from './projects.js';

const DEFAULT_WINDOW_MS = 4 * 60 * 60_000;
const ABOUT_TTL_MS = 5 * 60_000;
const MAX_FIRST_READ = 24 * 1024 * 1024;
const MAX_LOG_READ = 6 * 1024 * 1024;
const MAX_LOG_LINES = 250;
const MAX_TEXT = 4000;
const MAX_TARGET = 80;
const HISTORY_LIMIT = 20;
const TASK_LIMIT = 220;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_MARKERS = ['.git', 'package.json', 'CLAUDE.md', 'AGENTS.md', '.claude', '.agent'];
const GENERIC = /^(src|dist|bin|lib|build|public|server|test|tests|scripts?|docs|node_modules|\..+)$/i;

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

const baseName = (path) => String(path ?? '').split(/[\\/]/).pop();

/** Antigravity stores each argument value in transcript.jsonl as a JSON-encoded string. */
export function parseArg(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function parseArgs(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const parsed = {};
  for (const [key, value] of Object.entries(raw)) parsed[key] = parseArg(value);
  return parsed;
}

const KINDS = {
  reading: ['read_file', 'read_resource', 'list_resources'],
  writing: ['write_file', 'edit_file'],
  running: ['run_command', 'manage_task'],
  searching: ['search_marketplace'],
  web: ['search_web'],
  delegating: ['invoke_subagent', 'send_message', 'run_workflow', 'define_subagent', 'swarm'],
  asking: ['ask_question'],
  planning: ['update_focus', 'update_steps', 'schedule'],
};

const KIND_BY_TOOL = new Map(Object.entries(KINDS).flatMap(([kind, names]) => names.map((name) => [name, kind])));

export function describeAntigravityTool(name, rawArgs = {}) {
  const args = parseArgs(rawArgs);
  if (name === 'call_mcp_tool') {
    const server = String(args.ServerName ?? 'mcp');
    const tool = String(args.ToolName ?? '');
    return { kind: 'mcp', target: clip(tool), group: 'mcp', name: server, args };
  }
  let target = '';
  if (args.Path) target = baseName(args.Path);
  else if (name === 'run_command') target = args.toolSummary ?? '';
  else if (name === 'search_web') target = args.query ?? '';
  else if (name === 'invoke_subagent') target = args.Role || args.TypeName || '';
  else if (name === 'run_workflow') target = args.Description ?? '';
  else if (name === 'update_focus') target = args.focus ?? '';
  else if (name === 'ask_question') target = args.questions?.[0]?.question ?? '';
  else if (name === 'send_message') target = args.Recipient ?? '';
  return {
    kind: KIND_BY_TOOL.get(name) ?? 'working',
    target: clip(target),
    group: 'tool',
    name,
    args,
  };
}

function cleanUserPrompt(content) {
  const raw = String(content ?? '');
  const match = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(raw);
  const text = (match ? match[1] : raw).trim();
  if (!text || text.startsWith('<')) return '';
  return redact(text).replace(/\s+/g, ' ');
}

function isInternalPath(file) {
  const normalized = String(file ?? '').replace(/\\/g, '/').toLowerCase();
  return !normalized || normalized.includes('/.gemini/');
}

const pathFor = (file) => (/^[a-z]:|\\/i.test(file) ? win32 : posix);

/** Finds the project folder from files touched during the conversation. */
export function inferProject(files, exists = existsSync) {
  const countsByDir = new Map();
  const userHome = homedir().toLowerCase();
  for (const file of files) {
    if (isInternalPath(file)) continue;
    const p = pathFor(file);
    let dir = p.dirname(file);
    let chosen = null;
    for (let depth = 0; depth < 8 && dir && p.dirname(dir) !== dir; depth += 1, dir = p.dirname(dir)) {
      if (dir.toLowerCase() === userHome) break;
      const collects = p.dirname(p.dirname(dir)) === p.dirname(dir);
      if (collects) break;
      if (PROJECT_MARKERS.some((marker) => exists(p.join(dir, marker)))) {
        chosen = dir;
        break;
      }
    }
    if (!chosen) {
      // Fallback: if the path lives under a two-level collector (e.g. D:\workspace\workflow-deck\...), pick the project dir.
      const parts = file.split(/[\\/]/).filter(Boolean);
      if (parts.length >= 4 && /^[a-z]:$/i.test(parts[0]) && !GENERIC.test(parts[2])) {
        const candidate = `${parts[0]}\\${parts[1]}\\${parts[2]}`;
        if (candidate.toLowerCase() !== userHome) chosen = candidate;
      }
      if (!chosen && p.dirname(file).toLowerCase() !== userHome) chosen = p.dirname(file);
    }
    if (!chosen) continue;
    const key = chosen.toLowerCase();
    const prev = countsByDir.get(key) ?? { dir: chosen, count: 0 };
    countsByDir.set(key, { dir: prev.dir, count: prev.count + 1 });
  }
  const [top] = [...countsByDir.values()].sort((a, b) => b.count - a.count);
  if (!top) return { name: 'Antigravity', dir: '', fromFiles: false };
  const p = pathFor(top.dir);
  return { name: p.basename(top.dir), dir: top.dir, fromFiles: true };
}

export function createAntigravityTranscript() {
  return {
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
    stepsSeen: new Set(),
    files: [],
    history: [],
    action: null,
    turnEnded: false,
    pendingToolQueue: [],
    subagents: new Map(),
  };
}

export function applyAntigravityRecord(state, record) {
  if (!record || typeof record !== 'object') return state;
  const at = record.created_at ?? null;
  if (at) {
    state.startedAt ??= at;
    state.lastAt = at;
  }

  if (record.type === 'USER_INPUT') {
    const text = cleanUserPrompt(record.content);
    if (text) {
      state.task = text.slice(0, TASK_LIMIT);
      if (!state.firstTask) state.firstTask = state.task;
    }
    state.turnEnded = false;
    state.pending.clear();
    state.pendingToolQueue = [];
    return state;
  }

  if (record.type === 'PLANNER_RESPONSE') {
    if (record.model) state.model = record.model;
    if (!state.stepsSeen.has(record.step_index)) {
      state.stepsSeen.add(record.step_index);
      state.tokens.input += Number(record.input_tokens ?? 0);
      state.tokens.output += Number(record.output_tokens ?? 0);
    }
    const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
    state.turnEnded = false;
    state.pending.clear();
    state.pendingToolQueue = [];
    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i];
      const info = describeAntigravityTool(call.name, call.args);
      const id = `${record.step_index}:${i}`;
      const action = { kind: info.kind, target: info.target, group: info.group, name: info.name, at };
      state.pending.set(id, action);
      state.pendingToolQueue.push({ id, name: call.name, args: info.args });
      state.action = action;
      const file = info.args?.Path ?? info.args?.Cwd;
      if (typeof file === 'string' && state.files.length < 400) state.files.push(file);
      if (info.group === 'mcp') bump(state.mcps, info.name);
      else bump(state.tools, call.name);
      if (call.name === 'read_file' && typeof info.args?.Path === 'string' && /SKILL\.md$/i.test(info.args.Path)) {
        const skillName = basename(dirname(info.args.Path));
        if (skillName) bump(state.skills, skillName);
      }
      state.history.push(action);
      if (state.history.length > HISTORY_LIMIT) state.history.shift();
    }
    if (!calls.length && record.status === 'DONE' && typeof record.content === 'string' && record.content.trim()) {
      state.turnEnded = true;
    }
    return state;
  }

  if (record.type === 'GENERIC') {
    if (record.status === 'RUNNING') return state;
    const next = state.pendingToolQueue.shift();
    if (next) {
      state.pending.delete(next.id);
      if (next.name === 'invoke_subagent' && typeof record.content === 'string') {
        const match = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(record.content);
        if (match) {
          state.subagents.set(match[1], {
            type: next.args?.TypeName || 'subagent',
            role: next.args?.Role || next.args?.TypeName || 'subagent',
          });
        }
      }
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
        entry = { offset: Math.max(0, info.size - MAX_FIRST_READ), transcript: createAntigravityTranscript() };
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
            applyAntigravityRecord(entry.transcript, JSON.parse(line));
          } catch { /* a damaged line must not stop the dashboard */ }
        }
      } finally {
        await handle.close();
      }
      return entry;
    },
  };
}

const STEP_STATUS = { done: 'completed', in_progress: 'in_progress', pending: 'pending', failed: 'failed', skipped: 'completed' };

export function readAntigravityLogRecords(records) {
  const lines = [];
  let tasks = [];
  const pending = [];

  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const at = record.created_at ?? null;
    if (record.type === 'USER_INPUT') {
      const text = cleanUserPrompt(record.content);
      if (text) lines.push({ kind: 'prompt', text: clipMultiline(text), at });
      pending.length = 0;
    } else if (record.type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
      if (typeof record.content === 'string' && record.content.trim()) {
        lines.push({ kind: 'text', text: clipMultiline(record.content), at });
      }
      for (const call of calls) {
        const info = describeAntigravityTool(call.name, call.args);
        const step = { kind: 'step', tool: info.group === 'mcp' ? info.name : call.name, action: info.kind, text: info.target, at, ok: null };
        lines.push(step);
        pending.push(step);
        if (call.name === 'update_steps' && Array.isArray(info.args?.steps)) {
          tasks = info.args.steps.map((item, index) => ({
            id: String(index + 1),
            subject: clipMultiline(item.title ?? ''),
            status: STEP_STATUS[item.status] ?? 'pending',
          }));
        }
      }
    } else if (record.type === 'GENERIC') {
      const step = pending.shift();
      if (step) {
        const failed = (typeof record.exit_code === 'number' && record.exit_code !== 0) || record.status === 'ERROR';
        step.ok = !failed;
      }
    }
  }

  return { lines: lines.slice(-MAX_LOG_LINES), tasks };
}

export async function readAntigravityLog(file, known = '') {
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
    return { version, ...readAntigravityLogRecords(records) };
  } finally {
    await handle.close();
  }
}

export function createAntigravitySource({ root = join(homedir(), '.gemini', 'antigravity'), windowMs = DEFAULT_WINDOW_MS, now = Date.now, exists = existsSync } = {}) {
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

  async function readTitle(brainDir) {
    const file = join(brainDir, 'scratch', '.habblaud_title.txt');
    const text = await readFile(file, 'utf8').catch(() => '');
    return text.trim();
  }

  async function snapshot() {
    const since = now() - windowMs;
    const brainRoot = join(root, 'brain');
    const dirs = (await list(brainRoot)).filter((entry) => entry.isDirectory() && UUID.test(entry.name));
    const sessions = [];
    const files = new Map();

    for (const entry of dirs) {
      const dir = join(brainRoot, entry.name);
      const file = join(dir, '.system_generated', 'logs', 'transcript.jsonl');
      if (await modified(file) < since) continue;
      const read = await reader.read(file);
      const savedTitle = await readTitle(dir);
      sessions.push({ id: entry.name, file, entry: read, savedTitle });
    }

    // Link subagents to their parent session when the parent recorded their conversationId.
    const parentByChild = new Map();
    for (const session of sessions) {
      for (const [childId, meta] of session.entry.transcript.subagents) {
        parentByChild.set(childId, { parentId: `g:${session.id}`, ...meta });
      }
    }

    // Subagents without local files take their parent's project.
    const projectById = new Map(sessions.map((s) => [`g:${s.id}`, inferProject(s.entry.transcript.files, exists)]));
    const agents = [];
    for (const session of sessions) {
      const { transcript } = session.entry;
      const child = parentByChild.get(session.id);
      const own = projectById.get(`g:${session.id}`);
      const inherited = child ? projectById.get(child.parentId) : null;
      const project = (!own.fromFiles && inherited?.fromFiles) ? inherited : own;
      if (project.dir) folders.add(project.dir);
      const activity = activityOf(transcript, now(), { subagent: Boolean(child) });
      const id = `g:${session.id}`;
      files.set(id, session.file);
      const title = clip(session.savedTitle || child?.role || transcript.firstTask || transcript.task || 'Antigravity', 60);
      agents.push({
        id,
        parentId: child?.parentId ?? null,
        kind: child ? 'subagent' : 'session',
        type: child?.type ?? 'Antigravity',
        title,
        provider: 'gemini',
        project: project.name,
        cwd: project.dir,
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
    id: 'antigravity',
    demo: false,
    snapshot,
    log: async (id, known) => (transcripts.has(id) ? readAntigravityLog(transcripts.get(id), known) : null),
    folders: () => [...folders],
  };
}
