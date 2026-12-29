// Safe folder browser: lists only subfolder names, ignores hidden/system dirs, caps entries, never follows UNC links.
import { lstat, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { isUncPath, unsafeRawPathReason } from './chat/paths.js';
import { ValidationError } from './schedule.js';

const DEFAULT_MAX_ENTRIES = 200;
const MAX_SYMLINK_DEPTH = 10;

const SYSTEM_DIRS = new Set([
  'system volume information',
  '$recycle.bin',
  'recovery',
  'config.msi',
  'msocache',
  'documents and settings',
  'perflogs',
  'boot',
  'recycler',
  'found.000',
]);

const DEMO_TREE = {
  '': {
    drives: ['/demo'],
    path: '/demo',
    parent: '',
    folders: ['docs', 'launch-video', 'review-plugin', 'shop-api'],
  },
  '/demo': {
    drives: ['/demo'],
    path: '/demo',
    parent: '',
    folders: ['docs', 'launch-video', 'review-plugin', 'shop-api'],
  },
  '/demo/launch-video': {
    drives: ['/demo'],
    path: '/demo/launch-video',
    parent: '/demo',
    folders: ['assets', 'scenes', 'scripts'],
  },
  '/demo/review-plugin': {
    drives: ['/demo'],
    path: '/demo/review-plugin',
    parent: '/demo',
    folders: ['hooks', 'tests'],
  },
  '/demo/shop-api': {
    drives: ['/demo'],
    path: '/demo/shop-api',
    parent: '/demo',
    folders: ['routes', 'services'],
  },
  '/demo/docs': {
    drives: ['/demo'],
    path: '/demo/docs',
    parent: '/demo',
    folders: ['guides'],
  },
};

function isHiddenOrSystem(name) {
  if (!name) return true;
  if (name.startsWith('.') || name.startsWith('$')) return true;
  return SYSTEM_DIRS.has(name.toLowerCase());
}

async function detectDrives() {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks = await Promise.all(letters.map(async (letter) => {
    const root = `${letter}:\\`;
    try {
      const info = await stat(root);
      return info.isDirectory() ? root : null;
    } catch {
      return null;
    }
  }));
  return checks.filter(Boolean);
}

function parentOf(targetPath) {
  const root = parse(targetPath).root;
  if (targetPath === root) return '';
  const parent = dirname(targetPath);
  return parent === targetPath ? '' : parent;
}

function listDemoFolders(rawPath, maxEntries) {
  const clean = String(rawPath ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const node = DEMO_TREE[clean] ?? {
    drives: ['/demo'],
    path: clean || '/demo',
    parent: clean && clean !== '/demo' ? '/demo' : '',
    folders: [],
  };
  const all = node.folders.map((name) => ({ name, path: `${node.path}/${name}` }));
  const truncated = all.length > maxEntries;
  return {
    path: node.path,
    parent: node.parent,
    drives: node.drives,
    folders: all.slice(0, maxEntries),
    truncated,
    demo: true,
  };
}

/**
 * Resolves a local path step-by-step using lstat + readlink so any symlink/junction
 * (including multi-hop chains) pointing to a UNC path is rejected before realpath/stat touches SMB.
 */
async function resolveLocalPath(rawPath, depth = 0) {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new ValidationError('Too many symbolic links', 'folder_invalid');
  }
  if (isUncPath(rawPath)) {
    throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
  }
  const resolved = resolve(rawPath);
  if (isUncPath(resolved)) {
    throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
  }

  const root = parse(resolved).root;
  const segments = resolved.slice(root.length).split(/[\\/]+/).filter(Boolean);
  let acc = root;

  for (let i = 0; i < segments.length; i += 1) {
    const nextPath = join(acc, segments[i]);
    let info;
    try {
      info = await lstat(nextPath);
    } catch {
      throw new ValidationError('Folder does not exist or cannot be opened', 'folder_missing');
    }
    if (info.isSymbolicLink()) {
      let linkTarget;
      try {
        linkTarget = await readlink(nextPath);
      } catch {
        throw new ValidationError('Folder does not exist or cannot be opened', 'folder_missing');
      }
      if (isUncPath(linkTarget)) {
        throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
      }
      const nextTarget = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(nextPath), linkTarget);
      if (isUncPath(nextTarget)) {
        throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
      }
      const rest = segments.slice(i + 1);
      const combined = rest.length ? join(nextTarget, ...rest) : nextTarget;
      return resolveLocalPath(combined, depth + 1);
    }
    acc = nextPath;
  }

  let realTarget;
  try {
    realTarget = await realpath(acc);
  } catch {
    throw new ValidationError('Folder does not exist or cannot be opened', 'folder_missing');
  }
  if (isUncPath(realTarget)) {
    throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
  }
  return realTarget;
}

/**
 * Lists only immediate subfolder names of `rawPath` (or the default root/home when empty).
 * Ignores hidden/system folders, caps results, refuses UNC paths and symlinks pointing to UNC.
 */
export async function listFolders(rawPath = '', { maxEntries = DEFAULT_MAX_ENTRIES, demo = false } = {}) {
  const cap = Math.max(1, Math.min(Number(maxEntries) || DEFAULT_MAX_ENTRIES, 500));
  if (demo) return listDemoFolders(rawPath, cap);

  const requested = String(rawPath ?? '').trim();
  if (requested && isUncPath(requested)) {
    throw new ValidationError('UNC paths are not allowed', 'folder_unc_refused');
  }
  if (requested) {
    const rawReason = unsafeRawPathReason(requested);
    if (rawReason) throw new ValidationError(rawReason, 'folder_invalid');
  }

  const drives = await detectDrives();
  let target = requested ? resolve(requested) : '';

  if (!target) {
    const home = homedir();
    target = home && !isUncPath(home) ? resolve(home) : (drives[0] || '/');
  }

  const realTarget = await resolveLocalPath(target);

  let targetStat;
  try {
    targetStat = await stat(realTarget);
  } catch {
    throw new ValidationError('Folder does not exist or cannot be opened', 'folder_missing');
  }
  if (!targetStat.isDirectory()) {
    throw new ValidationError('Path is not a folder', 'folder_invalid');
  }

  let entries;
  try {
    entries = await readdir(realTarget, { withFileTypes: true });
  } catch {
    throw new ValidationError('Could not list this folder', 'folder_browse_failed');
  }

  const candidates = entries
    .filter((entry) => !isHiddenOrSystem(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const folders = [];
  let truncated = false;

  for (const entry of candidates) {
    const full = join(realTarget, entry.name);
    let isDir = entry.isDirectory();

    if (entry.isSymbolicLink()) {
      try {
        const realLink = await resolveLocalPath(full);
        const linkInfo = await stat(realLink);
        isDir = linkInfo.isDirectory();
      } catch {
        continue;
      }
    } else if (!isDir) {
      // Some filesystems return unknown dirent type; check lstat only if not clearly a file.
      if (entry.isFile()) continue;
      try {
        const info = await lstat(full);
        if (info.isSymbolicLink()) {
          const realLink = await resolveLocalPath(full);
          isDir = (await stat(realLink)).isDirectory();
        } else {
          isDir = info.isDirectory();
        }
      } catch {
        continue;
      }
    }

    if (!isDir) continue;
    if (folders.length >= cap) {
      truncated = true;
      break;
    }
    folders.push({ name: entry.name, path: full });
  }

  return {
    path: realTarget,
    parent: parentOf(realTarget),
    drives,
    folders,
    truncated,
    demo: false,
  };
}
