// Claude PreToolUse hook for Edit|Write.
// Blocks unsafe targets (exit 2) and backs up existing files before modification.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeForCompare } from './paths.js';
import { prepareFileBackup } from './backup.js';

export function runBackupHook({ input, rootDir, undoDir }) {
  const filePath = input?.tool_input?.file_path;
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return { allow: false, reason: 'Missing tool_input.file_path' };
  }
  const result = prepareFileBackup({ filePath, rootDir, undoDir });
  return result.allow ? { allow: true } : { allow: false, reason: result.reason };
}

async function runCli() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stderr.write('Blocked: invalid hook JSON input\n');
    process.exit(2);
  }
  const result = runBackupHook({
    input,
    rootDir: process.env.WD_EDIT_ROOT,
    undoDir: process.env.WD_UNDO_DIR,
  });
  if (!result.allow) {
    process.stderr.write(`Blocked: ${result.reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return normalizeForCompare(realpathSync.native(resolve(process.argv[1])))
      === normalizeForCompare(realpathSync.native(fileURLToPath(import.meta.url)));
  } catch {
    return normalizeForCompare(resolve(process.argv[1]))
      === normalizeForCompare(fileURLToPath(import.meta.url));
  }
}

if (isMainModule()) {
  runCli().catch((err) => {
    process.stderr.write(`Blocked: ${err?.message || 'hook error'}\n`);
    process.exit(2);
  });
}
