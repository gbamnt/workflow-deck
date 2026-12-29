// One entry per subscription: how to find its command line, call it read-only and read its answer.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ValidationError } from '../schedule.js';
import { OPEN_SCRIPT } from './open.js';

export const CLAUDE_TOOLS = ['Read', 'Grep', 'Glob'];
export const CLAUDE_EDIT_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write'];
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
export const TEAM_BUDGET_USD = 5;
export const MAX_GEMINI_PROMPT = 24_000;
const CONVERSATION_ID = /^[a-zA-Z0-9._-]{1,128}$/;
const MAX_OUTPUT = 80_000;
export const MAX_EDIT_OUTPUT = 4 * 1024 * 1024;
// Without this it can take "read-only" to mean that it may not read either.
const CODEX_HINT = 'How to work here: your shell tool is available and reading through it is allowed. Always run a command to list or print the files you need before answering. Only writing and the network are blocked, so never say you cannot read without having tried a command.';

/*
 * Antigravity (Gemini) has no read-only mode, so reading is all that is left once these are denied. Checked on real
 * runs: with these rules the main agent and its subagents could not write a file, change one or run a command.
 * Reading anywhere on the disk and the Google web search stay possible, as with ChatGPT.
 */
const GEMINI_DENY = ['write_file', 'edit_file', 'command', 'mcp'].map((action) => `${action}(*)`);
// Headless Antigravity refuses any tool without a rule and answers with nothing, so reading is allowed explicitly.
const GEMINI_ALLOW = ['read_file(*)'];
const GEMINI_SETTINGS = { permissions: { allow: GEMINI_ALLOW, deny: GEMINI_DENY } };
const GEMINI_HINT = 'How to work here: you can read and search files and the web. You cannot change files or run commands, so do not try; answer from what you read.';
const NOT_GOOGLE = /claude|gpt/i;
const MODELS_CACHE_MS = 5 * 60_000;

const onPath = (env, exe) => String(env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, exe));
const firstExisting = (paths) => paths.find((path) => path && existsSync(path)) ?? null;

/** Finds the real executable. Shell wrappers are never used, so arguments are never re-parsed. */
export function findClaude(env = process.env) {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  return firstExisting([
    env.WD_CLAUDE,
    join(homedir(), '.local', 'bin', exe),
    env.APPDATA && join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe),
    ...onPath(env, exe),
  ]);
}

export function findCodex(env = process.env) {
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const found = firstExisting([env.WD_CODEX, ...onPath(env, exe)]);
  if (found || process.platform !== 'win32') return found;
  // The ChatGPT desktop app ships the command line inside its Store package.
  try {
    const location = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage OpenAI.Codex).InstallLocation'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 }).trim();
    return location ? firstExisting([join(location, 'app', 'resources', exe)]) : null;
  } catch {
    return null;
  }
}

export function findAntigravity(env = process.env) {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  return firstExisting([env.WD_AGY, join(homedir(), '.gemini', 'bin', exe), ...onPath(env, exe)]);
}

