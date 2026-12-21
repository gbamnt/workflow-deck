// Starts Claude Code agents from the dashboard. Every run is read-only by construction:
// the CLI itself is told to offer no tool that writes, runs commands or reaches the network.
import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { CLAUDE_TOOLS, createProviders, findClaude } from './providers.js';
import { describeProject } from './projects.js';
import { antigravityAgentDirs, loadDefinitions } from './definitions.js';
import { redact } from './activity.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';

const MAX_PROMPT = 8000;
const MAX_PROMPT_INTERNAL = 30_000;
const MAX_SKILLS = 4;
const MAX_RESULT = 20_000;
const HISTORY_LIMIT = 20;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSISTANT = {
  name: 'assistant',
  description: 'General read-only assistant',
  model: 'inherit',
  body: 'You help by reading files in the working folder. You cannot change anything; say so if asked to.',
};

export function createRunner({
  home = join(homedir(), '.claude'), geminiConfig = null, spawn = nodeSpawn, providers, cli,
  maxRunning = 2, timeoutMs = 10 * 60_000, budgetUsd = 1, knownFolders = () => [], onChange = () => {}, catalog = null,
} = {}) {
  // `cli` lets a caller point at one Claude executable (or none) without touching the others.
  const available = providers ?? createProviders({ claude: cli === undefined ? findClaude() : cli, budgetUsd, ...(cli === undefined ? {} : { codex: null, gemini: null }) });
  const usable = (provider) => Boolean(provider?.cli);
  const runs = new Map();
  const listeners = new Set([onChange]);
  const changed = () => { for (const listener of listeners) listener(); };

  async function definitions(folder) {
    const found = new Map([[ASSISTANT.name, ASSISTANT]]);
    // Furthest first, so Antigravity/user agents are overridden by the shared ones above the project
    // and those by the project's own: the closest definition of a name wins.
    const above = [];
    // The walk stops at the home folder: the user's own agents are already read from `home`.
    for (let dir = resolve(folder); dir && dirname(dir) !== dir && dir !== resolve(homedir()); dir = dirname(dir)) above.unshift(join(dir, '.claude', 'agents'));
    const agyDirs = await antigravityAgentDirs(geminiConfig, resolve(folder));
    for (const dir of [...agyDirs, join(home, 'agents'), ...above]) {
      for (const item of await loadDefinitions(dir)) found.set(item.name, item);
    }
    return found;
  }

  async function checkFolder(folder) {
    const path = resolve(String(folder ?? ''));
    const info = folder ? await stat(path).catch(() => null) : null;
    // A whole drive or the home folder would make "only this folder" meaningless.
    if (!info?.isDirectory() || path === parse(path).root || path === resolve(homedir())) {
      throw new ValidationError('Folder must be an existing project folder');
    }
    return path;
  }

  function finish(entry, status, fields = {}) {
    if (entry.run.status !== 'running') return;
    clearTimeout(entry.timer);
    entry.run = { ...entry.run, status, endedAt: new Date().toISOString(), ...fields };
    unlink(entry.agentsFile).catch(() => {});
    changed();
  }

  function collect(entry, child, provider) {
    const reader = provider.reader((activity) => {
      if (entry.run.status !== 'running' || entry.run.activity === activity) return;
      entry.run = { ...entry.run, activity };
      changed();
    });
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => reader.push(chunk));
    child.stderr.on('data', (chunk) => { if (err.length < 2000) err += chunk; });
    child.on('error', (error) => finish(entry, 'failed', { error: error.message }));
    child.on('close', (code) => {
      const answer = reader.finish(code);
      finish(entry, answer.ok ? 'done' : 'failed', {
        result: redact(answer.result).slice(0, MAX_RESULT),
        costUsd: answer.costUsd,
        tokens: answer.tokens,
        error: answer.ok ? '' : redact(answer.error || err.trim().split('\n')[0] || `Exit code ${code}`),
      });
    });
  }

  async function start({ agent, folder, prompt, provider: providerId = 'claude', model = '', tools = CLAUDE_TOOLS, skills = [], resume = null } = {}, { internal = null } = {}) {
    const provider = available.find((item) => item.id === providerId);
    if (!usable(provider)) throw new NotFoundError('That command line was not found or is not enabled');
    if (model && !provider.models().includes(model)) throw new ValidationError(`Unknown model: ${model}`);
    const request = String(prompt ?? '').trim();
    // `internal` is only passed by code in this process (the workflows), never from a request.
    const limit = internal ? MAX_PROMPT_INTERNAL : MAX_PROMPT;
    if (!request || request.length > limit) throw new ValidationError(`Describe the task in up to ${limit} characters`);
    // A run may be given fewer tools than the read-only set, never others.
    if (!Array.isArray(tools) || !tools.length || !tools.every((tool) => CLAUDE_TOOLS.includes(tool))) {
      throw new ValidationError(`Choose at least one of: ${CLAUDE_TOOLS.join(', ')}`);
    }
    if (!Array.isArray(skills) || skills.length > MAX_SKILLS) throw new ValidationError(`Choose up to ${MAX_SKILLS} skills`);
    if (resume && (provider.id !== 'claude' || !SESSION_ID.test(resume.id))) throw new ValidationError('This session cannot be continued');
    const cwd = await checkFolder(folder);
    const guides = skills.length ? await catalog.instructions(skills, cwd) : [];
    if (guides.includes(null)) throw new NotFoundError('Skill not found');
    const definition = (await definitions(cwd)).get(agent);
    if (!definition) throw new NotFoundError('Agent definition not found');
    if ([...runs.values()].filter((entry) => entry.run.status === 'running').length >= maxRunning) {
      throw new ConflictError(`Already running ${maxRunning} agents; wait for one to finish`);
    }

    const sessionId = resume && !resume.fork ? resume.id : randomUUID();
    const previous = runs.get(sessionId);
    if (previous?.run.status === 'running') throw new ConflictError('This agent is still working; wait for it to finish');
    const agentsFile = join(tmpdir(), `wd-agent-${sessionId}.json`);
    const body = (definition.body ?? (await readFile(definition.file, 'utf8')).replace(/^---[\s\S]*?\r?\n---\r?\n?/, '')).trim() || ASSISTANT.body;
    const instructions = [body, ...guides.map((guide) => `Skill "${guide.name}", follow it where it applies:\n${guide.body}`)].join('\n\n');
    const command = provider.command({ prompt: request, model, definition, body: instructions, folder: cwd, sessionId, agentsFile, tools, resume });
    if (command.agents) await writeFile(agentsFile, JSON.stringify(command.agents), 'utf8');

    const child = spawn(provider.cli, command.args, { cwd, windowsHide: true });
    const entry = {
      agentsFile,
      child,
      // The card keeps the first request as its name through later follow-ups.
      title: previous?.title ?? (internal?.label ? redact(internal.label) : redact(request)),
      run: {
        id: sessionId, sessionId, provider: provider.id, model, agent: definition.name, folder: cwd, prompt: internal?.label ? redact(internal.label) : redact(request),
        status: 'running', activity: 'thinking', startedAt: new Date().toISOString(), endedAt: null, result: '', error: '', costUsd: null, tokens: 0,
      },
    };
    runs.delete(sessionId);
    runs.set(sessionId, entry);
    while (runs.size > HISTORY_LIMIT) runs.delete(runs.keys().next().value);
    collect(entry, child, provider);
    entry.timer = setTimeout(() => {
      finish(entry, 'failed', { error: 'Time limit reached' });
      child.kill();
    }, timeoutMs);
    entry.timer.unref?.();
    child.stdin.end(command.stdin);
    changed();
    return { ...entry.run };
  }

  /** Board cards for runs whose progress cannot be read from a Claude transcript. */
  const cards = () => [...runs.values()].filter((entry) => entry.run.provider !== 'claude').map(({ run }) => ({
    id: `r:${run.id}`,
    parentId: null,
    kind: 'session',
    type: run.agent,
    provider: run.provider,
    title: run.prompt.slice(0, 60),
    project: basename(run.folder),
    projectDir: run.folder,
    projectAbout: describeProject(run.folder),
    model: run.model || run.provider,
    effort: null,
    activity: run.status === 'running' ? run.activity : 'done',
    target: '',
    tool: run.provider,
    task: run.prompt,
    startedAt: run.startedAt,
    lastAt: run.endedAt ?? run.startedAt,
    tools: [],
    skills: [],
    cwd: run.folder,
    mcps: [],
    tokens: { input: 0, output: run.tokens },
    history: [],
    definition: null,
  }));

  function stop(id) {
    const entry = runs.get(id);
    if (!entry) throw new NotFoundError('Run not found');
    if (entry.run.status !== 'running') return;
    finish(entry, 'stopped');
    entry.child.kill();
  }

  return {
    available: available.some(usable),
    cards,
    subscribe: (listener) => listeners.add(listener),
    list: () => [...runs.values()].map((entry) => ({ ...entry.run })).reverse(),
    describe: (sessionId) => {
      const entry = runs.get(sessionId);
      return entry ? { agent: entry.run.agent, prompt: entry.title } : null;
    },
    async options(folder) {
      const cwd = folder ? await checkFolder(folder).catch(() => null) : null;
      const found = await definitions(cwd ?? home);
      return {
        providers: available.map((provider) => ({
          id: provider.id, label: provider.label, available: usable(provider), reason: provider.reason,
          confined: provider.confined, models: usable(provider) ? provider.models() : [],
        })),
        folders: knownFolders(),
        agents: [...found.values()]
          .map(({ name, description, model }) => ({ name, model, description: String(description).slice(0, 140) }))
          .sort((a, b) => (a.name === ASSISTANT.name ? -1 : b.name === ASSISTANT.name ? 1 : a.name.localeCompare(b.name))),
      };
    },
    start,
    stop,
    close() {
      for (const [id] of runs) stop(id);
    },
  };
}

