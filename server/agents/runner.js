// Starts Claude Code agents from the dashboard. Every run is read-only by construction:
// the CLI itself is told to offer no tool that writes, runs commands or reaches the network.
import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_TOOLS, createProviders, findClaude, MAX_EDIT_OUTPUT, TEAM_BUDGET_USD } from './providers.js';
import { describeProject } from './projects.js';
import { antigravityAgentDirs, loadDefinitions } from './definitions.js';
import { redact } from './activity.js';
import { summarizeFileEditBlocks } from '../chat/file-blocks.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';
import { scopeInstructions } from '../projects/service.js';

const MAX_PROMPT = 8000;
const MAX_PROMPT_INTERNAL = 30_000;
const MAX_SKILLS = 4;
const MAX_RESULT = 20_000;
const MAX_RAW_RESULT_BYTES = 2 * 1024 * 1024 + 256 * 1024;
const HISTORY_LIMIT = 20;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ASSISTANT = {
  name: 'assistant',
  description: 'General read-only assistant',
  model: 'inherit',
  body: 'You help by reading files in the working folder. You cannot change anything; say so if asked to.',
};
const EDIT_ASSISTANT_BODY = 'You help by reading and editing files inside the working folder.';
const BLOCKS_ASSISTANT_BODY = 'You help by working on the files in the working folder. You have no write or command tools of your own: use the reply blocks described in the request.';
const DEFAULT_BACKUP_HOOK = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'chat', 'backup-hook.js');
const BACKUP_HOOK_TIMEOUT_SEC = 60;