/** `agy models` prints one "id<TAB>name" line per model; it asks the network, so the answer is kept for a while. */
function antigravityModels(cli) {
  let cached = { at: -Infinity, ids: [] };
  return () => {
    if (Date.now() - cached.at < MODELS_CACHE_MS) return cached.ids;
    let ids = [];
    try {
      const text = execFileSync(cli, ['models'], { encoding: 'utf8', windowsHide: true, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
      ids = text.split('\n').map((line) => line.split('\t')[0].trim()).filter((id) => /^[\w.-]+$/.test(id));
    } catch {
      // Offline or signed out: no model can be chosen, and the default one still runs.
    }
    cached = { at: Date.now(), ids };
    return ids;
  };
}

function codexModels(home) {
  try {
    const cache = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8'));
    return (cache.models ?? []).filter((model) => model.visibility !== 'hide').map((model) => model.slug);
  } catch {
    return [];
  }
}

const parseJson = (text) => {
  try { return JSON.parse(text); } catch { return null; }
};

/** Claude prints one JSON object (`json`) or NDJSON events (`stream-json`); both are supported. */
function claudeReader(onActivity = () => {}, onEvent = () => {}) {
  let out = '';
  let rest = '';
  let resultBody = null;
  let capturedSessionId = '';
  const membersCalled = [];
  const seenMembers = new Set();

  function recordMember(name) {
    const clean = String(name ?? '').trim();
    if (!clean || seenMembers.has(clean)) return;
    seenMembers.add(clean);
    membersCalled.push(clean);
    onActivity('delegating');
    onEvent({ membersCalled: [...membersCalled] });
  }

  function inspectEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (typeof event.session_id === 'string' && event.session_id.trim()) {
      capturedSessionId = event.session_id.trim();
    }
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task')) {
          recordMember(block.input?.subagent_type || block.input?.agent || block.input?.name);
        }
      }
    } else if (event.type === 'result' || ('result' in event && !event.type)) {
      resultBody = event;
    }
  }

  return {
    push(chunk) {
      if (out.length < MAX_OUTPUT) out += chunk;
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith('{')) inspectEvent(parseJson(trimmed));
      }
    },
    finish(code) {
      if (rest.trim().startsWith('{')) inspectEvent(parseJson(rest.trim()));
      const body = resultBody ?? parseJson(out);
      const sessionId = (typeof body?.session_id === 'string' && body.session_id.trim()) || capturedSessionId;
      return {
        ok: code === 0 && Boolean(body) && !body.is_error,
        result: body?.result ?? '',
        costUsd: body?.total_cost_usd ?? body?.cost_usd ?? null,
        tokens: body?.usage?.output_tokens ?? 0,
        sessionId,
        error: body?.subtype && body.subtype !== 'success' ? body.subtype : '',
        membersCalled: [...membersCalled],
      };
    },
  };
}

const CODEX_ACTIVITY = { command_execution: 'running', reasoning: 'thinking', agent_message: 'writing', web_search: 'web', mcp_tool_call: 'mcp', todo_list: 'planning' };

/** Codex prints one JSON event per line, which also tells what it is doing right now. */
function codexReader(onActivity, _onEvent, { maxOutput = MAX_EDIT_OUTPUT } = {}) {
  let rest = '';
  let overflow = false;
  const final = { result: '', tokens: 0, error: '', completed: false, threadId: '' };

  function handle(event) {
    if (!event) return;
    if (event.type === 'thread.started') {
      const id = event.thread_id ?? event.thread?.id ?? '';
      if (typeof id === 'string' && CONVERSATION_ID.test(id)) final.threadId = id;
    } else if (event.item) {
      const activity = CODEX_ACTIVITY[event.item.type];
      if (activity) onActivity(event.type === 'item.completed' ? 'thinking' : activity);
      if (event.type === 'item.completed' && event.item.type === 'agent_message') {
        const text = event.item.text ?? '';
        if (text.length > maxOutput) {
          overflow = true;
          final.result = '';
        } else {
          final.result = text;
        }
      }
    } else if (event.type === 'turn.completed') {
      final.completed = true;
      final.tokens = event.usage?.output_tokens ?? 0;
    } else if (event.type === 'error' || event.type === 'turn.failed') {
      final.error = event.message ?? event.error?.message ?? 'Codex reported an error';
    }
  }

  return {
    push(chunk) {
      if (overflow) return;
      if (rest.length + chunk.length > maxOutput) {
        overflow = true;
        rest = '';
        return;
      }
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) handle(parseJson(line));
    },
    finish(code) {
      if (!overflow) handle(parseJson(rest));
      if (overflow) {
        return {
          ok: false,
          overflow: true,
          result: '',
          costUsd: null,
          tokens: final.tokens,
          conversationId: final.threadId,
          error: 'The AI reply exceeded the safety size limit',
          errorCode: 'chat_edit_block_too_large',
        };
      }
      const ok = code === 0 && final.completed;
      return {
        ok,
        overflow: false,
        result: final.result,
        costUsd: null,
        tokens: final.tokens,
        conversationId: final.threadId,
        error: final.error,
        errorCode: !ok && final.error === 'Codex reported an error' ? 'codex_error' : null,
      };
    },
  };
}

