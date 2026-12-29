// Finalizes turn file changes and restores backups on undo, checking for post-turn modifications first.
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ConflictError, NotFoundError } from '../errors.js';
import { isSameOrInside, resolveRealTarget } from './paths.js';

const NON_FILE = Symbol('non_file');

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

function hasSymlinkAlongPath(realRoot, target) {
  const rel = relative(realRoot, target);
  if (!rel) return false;
  let current = realRoot;
  for (const segment of rel.split(/[\\/]/).filter(Boolean)) {
    current = join(current, segment);
    const info = lstatOrNull(current);
    if (!info) break;
    if (info.isSymbolicLink()) return true;
  }
  return false;
}

function resolveSafeTarget(rootDir, relativePath) {
  const realRoot = realpathSync.native(resolve(rootDir));
  const target = resolve(realRoot, relativePath);
  if (!isSameOrInside(target, realRoot)) return { safe: false, realRoot, target, reason: 'outside' };
  if (hasSymlinkAlongPath(realRoot, target)) return { safe: false, realRoot, target, reason: 'symlink' };
  let realTarget;
  try {
    realTarget = resolveRealTarget(target);
  } catch {
    return { safe: false, realRoot, target, reason: 'symlink' };
  }
  if (!isSameOrInside(realTarget, realRoot)) return { safe: false, realRoot, target, reason: 'outside' };
  return { safe: true, realRoot, target };
}

function sha256OrNull(filePath) {
  const info = lstatOrNull(filePath);
  if (!info) return null;
  if (info.isSymbolicLink() || !info.isFile()) return NON_FILE;
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function writeManifestAtomic(manifestPath, manifest) {
  const temp = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  renameSync(temp, manifestPath);
}

/** Records post-turn hashes in manifest.json and returns the list of files actually created or modified. */
export function finalizeTurnChanges(undoDir) {
  const manifestPath = join(undoDir, 'manifest.json');
  if (!existsSync(manifestPath)) return [];
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entries = (manifest.entries ?? []).map((entry) => {
    const check = resolveSafeTarget(manifest.rootDir, entry.relativePath);
    const hashState = check.safe ? sha256OrNull(check.target) : null;
    const afterHash = hashState === NON_FILE ? null : hashState;
    const changed = entry.existed
      ? (hashState === NON_FILE || afterHash !== entry.originalHash)
      : (hashState === NON_FILE || afterHash !== null);
    return { ...entry, afterHash, changed };
  });
  writeManifestAtomic(manifestPath, { ...manifest, entries });
  return entries
    .filter((entry) => entry.changed)
    .map((entry) => ({
      path: entry.relativePath,
      kind: entry.existed ? 'modified' : 'created',
    }));
}

/** Restores backups and deletes created files for a turn. Checks hashes first unless force is true. */
export function undoTurn(undoDir, { force = false } = {}) {
  const manifestPath = join(undoDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new NotFoundError('No undo backup found for this turn', 'chat_undo_not_found');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.undoneAt) {
    throw new ConflictError('This turn was already undone', 'chat_undo_already');
  }

  const changedEntries = (manifest.entries ?? []).filter((entry) => entry.changed !== false);
  if (!changedEntries.length) {
    throw new NotFoundError('No file changes to undo for this turn', 'chat_undo_not_found');
  }

  const resolvedEntries = [];
  const conflicts = [];
  const nonFilePaths = [];
  for (const entry of changedEntries) {
    const check = resolveSafeTarget(manifest.rootDir, entry.relativePath);
    if (!check.safe) {
      throw new ConflictError(`Refused to undo unsafe target: ${entry.relativePath}`, 'chat_undo_unsafe');
    }
    const currentHash = sha256OrNull(check.target);
    if (currentHash === NON_FILE) {
      conflicts.push(entry.relativePath);
      nonFilePaths.push(entry.relativePath);
    } else if (currentHash !== entry.afterHash) {
      conflicts.push(entry.relativePath);
    }
    resolvedEntries.push({ entry, target: check.target });
  }

  if (conflicts.length && !force) {
    return { undone: false, conflicts };
  }

  if (nonFilePaths.length) {
    throw new ConflictError(`Cannot overwrite or remove non-file: ${nonFilePaths.join(', ')}`, 'chat_undo_non_file');
  }

  const filesDir = join(undoDir, 'files');
  const restored = [];
  const removed = [];
  for (const { entry, target } of resolvedEntries) {
    if (entry.existed) {
      const backupPath = resolve(filesDir, entry.backupFile);
      if (!isSameOrInside(backupPath, filesDir)) {
        throw new ConflictError(`Invalid backup path for: ${entry.relativePath}`, 'chat_undo_unsafe');
      }
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(backupPath, target);
      restored.push(entry.relativePath);
    } else {
      const info = lstatOrNull(target);
      if (info) {
        if (info.isSymbolicLink() || !info.isFile()) {
          throw new ConflictError(`Cannot remove non-file: ${entry.relativePath}`, 'chat_undo_non_file');
        }
        unlinkSync(target);
        removed.push(entry.relativePath);
      }
    }
  }

  writeManifestAtomic(manifestPath, { ...manifest, undoneAt: new Date().toISOString() });
  return { undone: true, restored, removed };
}
