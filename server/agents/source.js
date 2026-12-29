// Reads what Claude Code agents are doing from the files it writes under ~/.claude.
import { open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { activityOf, applyRecord, createTranscript } from './transcript.js';
import { describeProject, mergeNested, projectFor } from './projects.js';
import { assertNoNewTools, findDefinition, loadDefinitions, withModel, withSetup } from './definitions.js';
import { assertSafeAgentPath, backupAgentFile } from './team-store.js';
import { redact } from './activity.js';
import { readLog } from './log.js';
import { NotFoundError } from '../errors.js';

const DEFAULT_WINDOW_MS = 4 * 60 * 60_000;
const ABOUT_TTL_MS = 5 * 60_000;
const MAX_FIRST_READ = 24 * 1024 * 1024;
const DEFINITIONS_TTL_MS = 30_000;

const list = (dir) => readdir(dir, { withFileTypes: true }).catch(() => []);
const modified = (file) => stat(file).then((info) => info.mtimeMs, () => 0);
const readJson = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);
const counts = (counter) => Object.entries(counter)
  .map(([name, count]) => ({ name, count }))
  .sort((a, b) => b.count - a.count);

/** Keeps one transcript per file and parses only the bytes appended since the last read. */
function createReader() {
  const files = new Map();

  return {
    async read(file) {
      const info = await stat(file);
      let entry = files.get(file);
      if (!entry || info.size < entry.offset) {
        entry = { offset: Math.max(0, info.size - MAX_FIRST_READ), transcript: createTranscript(), cwd: null };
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
          // Skip the large request dumps without paying to parse them.
          if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) continue;
          try {
            const record = JSON.parse(line);
            entry.cwd = record.cwd ?? entry.cwd;
            applyRecord(entry.transcript, record);
          } catch { /* a damaged line must not stop the dashboard */ }
        }
      } finally {
        await handle.close();
      }
      return entry;
    },
  };
}

/**
 * The folder a session was started in, which is the only one it can be resumed from. The agent may
 * have changed folder since; Claude Code names the transcript directory after the starting one.
 */
export function startFolder(cwd, projectDir) {
  const slug = (path) => path.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  for (let dir = cwd; dir; dir = dirname(dir)) {
    if (slug(dir) === projectDir.toLowerCase()) return dir;
    if (dirname(dir) === dir) break;
  }
  return cwd;
}

async function liveSessions(home) {
  const dir = join(home, 'sessions');
  const names = (await list(dir)).map((entry) => entry.name).filter((name) => name.endsWith('.json'));
  const sessions = await Promise.all(names.map((name) => readJson(join(dir, name))));
  return new Map(sessions.filter(Boolean).map((session) => [session.sessionId, session]));
}

async function findSessions(home, since) {
  const root = join(home, 'projects');
  const found = [];
  for (const project of (await list(root)).filter((entry) => entry.isDirectory())) {
    const dir = join(root, project.name);
    for (const entry of (await list(dir)).filter((file) => file.name.endsWith('.jsonl'))) {
      const id = entry.name.slice(0, -'.jsonl'.length);
      const file = join(dir, entry.name);
      const subDir = join(dir, id, 'subagents');
      const subs = [];
      for (const sub of (await list(subDir)).filter((f) => f.name.endsWith('.jsonl'))) {
        const path = join(subDir, sub.name);
        if (await modified(path) >= since) subs.push(path);
      }
      if (subs.length || await modified(file) >= since) found.push({ id, file, subs });
    }
  }
  return found;
}