/** Pretend runs for demo mode: nothing is started. */
export function createDemoRunner({ durationMs = 5000, now = Date.now } = {}) {
  const runs = new Map();
  const listeners = new Set();
  const changed = () => { for (const listener of listeners) listener(); };
  const agents = ['assistant', 'critic', 'researcher', 'scriptwriter'].map((name) => ({ name, model: 'inherit', description: 'Demo agent' }));

  function end(id, status) {
    const run = runs.get(id);
    if (run?.status !== 'running') return;
    runs.set(id, {
      ...run, status, endedAt: new Date(now()).toISOString(), costUsd: status === 'done' ? 0.01 : null,
      result: status === 'done' ? 'Demo answer: nothing was actually run.' : '',
    });
    changed();
  }

  return {
    available: true,
    subscribe: (listener) => listeners.add(listener),
    list: () => [...runs.values()].reverse(),
    describe: () => null,
    cards: () => [],
    options: async () => ({
      folders: ['demo'],
      agents,
      providers: [
        { id: 'claude', label: 'Claude', available: true, reason: '', confined: true, models: ['opus', 'sonnet', 'haiku'] },
        { id: 'codex', label: 'ChatGPT (Codex)', available: true, reason: '', confined: false, models: [] },
        { id: 'gemini', label: 'Gemini (Antigravity)', available: true, reason: '', confined: false, models: ['gemini-4-carbon-low'] },
      ],
    }),
    async start({ agent, folder, prompt, provider = 'claude', model = '' } = {}) {
      if (!String(prompt ?? '').trim()) throw new ValidationError('Describe the task');
      const id = randomUUID();
      runs.set(id, { id, sessionId: id, provider, model, agent, folder, prompt, status: 'running', startedAt: new Date(now()).toISOString(), endedAt: null, result: '', error: '', costUsd: null });
      setTimeout(() => end(id, 'done'), durationMs).unref();
      changed();
      return runs.get(id);
    },
    stop(id) {
      if (!runs.has(id)) throw new NotFoundError('Run not found');
      end(id, 'stopped');
    },
    close() {},
  };
}