/** Antigravity prints one JSON object when it finishes (progress and errors go to the other stream). */
function geminiReader(_onActivity, _onEvent, { maxOutput = MAX_OUTPUT } = {}) {
  let out = '';
  let overflow = false;
  return {
    push(chunk) {
      if (overflow) return;
      if (out.length + chunk.length > maxOutput) {
        overflow = true;
        out = '';
        return;
      }
      out += chunk;
    },
    finish(code) {
      if (overflow) {
        return {
          ok: false,
          overflow: true,
          result: '',
          costUsd: null,
          tokens: 0,
          conversationId: '',
          error: 'The AI reply exceeded the safety size limit',
          errorCode: 'chat_edit_block_too_large',
        };
      }
      const body = parseJson(out.trim().split('\n').reverse().find((line) => line.startsWith('{')) ?? '');
      const answered = Boolean(body?.response?.trim());
      const ok = code === 0 && body?.status === 'SUCCESS' && answered;
      // A run can end as SUCCESS with no text when a tool was refused; that is a failure, not an empty answer.
      const denied = (body?.denied_actions ?? []).map((item) => item.action).filter(Boolean).join(', ');
      const silent = body?.status === 'SUCCESS' && !answered;
      const convId = typeof body?.conversation_id === 'string' && CONVERSATION_ID.test(body.conversation_id)
        ? body.conversation_id
        : '';
      return {
        ok,
        overflow: false,
        result: body?.response ?? '',
        costUsd: null,
        tokens: body?.usage?.output_tokens ?? 0,
        conversationId: convId,
        error: ok ? '' : body?.error ?? (silent ? `Gemini returned no answer${denied ? ` (refused: ${denied})` : ''}` : body?.status) ?? '',
        errorCode: !ok && !body?.error && silent ? 'gemini_no_answer' : null,
      };
    },
  };
}

/** Asking the local servers takes a moment, so what they answered is kept for a while. */
function openModels(script) {
  let cached = { at: -Infinity, ids: [] };
  return () => {
    if (Date.now() - cached.at < MODELS_CACHE_MS / 5) return cached.ids;
    let ids = [];
    try {
      ids = execFileSync(process.execPath, [script, '--models'], { encoding: 'utf8', windowsHide: true, timeout: 8000 }).split('\n').filter(Boolean);
    } catch {
      // No server answered.
    }
    cached = { at: Date.now(), ids };
    return ids;
  };
}

/** The open-model command line prints one JSON object. */
function openReader() {
  let out = '';
  return {
    push(chunk) { if (out.length < MAX_EDIT_OUTPUT) out += chunk; },
    finish(code) {
      const body = parseJson(out.trim().split('\n').pop() ?? '');
      return {
        ok: code === 0 && Boolean(body?.ok), result: body?.response ?? '', costUsd: null,
        tokens: body?.tokens ?? 0, conversationId: '', error: body?.ok ? '' : body?.error ?? '',
      };
    },
  };
}