export function createClaudeSource({
  home = join(homedir(), '.claude'),
  windowMs = DEFAULT_WINDOW_MS,
  now = Date.now,
  describe = () => null,
  backupDir = join(homedir(), '.workflow-deck', 'agent-backups'),
  geminiConfig = '',
} = {}) {
  const reader = createReader();
  let definitions = new Map();
  const cache = new Map();
  const folders = new Set();
  const abouts = new Map();
  let transcripts = new Map();

  function aboutOf(dir) {
    let cached = abouts.get(dir);
    if (!cached || now() - cached.at > ABOUT_TTL_MS) {
      cached = { at: now(), text: describeProject(dir) };
      abouts.set(dir, cached);
    }
    return cached.text;
  }

  /** Project definitions override user ones, which is how Claude Code resolves them. */
  async function definitionsFor(cwd) {
    const dirs = [join(home, 'agents')];
    for (let dir = cwd; dir && dirname(dir) !== dir; dir = dirname(dir)) dirs.splice(1, 0, join(dir, '.claude', 'agents'));
    const found = new Map();
    for (const dir of dirs) {
      let cached = cache.get(dir);
      if (!cached || now() - cached.at > DEFINITIONS_TTL_MS) {
        cached = { at: now(), items: await loadDefinitions(dir) };
        cache.set(dir, cached);
      }
      for (const item of cached.items) found.set(item.name, item);
    }
    return found;
  }

  function toAgent({ id, parentId, kind, type, title, entry, status, finished, definition, closed = false, inherited = null, cwd = entry.cwd }) {
    const { transcript } = entry;
    const activity = activityOf(transcript, now(), { status, finished, subagent: kind === 'subagent' || closed });
    const own = projectFor(entry.cwd, transcript.files);
    const project = !own.fromFiles && inherited ? inherited : own;
    return {
      id,
      parentId,
      kind,
      type,
      title,
      provider: 'claude',
      project: project.name,
      // Where the session was started, which is where it can be resumed from.
      cwd: cwd ?? '',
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
      definition: definition
        ? { name: definition.name, model: definition.model, tools: definition.tools, skills: definition.skills, description: definition.description }
        : null,
    };
  }

  async function snapshot() {
    const since = now() - windowMs;
    const live = await liveSessions(home);
    const agents = [];
    const seen = new Map();
    const files = new Map();

    for (const session of await findSessions(home, since)) {
      const main = await reader.read(session.file);
      const info = live.get(session.id);
      if (main.cwd) folders.add(main.cwd);
      const started = describe(session.id);
      const known = await definitionsFor(main.cwd);
      for (const [name, item] of known) seen.set(name, item);
      const mainId = `s:${session.id}`;
      files.set(mainId, session.file);
      const mainProject = projectFor(main.cwd, main.transcript.files);
      const isChat = Boolean(started?.chat);
      const agentEntry = toAgent({
        id: mainId,
        parentId: null,
        kind: 'session',
        type: started?.agent ?? 'Claude Code',
        title: isChat ? 'Chat' : redact(started?.prompt?.slice(0, 60) ?? info?.name ?? main.transcript.task.slice(0, 60)),
        entry: main,
        cwd: main.cwd ? startFolder(main.cwd, basename(dirname(session.file))) : '',
        status: info?.status ?? null,
        // Without a live process nobody is waiting for an answer.
        closed: !info,
      });
      if (isChat) agentEntry.task = '';
      agents.push(agentEntry);

      const subs = await Promise.all(session.subs.map(async (file) => ({
        id: `a:${basename(file, '.jsonl')}`,
        file,
        entry: await reader.read(file),
        meta: await readJson(file.replace(/\.jsonl$/, '.meta.json')) ?? {},
      })));
      for (const sub of subs) {
        files.set(sub.id, sub.file);
        const parent = subs.find((other) => other !== sub && other.entry.transcript.delegations.has(sub.meta.toolUseId));
        const definition = known.get(sub.meta.agentType);
        agents.push(toAgent({
          id: sub.id,
          parentId: parent?.id ?? mainId,
          kind: 'subagent',
          type: sub.meta.agentType ?? 'agent',
          title: redact(sub.meta.description ?? sub.meta.agentType ?? ''),
          entry: sub.entry,
          finished: Boolean(sub.meta.finished),
          inherited: mainProject,
          definition,
        }));
      }
    }

    definitions = seen;
    transcripts = files;
    return { agents: mergeNested(agents) };
  }

  async function definitionNamed(name, folder) {
    const definition = await findDefinition(home, folder, name);
    if (!definition) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
    return definition;
  }

  return {
    id: 'claude-code',
    demo: false,
    snapshot,
    /** What one agent did, step by step. Only files the last snapshot found can be asked for. */
    log: async (id, known) => (transcripts.has(id) ? readLog(transcripts.get(id), known) : null),
    /** Project folders seen in recent sessions, newest sessions included. */
    folders: () => [...folders],
    async definition(name, folder) {
      const { file: _file, ...found } = await definitionNamed(name, folder);
      return found;
    },
    async setSetup(name, folder, setup) {
      const definition = await definitionNamed(name, folder);
      const { file: realFile } = assertSafeAgentPath(definition.file, { home, geminiConfig });
      const current = await readFile(realFile, 'utf8');
      assertNoNewTools(current, setup?.tools);
      const next = withSetup(current, setup);
      await backupAgentFile(realFile, backupDir);
      await writeFile(realFile, next, 'utf8');
      cache.clear();
    },
    async setModel(name, model) {
      if (!definitions.has(name)) await snapshot();
      const definition = definitions.get(name);
      if (!definition) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
      const { file: realFile } = assertSafeAgentPath(definition.file, { home, geminiConfig });
      const next = withModel(await readFile(realFile, 'utf8'), model);
      await backupAgentFile(realFile, backupDir);
      await writeFile(realFile, next, 'utf8');
      cache.clear();
    },
  };
}
