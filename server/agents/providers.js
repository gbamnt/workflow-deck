// One entry per subscription: how to find its command line, call it read-only and read its answer.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ValidationError } from '../schedule.js';

export const CLAUDE_TOOLS = ['Read', 'Grep', 'Glob'];
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
const MAX_OUTPUT = 80_000;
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
// The request travels on the command line (the CLI takes it no other way), which Windows limits to about 32 000 characters.
const MAX_GEMINI_PROMPT = 24_000;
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

/** Claude prints a single JSON object when it finishes; the board follows it through its transcript. */
function claudeReader() {
  let out = '';
  return {
    push(chunk) { if (out.length < MAX_OUTPUT) out += chunk; },
    finish(code) {
      const body = parseJson(out);
      return {
        ok: code === 0 && Boolean(body) && !body.is_error,
        result: body?.result ?? '',
        costUsd: body?.total_cost_usd ?? null,
        tokens: body?.usage?.output_tokens ?? 0,
        error: body?.subtype && body.subtype !== 'success' ? body.subtype : '',
      };
    },
  };
}

const CODEX_ACTIVITY = { command_execution: 'running', reasoning: 'thinking', agent_message: 'writing', web_search: 'web', mcp_tool_call: 'mcp', todo_list: 'planning' };

/** Codex prints one JSON event per line, which also tells what it is doing right now. */
function codexReader(onActivity) {
  let rest = '';
  const final = { result: '', tokens: 0, error: '', completed: false };

  function handle(event) {
    if (!event) return;
    if (event.item) {
      const activity = CODEX_ACTIVITY[event.item.type];
      if (activity) onActivity(event.type === 'item.completed' ? 'thinking' : activity);
      if (event.type === 'item.completed' && event.item.type === 'agent_message') final.result = event.item.text ?? '';
    } else if (event.type === 'turn.completed') {
      final.completed = true;
      final.tokens = event.usage?.output_tokens ?? 0;
    } else if (event.type === 'error' || event.type === 'turn.failed') {
      final.error = event.message ?? event.error?.message ?? 'Codex reported an error';
    }
  }

  return {
    push(chunk) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) handle(parseJson(line));
    },
    finish(code) {
      handle(parseJson(rest));
      return { ok: code === 0 && final.completed, result: final.result, costUsd: null, tokens: final.tokens, error: final.error };
    },
  };
}

/** Antigravity prints one JSON object when it finishes (progress and errors go to the other stream). */
function geminiReader() {
  let out = '';
  return {
    push(chunk) { if (out.length < MAX_OUTPUT) out += chunk; },
    finish(code) {
      const body = parseJson(out.trim().split('\n').reverse().find((line) => line.startsWith('{')) ?? '');
      const answered = Boolean(body?.response?.trim());
      const ok = code === 0 && body?.status === 'SUCCESS' && answered;
      // A run can end as SUCCESS with no text when a tool was refused; that is a failure, not an empty answer.
      const denied = (body?.denied_actions ?? []).map((item) => item.action).filter(Boolean).join(', ');
      const silent = body?.status === 'SUCCESS' && !answered;
      return {
        ok,
        result: body?.response ?? '',
        costUsd: null,
        tokens: body?.usage?.output_tokens ?? 0,
        error: ok ? '' : body?.error ?? (silent ? `Gemini returned no answer${denied ? ` (refused: ${denied})` : ''}` : body?.status) ?? '',
      };
    },
  };
}

export function createProviders({
  claude = findClaude(), codex = findCodex(), gemini = findAntigravity(), geminiModels = gemini ? antigravityModels(gemini) : () => [],
  codexHome = join(homedir(), '.codex'), budgetUsd = 1,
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
      command({ prompt, model, definition, body, sessionId, agentsFile, tools = CLAUDE_TOOLS, resume = null }) {
        const chosen = model || (definition.model !== 'inherit' ? definition.model : '');
        // A follow-up continues a conversation, in a copy of it when someone else may be writing to it.
        const session = !resume ? ['--session-id', sessionId]
          : ['--resume', resume.id, ...(resume.fork ? ['--fork-session', '--session-id', sessionId] : [])];
        return {
          args: [
            '-p', '--output-format', 'json', ...session,
            '--restricted', '--tools', tools.join(','), '--strict-mcp-config', '--disable-slash-commands',
            '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--max-budget-usd', String(budgetUsd),
            '--agents', agentsFile, '--agent', definition.name,
            ...(chosen ? ['--model', chosen] : []),
          ],
          stdin: prompt,
          agents: { [definition.name]: { description: definition.description || definition.name, prompt: body, tools } },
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
      command({ prompt, model, body, folder }) {
        return {
          args: [
            'exec', '-s', 'read-only', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--color', 'never', '--json',
            '-c', 'approval_policy="never"', '-c', 'windows.sandbox="unelevated"', '-C', folder,
            ...(model ? ['-m', model] : []), '-',
          ],
          stdin: `Your role:\n${body}\n\nThe request:\n${prompt}\n\n${CODEX_HINT}`,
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
      command({ prompt, model, body, agentsFile }) {
        const text = `Your role:\n${body}\n\nThe request:\n${prompt}\n\n${GEMINI_HINT}`;
        if (text.length > MAX_GEMINI_PROMPT) {
          throw new ValidationError(`The request is too long for Gemini (over ${MAX_GEMINI_PROMPT} characters): shorten it or choose fewer skills`);
        }
        return {
          args: [
            '--settings', agentsFile, '--disable-slash-commands', '--no-server', '--output-format', 'json', '--print-timeout', '9m',
            ...(model ? ['--model', model] : []), `-p=${text}`,
          ],
          stdin: '',
          // The rules go in the file the runner already writes and removes for each run.
          agents: GEMINI_SETTINGS,
        };
      },
    },
  ];
}
