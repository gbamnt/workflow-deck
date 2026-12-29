// Commands the agents run on their own: a Linux shell (bubblewrap, through WSL on Windows) that sees only the
// team folder. No other drive, no Windows programs, no network. The folder is copied first, so it can be put back.
import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { runProgram } from './commands.js';

const DISTRO = process.env.WD_WSL_DISTRO || 'Ubuntu';
const SKIPPED = new Set(['node_modules']);
const MAX_BYTES = 300 * 1024 * 1024;
const MAX_FILES = 20_000;

/** E:\work\x becomes /mnt/e/work/x. Anything that is not on a lettered drive is refused. */
export function toWslPath(folder) {
  const match = /^([a-zA-Z]):[\\/](.+)$/.exec(String(folder));
  if (!match) return null;
  return `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/').replace(/\/+$/, '')}`;
}

export function sandboxArgs(folder, command) {
  return [
    '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--setenv', 'PATH', '/usr/bin:/bin', '--setenv', 'HOME', '/tmp',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    '--bind', folder, '/work', '--chdir', '/work',
    '--', 'timeout', '110', 'bash', '-c', command,
  ];
}

export function runSandboxed(command, cwd, options = {}) {
  if (process.platform !== 'win32') return runProgram('bwrap', sandboxArgs(cwd, command), cwd, options);
  const folder = toWslPath(cwd);
  if (!folder) return Promise.resolve({ code: -1, output: 'This folder cannot be confined, so the command did not run' });
  return runProgram('wsl.exe', ['-d', DISTRO, '--exec', 'bwrap', ...sandboxArgs(folder, command)], cwd, options);
}

// Not fs.cpSync: on Windows it takes the whole process down when a path has an accented letter.
/** Every plain file under `root`, as a path relative to it. Links and node_modules are left out. */
function* filesIn(root, relative = '') {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    if (SKIPPED.has(entry.name)) continue;
    const path = join(relative, entry.name);
    if (entry.isDirectory()) yield* filesIn(root, path);
    else if (entry.isFile()) yield path;
  }
}

/** Makes each step down to the file a real folder, so nothing is written through a link a command left behind. */
function clearWayTo(root, path) {
  const parts = path.split(sep);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const found = lstatSync(current, { throwIfNoEntry: false });
    const last = index === parts.length - 1;
    if (found && (found.isSymbolicLink() || found.isDirectory() === last)) rmSync(current, { recursive: true, force: true });
    if (!last) mkdirSync(current, { recursive: true });
  }
  return current;
}

/** Copies the folder to `target`. Returns false, copying nothing, when it is too big to copy. */
export function backupFolder(folder, target) {
  const paths = [];
  let bytes = 0;
  for (const path of filesIn(folder)) {
    paths.push(path);
    bytes += lstatSync(join(folder, path)).size;
    if (paths.length > MAX_FILES || bytes > MAX_BYTES) return false;
  }
  mkdirSync(target, { recursive: true });
  for (const path of paths) copyFileSync(join(folder, path), clearWayTo(target, path));
  return true;
}

/** Brings back what was changed or deleted. Files created since then are left where they are. */
export function restoreFolder(target, folder) {
  mkdirSync(folder, { recursive: true });
  for (const path of filesIn(target)) copyFileSync(join(target, path), clearWayTo(folder, path));
}
