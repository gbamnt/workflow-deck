// Shared backup & manifest recording for file edits (used by Claude's PreToolUse hook and server-written Gemini/Codex edits).
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import {
  blockedEditReason,
  isUncPath,
  normalizeForCompare,
  resolveRealTarget,
  unsafeRawPathReason,
} from './paths.js';

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function readManifest(manifestPath, rootDir) {
  if (!existsSync(manifestPath)) return { rootDir, entries: [] };
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

function writeManifestAtomic(manifestPath, manifest) {
  mkdirSync(resolve(manifestPath, '..'), { recursive: true });
  const temp = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  renameSync(temp, manifestPath);
}

function withManifestLock(undoDir, fn) {
  mkdirSync(undoDir, { recursive: true });
  const lockPath = join(undoDir, 'manifest.lock');
  const deadline = Date.now() + 10_000;
  let fd = null;
  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const info = statSync(lockPath);
        if (Date.now() - info.mtimeMs > 30_000) {
          unlinkSync(lockPath);
          continue;
        }
      } catch { /* lock may have just been released */ }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for backup manifest lock');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(lockPath); } catch { /* ignore */ }
  }
}

const toPosixRelative = (rel) => rel.split(/[\\/]/).join('/');

/**
 * Validates `filePath` against `paths.js` rules and records the first backup of that file
 * for the current turn in `undoDir/manifest.json`.
 */
export function prepareFileBackup({ filePath, rootDir, undoDir, appRoot } = {}) {
  try {
    if (!rootDir || !undoDir) return { allow: false, reason: 'Missing edit root or undo directory' };
    if (typeof filePath !== 'string' || !filePath.trim()) {
      return { allow: false, reason: 'Missing file path' };
    }

    if (isUncPath(rootDir)) return { allow: false, reason: 'UNC paths are not allowed' };
    const rawBlocked = unsafeRawPathReason(filePath);
    if (rawBlocked) return { allow: false, reason: rawBlocked };

    const realRoot = realpathSync.native(resolve(rootDir));
    const candidate = isAbsolute(filePath) ? resolve(filePath) : resolve(realRoot, filePath);
    const realTarget = resolveRealTarget(candidate);
    const blocked = blockedEditReason(realTarget, realRoot, appRoot !== undefined ? { appRoot } : undefined);
    if (blocked) return { allow: false, reason: blocked };

    const relPath = toPosixRelative(relative(realRoot, realTarget));
    const manifestPath = join(undoDir, 'manifest.json');

    return withManifestLock(undoDir, () => {
      const manifest = readManifest(manifestPath, realRoot);

      // Keep the first backup of a file within the same turn.
      const already = manifest.entries.some((entry) => (
        normalizeForCompare(join(realRoot, entry.relativePath)) === normalizeForCompare(realTarget)
      ));
      if (already) return { allow: true, realRoot, realTarget, relativePath: relPath };

      const existed = existsSync(realTarget);
      let backupFile = null;
      let originalHash = null;

      if (existed) {
        const info = statSync(realTarget);
        if (!info.isFile()) return { allow: false, reason: 'Target is not a regular file' };
        const filesDir = join(undoDir, 'files');
        mkdirSync(filesDir, { recursive: true });
        const safeName = basename(realTarget).replace(/[^\w.-]+/g, '_');
        backupFile = `${randomUUID()}-${safeName}`;
        copyFileSync(realTarget, join(filesDir, backupFile));
        originalHash = sha256File(realTarget);
      }

      const updated = {
        ...manifest,
        rootDir: realRoot,
        entries: [
          ...manifest.entries,
          {
            relativePath: relPath,
            existed,
            backupFile,
            originalHash,
            afterHash: null,
          },
        ],
      };
      writeManifestAtomic(manifestPath, updated);
      return { allow: true, realRoot, realTarget, relativePath: relPath };
    });
  } catch (error) {
    return { allow: false, reason: error instanceof Error ? error.message : 'Backup failed' };
  }
}
