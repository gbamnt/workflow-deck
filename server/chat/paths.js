// Path safety checks for Claude edit mode and the PreToolUse backup hook.
import { existsSync, lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ValidationError } from '../schedule.js';

const DEFAULT_APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const BLOCKED_DIRS = new Set([
  '.git',
  '.claude',
  '.gemini',
  '.agents',
  '.agent',
  '.vscode',
  'node_modules',
]);

const BLOCKED_FILES = new Set([
  '.mcp.json',
  'claude.md',
  'agents.md',
]);

const WIN_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$|clock\$)(\.|$)/i;
const SHORT_83_PATTERN = /~\d+/;

export function isUncPath(targetPath) {
  return /^(\\\\|\/\/|\\\?\?\\UNC\\|\/\?\?\/UNC\/)/i.test(String(targetPath ?? ''));
}

export function unsafeRawPathReason(rawPath) {
  const raw = String(rawPath ?? '');
  if (isUncPath(raw)) return 'UNC paths are not allowed';
  const withoutDrive = /^[a-zA-Z]:/.test(raw) ? raw.slice(2) : raw;
  if (withoutDrive.includes(':')) return 'NTFS alternate data streams are not allowed';
  for (const segment of withoutDrive.split(/[\\/]/)) {
    if (!segment || segment === '.' || segment === '..') continue;
    if (/[. ]$/.test(segment)) return `Invalid trailing dot or space: ${segment}`;
    if (WIN_DEVICE_NAME.test(segment)) return `Reserved Windows device name: ${segment}`;
  }
  return null;
}

export function normalizeForCompare(targetPath) {
  const resolved = resolve(targetPath);
  const root = parse(resolved).root;
  const trimmed = resolved === root ? root : resolved.replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

export function isSameOrInside(target, base) {
  const rel = relative(normalizeForCompare(base), normalizeForCompare(target));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel));
}

/** Resolves the real path of an existing or not-yet-existing target, following symlinks step-by-step without touching UNC targets. */
export function resolveRealTarget(targetPath, depth = 0) {
  if (depth > 10) throw new Error('Too many symbolic links');
  const raw = String(targetPath ?? '');
  if (isUncPath(raw)) throw new Error('UNC paths are not allowed');
  const resolved = resolve(raw);
  if (isUncPath(resolved)) throw new Error('UNC paths are not allowed');

  const root = parse(resolved).root;
  const segments = resolved.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let acc = root;

  for (let i = 0; i < segments.length; i += 1) {
    const nextPath = join(acc, segments[i]);
    let info;
    try {
      info = lstatSync(nextPath);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
        const realBase = existsSync(acc) ? realpathSync.native(acc) : acc;
        if (isUncPath(realBase)) throw new Error('UNC paths are not allowed');
        return join(realBase, ...segments.slice(i));
      }
      throw err;
    }
    if (info.isSymbolicLink()) {
      const linkTarget = readlinkSync(nextPath);
      if (isUncPath(linkTarget)) throw new Error('UNC paths are not allowed');
      const next = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(nextPath), linkTarget);
      if (isUncPath(next)) throw new Error('UNC paths are not allowed');
      const rest = segments.slice(i + 1);
      const combined = rest.length ? join(next, ...rest) : next;
      return resolveRealTarget(combined, depth + 1);
    }
    acc = nextPath;
  }

  const realBase = existsSync(acc) ? realpathSync.native(acc) : acc;
  if (isUncPath(realBase)) throw new Error('UNC paths are not allowed');
  return realBase;
}

function realOrResolved(targetPath) {
  try {
    return resolveRealTarget(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

/** Refuses drive roots, the user home folder, folders containing ~/.claude or ~/.workflow-deck, and Workflow Deck itself. */
export function assertEditableFolder(folder, {
  home = homedir(),
  claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
  deckDir = join(home, '.workflow-deck'),
  appRoot = DEFAULT_APP_ROOT,
} = {}) {
  const raw = String(folder ?? '').trim();
  if (!raw || isUncPath(raw)) throw new ValidationError('Edit mode is not allowed for this folder', 'chat_edit_folder_refused');
  let real;
  let info;
  try {
    real = resolveRealTarget(raw);
    info = statSync(real);
  } catch {
    throw new ValidationError('Edit mode is not allowed for this folder', 'chat_edit_folder_refused');
  }
  if (!info.isDirectory()) {
    throw new ValidationError('Edit mode is not allowed for this folder', 'chat_edit_folder_refused');
  }
  const realHome = realOrResolved(home);
  const realClaude = realOrResolved(claudeDir);
  const realDeck = realOrResolved(deckDir);
  const realApp = realOrResolved(appRoot);

  if (
    isUncPath(real)
    || real === parse(real).root
    || normalizeForCompare(real) === normalizeForCompare(realHome)
    || isSameOrInside(realClaude, real)
    || isSameOrInside(real, realClaude)
    || isSameOrInside(realDeck, real)
    || isSameOrInside(real, realDeck)
    || isSameOrInside(real, realApp)
    || isSameOrInside(realApp, real)
  ) {
    throw new ValidationError('Edit mode is not allowed for this folder', 'chat_edit_folder_refused');
  }
  return real;
}

/** Returns a blocking reason string if `realTarget` is outside `realRoot` or hits a protected path, or null if allowed. */
export function blockedEditReason(realTarget, realRoot, { appRoot = DEFAULT_APP_ROOT } = {}) {
  if (isUncPath(realTarget) || isUncPath(realRoot)) return 'UNC paths are not allowed';
  const realApp = appRoot ? realOrResolved(appRoot) : null;
  if (realApp && isSameOrInside(realTarget, realApp)) return 'Cannot edit Workflow Deck itself';
  if (!isSameOrInside(realTarget, realRoot)) return 'Target file is outside the project folder';
  const rel = relative(realRoot, realTarget);
  if (!rel) return 'Cannot edit the project folder itself';
  const segments = rel.split(/[\\/]/).filter(Boolean);
  if (!segments.length) return 'Invalid target path';
  for (const segment of segments) {
    if (segment.includes(':')) return `NTFS alternate data streams are not allowed: ${segment}`;
    if (/[. ]$/.test(segment)) return `Invalid trailing dot or space: ${segment}`;
    if (SHORT_83_PATTERN.test(segment)) return `Unresolved 8.3 short name: ${segment}`;
    if (WIN_DEVICE_NAME.test(segment)) return `Reserved Windows device name: ${segment}`;
    if (BLOCKED_DIRS.has(segment.toLowerCase())) {
      return `Protected directory: ${segment}`;
    }
  }
  const fileName = segments[segments.length - 1].toLowerCase();
  if (BLOCKED_FILES.has(fileName) || fileName.startsWith('.env')) {
    return `Protected file: ${segments[segments.length - 1]}`;
  }
  return null;
}
