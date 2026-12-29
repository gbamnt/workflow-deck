// Says where each scheduled workflow comes from: the person's AI agents, their scripts,
// an installed program or Windows itself. The person can correct the guess, and that choice is saved.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, win32 } from 'node:path';
import { ValidationError } from './schedule.js';

export const ORIGIN_TYPES = ['ai', 'script', 'app', 'windows'];

const HOSTS = new Set(['conhost', 'cmd', 'powershell', 'pwsh', 'wscript', 'cscript', 'node', 'python', 'pythonw', 'py', 'bash', 'wsl', 'java', 'javaw', 'npm', 'npx']);
const SCRIPT = /\.(ps1|js|mjs|cjs|ts|py|cmd|bat|vbs|sh|jar)$/i;
const INSTALLED = /(?:\\program files(?: \(x86\))?\\|\\programdata\\|\\appdata\\(?:local|roaming)\\|%(?:localappdata|appdata|programfiles(?:\(x86\))?|programdata)%\\)(.+)$/i;
const AI_EVIDENCE = /\b(claude|codex|gemini|antigravity|openai|anthropic|ollama|llm|gpt-?\d)\b/i;
const PROJECT_MARKERS = ['.git', 'package.json', 'CLAUDE.md', 'AGENTS.md', '.claude'];
// Folder paths say where a script works, not that it calls a model ("E:\\Claude" is only a folder name).
const LOCAL_PATH = /(?:[a-z]:|~|%\w+%|\$\w+)?(?:\\[^\s'"\\]*)+|[a-z]:\/[^\s'"]*/gi;
const mentionsAi = (text) => AI_EVIDENCE.test(String(text ?? '').replace(LOCAL_PATH, ' '));
const MAX_SCRIPT_BYTES = 64 * 1024;
const MAX_LEVELS = 4;
const CACHE_MS = 60_000;
const GENERIC_DIRS = /^(src|dist|bin|lib|build|scripts?|server|jobs?|tasks?|rotinas?|routines?|tools)$/i;

const realFiles = {
  exists: existsSync,
  readText(path) {
    try {
      return statSync(path).size <= MAX_SCRIPT_BYTES ? readFileSync(path, 'utf8') : '';
    } catch {
      return '';
    }
  },
};

const tokens = (line) => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2]);
const toWindowsPath = (path) => path.replace(/\//g, '\\');
const programName = (path) => win32.basename(toWindowsPath(path)).replace(/\.exe$/i, '').toLowerCase();

function vendorOf(path) {
  const match = INSTALLED.exec(toWindowsPath(path));
  if (!match) return null;
  const parts = match[1].split('\\').filter((part) => !/^(common files|programs)$/i.test(part));
  // "Microsoft\OneDrive\..." is better labelled OneDrive than Microsoft.
  const name = /^microsoft$/i.test(parts[0]) && parts.length > 2 ? parts[1] : parts[0];
  return name.replace(/\.exe$/i, '').replace(/ corporation$/i, '');
}

function projectRoot(script, files) {
  let dir = win32.dirname(script);
  for (let level = 0; level < MAX_LEVELS && win32.dirname(dir) !== dir; level += 1, dir = win32.dirname(dir)) {
    if (PROJECT_MARKERS.some((marker) => files.exists(win32.join(dir, marker)))) return dir;
  }
  return null;
}

/** A folder right under the drive that only gathers projects (E:\Claude) is not the project's name. */
function projectName(script, root) {
  const inside = win32.relative(root, script).split('\\');
  const collects = win32.dirname(win32.dirname(root)) === win32.dirname(root);
  return collects && inside.length > 1 && !GENERIC_DIRS.test(inside[0]) ? inside[0] : win32.basename(root);
}

/** The script a host program runs, or the command itself when it is a script. */
export function findScript(action) {
  const command = toWindowsPath(action.command.replace(/^"|"$/g, ''));
  if (SCRIPT.test(command)) return command;
  if (!HOSTS.has(programName(command))) return null;
  const found = tokens(action.args ?? '').map(toWindowsPath).find((token) => SCRIPT.test(token));
  if (!found) return '';
  if (win32.isAbsolute(found) || found.startsWith('%') || !action.workdir) return found;
  return win32.join(action.workdir.replace(/^"|"$/g, ''), found);
}

export function classify(workflow, files = realFiles) {
  if (/^\\Microsoft(\\|$)/i.test(workflow.folder)) return { type: 'windows', label: 'Windows' };
  const action = workflow.actions.find((item) => item.command);
  if (!action) return { type: 'windows', label: 'Windows' };

  const command = toWindowsPath(action.command.replace(/^"|"$/g, ''));
  const script = findScript(action);
  const hosted = HOSTS.has(programName(command));

  if (script === null && !hosted) {
    if (/\\(system32|syswow64)\\/i.test(command)) return { type: 'windows', label: 'Windows' };
    const vendor = vendorOf(command);
    if (vendor) return { type: 'app', label: vendor };
  }

  const target = script || (hosted ? '' : command);
  const vendor = target ? vendorOf(target) : null;
  if (vendor) return { type: 'app', label: vendor };

  const root = target ? projectRoot(target, files) : null;
  const label = root ? projectName(target, root) : target ? win32.basename(win32.dirname(target)) : programName(command);
  // Paths are left out on purpose: a folder name alone says nothing about what a script does.
  const words = [workflow.name, workflow.description, target ? win32.basename(target) : action.args].join(' ');
  // Only what the script itself says counts: living in a project that uses AI does not make it an agent.
  const isAi = mentionsAi(words) || Boolean(target && mentionsAi(files.readText(target)));
  return { type: isAi ? 'ai' : 'script', label: label === '.' ? '' : label };
}

export function createOriginResolver({ file = null, files = realFiles, now = Date.now } = {}) {
  const cache = new Map();
  let overrides = {};
  if (file) {
    try { overrides = JSON.parse(readFileSync(file, 'utf8')); } catch { /* no saved choices yet */ }
  }

  function guess(workflow) {
    const key = JSON.stringify([workflow.id, workflow.actions]);
    let entry = cache.get(key);
    if (!entry || now() - entry.at > CACHE_MS) {
      entry = { at: now(), value: classify(workflow, files) };
      cache.set(key, entry);
    }
    return entry.value;
  }

  return {
    resolve(workflow) {
      const detected = workflow.origin ?? guess(workflow);
      const chosen = overrides[workflow.id];
      return chosen ? { ...detected, type: chosen, manual: true } : { ...detected, manual: false };
    },
    set(id, type) {
      if (type !== null && !ORIGIN_TYPES.includes(type)) throw new ValidationError(`Unknown origin: ${type}`, 'origin_unknown');
      const { [id]: _previous, ...rest } = overrides;
      overrides = type === null ? rest : { ...rest, [id]: type };
      if (!file) return;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(overrides, null, 2)}\n`);
    },
  };
}