function shQuote(value) {
  return `'${String(value).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

/** Builds a fail-closed POSIX shell command for the PreToolUse backup hook (any non-0 exit becomes exit 2). */
export function buildBackupHookCommand(hookScript = DEFAULT_BACKUP_HOOK, nodeExec = process.execPath) {
  return `${shQuote(nodeExec)} ${shQuote(hookScript)} || exit 2`;
}

function buildTeamChiefDirective(team) {
  const roster = team.members
    .map((member) => `- ${member.name}: ${member.description || member.name}`)
    .join('\n');
  return [
    `You are the chief of team "${team.label || team.id}".`,
    'Delegate the relevant parts of the request to your team members using the Agent tool, then combine their findings into one clear, unified final answer.',
    'Available team members:',
    roster,
  ].join('\n');
}

export function createRunner({
  home = join(homedir(), '.claude'), geminiConfig = null, spawn = nodeSpawn, providers, cli,
  maxRunning = 2, timeoutMs = 10 * 60_000, budgetUsd = 1, teamBudgetUsd = TEAM_BUDGET_USD,
  knownFolders = () => [], onChange = () => {}, catalog = null, teamService = null,
} = {}) {
  // `cli` lets a caller point at one Claude executable (or none) without touching the others.
  const available = providers ?? createProviders({
    claude: cli === undefined ? findClaude() : cli,
    budgetUsd,
    teamBudgetUsd,
    ...(cli === undefined ? {} : { codex: null, gemini: null, open: null }),
  });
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
      throw new ValidationError('Folder must be an existing project folder', 'folder_invalid');
    }
    return path;
  }

  function finish(entry, status, fields = {}) {
    if (entry.run.status !== 'running') return;
    clearTimeout(entry.timer);
    entry.run = { ...entry.run, status, endedAt: new Date().toISOString(), ...fields };
    unlink(entry.agentsFile).catch(() => {});
    if (entry.settingsFile) unlink(entry.settingsFile).catch(() => {});
    changed();
  }

  function collect(entry, child, provider) {
    const readerOptions = entry.captureRaw ? { maxOutput: MAX_EDIT_OUTPUT } : undefined;
    const reader = provider.reader(
      (activity) => {
        if (entry.run.status !== 'running' || entry.run.activity === activity) return;
        entry.run = { ...entry.run, activity };
        changed();
      },
      (event) => {
        if (entry.run.status !== 'running') return;
        if (Array.isArray(event?.membersCalled)) {
          entry.run = { ...entry.run, membersCalled: event.membersCalled };
          changed();
        }
      },
      readerOptions,
    );
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => reader.push(chunk));
    child.stderr.on('data', (chunk) => { if (err.length < 2000) err += chunk; });
    child.on('error', (error) => finish(entry, 'failed', { error: error.message, errorCode: 'run_start_failed', errorVars: null }));
    child.on('close', (code) => {
      const answer = reader.finish(code);
      const firstErrLine = err.trim().split('\n')[0];
      const fallbackExit = !answer.ok && !answer.error && !firstErrLine;
      const rawText = String(answer.result ?? '');
      const rawOverflow = Boolean(answer.overflow)
        || (entry.captureRaw && Buffer.byteLength(rawText, 'utf8') > MAX_RAW_RESULT_BYTES);
      if (entry.captureRaw) {
        entry.rawResult = rawOverflow
          ? { text: '', overflow: true }
          : { text: answer.ok ? rawText : '', overflow: false };
      }
      const displaySource = entry.editToken
        ? summarizeFileEditBlocks(rawText, entry.editToken, { written: false })
        : rawText;
      finish(entry, answer.ok ? 'done' : 'failed', {
        result: redact(displaySource).slice(0, MAX_RESULT),
        costUsd: answer.costUsd,
        tokens: answer.tokens,
        sessionId: answer.sessionId || entry.run.sessionId,
        conversationId: answer.conversationId || '',
        membersCalled: Array.isArray(answer.membersCalled) ? answer.membersCalled : (entry.run.membersCalled ?? []),
        error: answer.ok ? '' : redact(answer.error || firstErrLine || `Exit code ${code}`),
        errorCode: answer.ok ? null : (answer.errorCode ?? (fallbackExit ? 'run_exit_code' : null)),
        errorVars: answer.ok ? null : (answer.errorVars ? { ...answer.errorVars } : (fallbackExit ? { code } : null)),
      });
    });
  }

  async function start({ agent, folder, prompt, provider: providerId = 'claude', model = '', tools = CLAUDE_TOOLS, skills = [], resume = null } = {}, { internal = null } = {}) {
    const provider = available.find((item) => item.id === providerId);
    if (!usable(provider)) throw new NotFoundError('That command line was not found or is not enabled', 'provider_unavailable');
    if (model && !provider.models().includes(model)) throw new ValidationError(`Unknown model: ${model}`, 'model_unknown');
    const request = String(prompt ?? '').trim();
    // `internal` is only passed by code in this process (the workflows), never from a request.
    const limit = internal ? MAX_PROMPT_INTERNAL : MAX_PROMPT;
    if (!request || request.length > limit) throw new ValidationError(`Describe the task in up to ${limit} characters`, 'prompt_invalid', { max: limit });
    // A run may be given fewer tools than the read-only set, never others.
    if (!Array.isArray(tools) || !tools.length || !tools.every((tool) => CLAUDE_TOOLS.includes(tool))) {
      throw new ValidationError(`Choose at least one of: ${CLAUDE_TOOLS.join(', ')}`, 'tools_invalid');
    }
    if (!Array.isArray(skills) || skills.length > MAX_SKILLS) throw new ValidationError(`Choose up to ${MAX_SKILLS} skills`, 'skills_too_many', { max: MAX_SKILLS });
    if (resume && (provider.id !== 'claude' || !SESSION_ID.test(resume.id))) throw new ValidationError('This session cannot be continued', 'session_cannot_resume');
    const cwd = await checkFolder(folder);
    const guides = skills.length ? await catalog.instructions(skills, cwd) : [];
    if (guides.includes(null)) throw new NotFoundError('Skill not found', 'skill_not_found');
    const team = internal?.team ?? null;
    if (team && provider.id !== 'claude') {
      throw new ValidationError('Teams can only run with Claude', 'team_claude_only');
    }
    const definition = team
      ? team.chief
      : (internal?.agentDefinition ?? (await definitions(cwd)).get(agent));
    if (!definition) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
    if ([...runs.values()].filter((entry) => entry.run.status === 'running').length >= maxRunning) {
      throw new ConflictError(`Already running ${maxRunning} agents; wait for one to finish`, 'run_limit_reached', { max: maxRunning });
    }

    const sessionId = resume && !resume.fork ? resume.id : randomUUID();
    const previous = runs.get(sessionId);
    if (previous?.run.status === 'running') throw new ConflictError('This agent is still working; wait for it to finish', 'agent_busy');
    const edit = Boolean(internal?.edit && provider.id === 'claude');
    const agentsFile = join(tmpdir(), `wd-agent-${sessionId}.json`);
    const settingsFile = edit ? join(tmpdir(), `wd-settings-${sessionId}.json`) : null;
    const rawBody = definition.name === ASSISTANT.name && (edit || internal?.blocks)
      ? (edit ? EDIT_ASSISTANT_BODY : BLOCKS_ASSISTANT_BODY)
      : (definition.body ?? (await readFile(definition.file, 'utf8')).replace(/^---[\s\S]*?\r?\n---\r?\n?/, '')).trim() || ASSISTANT.body;
    const skillGuides = guides.map((guide) => `Skill "${guide.name}", follow it where it applies:\n${guide.body}`);
    const instructions = [
      rawBody,
      ...(team ? [buildTeamChiefDirective(team)] : []),
      ...(internal?.scope ? [scopeInstructions(internal.scope)] : []),
      ...skillGuides,
    ].join('\n\n');
    const teamSpec = team
      ? {
          id: team.id,
          label: team.label,
          members: team.members.map((member) => ({
            name: member.name,
            description: member.description || member.name,
            model: member.model || 'inherit',
            prompt: (member.body || member.description || ASSISTANT.body).trim(),
          })),
        }
      : null;
    const command = provider.command({
      prompt: request,
      model,
      definition,
      body: instructions,
      folder: cwd,
      sessionId,
      agentsFile,
      settingsFile,
      tools,
      resume,
      edit,
      team: teamSpec,
      conversationId: internal?.conversationId || '',
      addDirs: internal?.scope?.extra ?? [],
    });
    if (command.agents) await writeFile(agentsFile, JSON.stringify(command.agents), 'utf8');
    if (edit && settingsFile) {
      const hookScript = internal.edit.hookScript || DEFAULT_BACKUP_HOOK;
      const hookSettings = {
        hooks: {
          PreToolUse: [
            {
              matcher: 'Edit|Write',
              hooks: [
                {
                  type: 'command',
                  command: buildBackupHookCommand(hookScript),
                  timeout: BACKUP_HOOK_TIMEOUT_SEC,
                },
              ],
            },
          ],
        },
      };
      await writeFile(settingsFile, JSON.stringify(hookSettings), 'utf8');
    }

    const spawnOptions = edit
      ? { cwd, windowsHide: true, env: { ...process.env, WD_EDIT_ROOT: cwd, WD_UNDO_DIR: internal.edit.undoDir } }
      : { cwd, windowsHide: true };
    const child = spawn(provider.cli, command.args, spawnOptions);
    const entry = {
      agentsFile,
      settingsFile,
      child,
      captureRaw: Boolean(internal?.rawResult),
      editToken: String(internal?.editToken ?? ''),
      rawResult: null,
      // The card keeps the first request as its name through later follow-ups.
      title: previous?.title ?? (internal?.label ? redact(internal.label) : redact(request)),
      run: {
        id: sessionId, sessionId, conversationId: '', chat: Boolean(internal?.chat), provider: provider.id, model, agent: definition.name,
        team: team?.id ?? '', teamLabel: team?.label ?? '', membersCalled: [],
        folder: cwd, prompt: internal?.label ? redact(internal.label) : redact(request),
        status: 'running', activity: 'thinking', startedAt: new Date().toISOString(), endedAt: null, result: '', error: '', errorCode: null, errorVars: null, costUsd: null, tokens: 0,
      },
    };
    runs.delete(sessionId);
    runs.set(sessionId, entry);
    while (runs.size > HISTORY_LIMIT) runs.delete(runs.keys().next().value);
    collect(entry, child, provider);
    entry.timer = setTimeout(() => {
      finish(entry, 'failed', { error: 'Time limit reached', errorCode: 'run_timeout', errorVars: null });
      child.kill();
    }, timeoutMs);
    entry.timer.unref?.();
    child.stdin.end(command.stdin);
    changed();
    return { ...entry.run };
  }

  /** Board cards for runs whose progress cannot be read from a Claude transcript. */
  const cards = () => [...runs.values()].filter((entry) => entry.run.provider !== 'claude' && !entry.run.chat).map(({ run }) => ({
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
    if (!entry) throw new NotFoundError('Run not found', 'run_not_found');
    if (entry.run.status !== 'running') return;
    finish(entry, 'stopped');
    entry.child.kill();
  }

  return {
    available: available.some(usable),
    cards,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: () => [...runs.values()].map((entry) => ({ ...entry.run })).reverse(),
    describe: (sessionId) => {
      const entry = runs.get(sessionId);
      if (!entry) return null;
      if (entry.run.chat) return { agent: entry.run.agent, prompt: '', chat: true };
      return { agent: entry.run.agent, prompt: entry.title };
    },
    async options(folder) {
      const cwd = folder ? await checkFolder(folder).catch(() => null) : null;
      const [found, teams] = await Promise.all([
        definitions(cwd ?? home),
        teamService?.runnableTeams ? teamService.runnableTeams(cwd ?? '').catch(() => []) : Promise.resolve([]),
      ]);
      return {
        providers: available.map((provider) => ({
          id: provider.id, label: provider.label, available: usable(provider), reason: provider.reason,
          confined: provider.confined, models: usable(provider) ? provider.models() : [],
        })),
        folders: knownFolders(),
        teams,
        teamBudgetUsd,
        agents: [...found.values()]
          .map(({ name, description, model }) => ({ name, model, description: String(description).slice(0, 140) }))
          .sort((a, b) => (a.name === ASSISTANT.name ? -1 : b.name === ASSISTANT.name ? 1 : a.name.localeCompare(b.name))),
      };
    },
    start,
    stop,
    /** One-time internal read of unredacted output for server-side file-block writing; immediately cleared from memory. */
    consumeRawResult(id) {
      const entry = runs.get(id);
      if (!entry || !entry.rawResult) return null;
      const raw = entry.rawResult;
      entry.rawResult = null;
      return raw;
    },
    close() {
      for (const [id] of runs) stop(id);
    },
  };
}

/** Pretend runs for demo mode: nothing is started. */
export function createDemoRunner({ durationMs = 5000, now = Date.now, teamService = null } = {}) {
  const runs = new Map();
  const listeners = new Set();
  const changed = () => { for (const listener of listeners) listener(); };
  const agents = ['assistant', 'critic', 'researcher', 'scriptwriter'].map((name) => ({ name, model: 'inherit', description: 'Demo agent' }));

  function end(id, status) {
    const run = runs.get(id);
    if (run?.status !== 'running') return;
    runs.set(id, {
      ...run, status, endedAt: new Date(now()).toISOString(), costUsd: status === 'done' ? (run.team ? 0.05 : 0.01) : null,
      result: status === 'done' ? 'Demo answer: nothing was actually run.' : '',
    });
    changed();
  }

  return {
    available: true,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: () => [...runs.values()].reverse(),
    describe: () => null,
    cards: () => [],
    options: async () => ({
      folders: ['demo'],
      agents,
      teams: teamService?.runnableTeams ? await teamService.runnableTeams('') : [],
      teamBudgetUsd: TEAM_BUDGET_USD,
      providers: [
        { id: 'claude', label: 'Claude', available: true, reason: '', confined: true, models: ['opus', 'sonnet', 'haiku'] },
        { id: 'codex', label: 'ChatGPT (Codex)', available: true, reason: '', confined: false, models: [] },
        { id: 'gemini', label: 'Gemini (Antigravity)', available: true, reason: '', confined: false, models: ['gemini-4-carbon-low'] },
      ],
    }),
    async start({ agent, folder, prompt, provider = 'claude', model = '' } = {}, { internal = null } = {}) {
      if (!String(prompt ?? '').trim()) throw new ValidationError('Describe the task', 'prompt_required');
      const team = internal?.team ?? null;
      if (team && provider !== 'claude') throw new ValidationError('Teams can only run with Claude', 'team_claude_only');
      const id = randomUUID();
      runs.set(id, {
        id, sessionId: id, chat: Boolean(internal?.chat), provider, model,
        agent: team?.chief?.name ?? agent, team: team?.id ?? '', teamLabel: team?.label ?? '',
        membersCalled: team ? team.members.slice(0, 2).map((m) => m.name) : [],
        folder, prompt, status: 'running', startedAt: new Date(now()).toISOString(), endedAt: null, result: '', error: '', errorCode: null, errorVars: null, costUsd: null,
      });
      setTimeout(() => end(id, 'done'), durationMs).unref();
      changed();
      return runs.get(id);
    },
    stop(id) {
      if (!runs.has(id)) throw new NotFoundError('Run not found', 'run_not_found');
      end(id, 'stopped');
    },
    close() {},
  };
}