export function createProviders({
  open = openModels(OPEN_SCRIPT),
  claude = findClaude(), codex = findCodex(), gemini = findAntigravity(), geminiModels = gemini ? antigravityModels(gemini) : () => [],
  codexHome = join(homedir(), '.codex'), budgetUsd = 1, teamBudgetUsd = TEAM_BUDGET_USD,
} = {}) {
  return [
    {
      id: 'claude',
      label: 'Claude',
      cli: claude,
      reason: claude ? '' : 'missing',
      // File access is limited to the chosen folder.
      confined: true,
      models: () => CLAUDE_MODELS,
      reader: claudeReader,
      command({ prompt, model, definition, body, sessionId, agentsFile, settingsFile = null, tools = CLAUDE_TOOLS, resume = null, edit = false, team = null, addDirs = [] }) {
        const chosen = model || (definition.model !== 'inherit' ? definition.model : '');
        // A follow-up continues a conversation, in a copy of it when someone else may be writing to it.
        const session = !resume ? ['--session-id', sessionId]
          : ['--resume', resume.id, ...(resume.fork ? ['--fork-session', '--session-id', sessionId] : [])];
        const memberTools = edit ? CLAUDE_EDIT_TOOLS : tools;
        const memberNames = team ? team.members.map((member) => member.name).filter(Boolean) : [];
        const restrictedAgentTool = memberNames.length ? `Agent(${memberNames.join(', ')})` : null;
        const chiefTools = restrictedAgentTool ? [...memberTools, restrictedAgentTool] : memberTools;
        const cliTools = restrictedAgentTool ? [...memberTools, 'Agent'] : memberTools;
        const permissionMode = edit ? 'acceptEdits' : 'dontAsk';
        const formatArgs = team ? ['--output-format', 'stream-json', '--verbose'] : ['--output-format', 'json'];
        const maxBudget = team ? teamBudgetUsd : budgetUsd;
        const agents = {
          [definition.name]: { description: definition.description || definition.name, prompt: body, tools: chiefTools },
        };
        if (team) {
          for (const member of team.members) {
            agents[member.name] = {
              description: member.description || member.name,
              prompt: member.prompt,
              tools: memberTools,
              ...(member.model && member.model !== 'inherit' ? { model: member.model } : {}),
            };
          }
        }
        return {
          args: [
            '-p', ...formatArgs, ...session,
            '--restricted', '--tools', cliTools.join(','), '--strict-mcp-config', '--disable-slash-commands',
            '--permission-mode', permissionMode, '--permission-prompts', 'none', '--max-budget-usd', String(maxBudget),
            ...(edit && settingsFile ? ['--settings', settingsFile] : []),
            '--agents', agentsFile, '--agent', definition.name,
            // The other folders of the project; everything else stays out of reach.
            ...addDirs.flatMap((dir) => ['--add-dir', dir]),
            ...(chosen ? ['--model', chosen] : []),
          ],
          stdin: prompt,
          agents,
        };
      },
    },
    {
      id: 'codex',
      label: 'ChatGPT (Codex)',
      cli: codex,
      reason: codex ? '' : 'missing',
      // The read-only sandbox blocks writing and the network, but it can read anywhere on the disk.
      confined: false,
      models: () => codexModels(codexHome),
      reader: codexReader,
      command({ prompt, model, body, folder, conversationId = '' }) {
        const resumeId = conversationId && CONVERSATION_ID.test(conversationId) ? conversationId : '';
        return {
          args: [
            'exec',
            '-s', 'read-only', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--color', 'never', '--json',
            '-c', 'approval_policy="never"', '-c', 'windows.sandbox="unelevated"', '-C', folder,
            ...(model ? ['-m', model] : []),
            // The sandbox options belong to exec, so they stay ahead of the resume subcommand.
            ...(resumeId ? ['resume', resumeId] : []), '-',
          ],
          stdin: resumeId ? prompt : `Your role:\n${body}\n\nThe request:\n${prompt}\n\n${CODEX_HINT}`,
          agents: null,
        };
      },
    },
    {
      id: 'gemini',
      label: 'Gemini (Antigravity)',
      cli: gemini,
      reason: gemini ? '' : 'missing',
      // Nothing stops it from reading elsewhere on the disk; only writing and running programs are denied.
      confined: false,
      // Antigravity also offers Claude and GPT models; this one is for the Google ones.
      models: () => geminiModels().filter((id) => !NOT_GOOGLE.test(id)),
      reader: geminiReader,
      command({ prompt, model, body, agentsFile, conversationId = '' }) {
        const resumeId = conversationId && CONVERSATION_ID.test(conversationId) ? conversationId : '';
        const text = resumeId ? prompt : `Your role:\n${body}\n\nThe request:\n${prompt}\n\n${GEMINI_HINT}`;
        if (text.length > MAX_GEMINI_PROMPT) {
          throw new ValidationError(
            `The request is too long for Gemini (over ${MAX_GEMINI_PROMPT} characters): shorten it or choose fewer skills`,
            'gemini_prompt_too_long',
            { max: MAX_GEMINI_PROMPT },
          );
        }
        return {
          args: [
            '--settings', agentsFile, '--disable-slash-commands', '--no-server', '--output-format', 'json', '--print-timeout', '9m',
            ...(resumeId ? ['--conversation', resumeId] : []),
            ...(model ? ['--model', model] : []), `-p=${text}`,
          ],
          stdin: '',
          // The rules go in the file the runner already writes and removes for each run.
          agents: GEMINI_SETTINGS,
        };
      },
    },
    {
      id: 'open',
      label: 'Open source',
      // Only there when a server answers with at least one model.
      get cli() { return open && open().length ? process.execPath : null; },
      get reason() { return open && open().length ? '' : 'missing'; },
      // Its file tools are ours and stay inside the project folders.
      confined: true,
      models: () => (open ? open() : []),
      reader: openReader,
      command({ prompt, model, body, folder, addDirs = [] }) {
        return {
          args: [OPEN_SCRIPT],
          stdin: JSON.stringify({ system: body, prompt, model: model || open()[0], folders: [folder, ...addDirs] }),
          agents: null,
        };
      },
    },
  ];
}
