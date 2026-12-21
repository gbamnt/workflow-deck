// Works out which project an agent is on, even when it was started from a folder that holds many.
import { readFileSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { redact } from './activity.js';

const GENERIC = /^(src|dist|bin|lib|build|public|server|test|tests|scripts?|docs|node_modules|\..+)$/i;
const MAX_ABOUT = 150;
const MAX_DOC_BYTES = 64 * 1024;

const pathFor = (path) => (/^[a-z]:|\\/i.test(path) ? win32 : posix);

export function projectFor(cwd, files = []) {
  if (!cwd) return { name: '', dir: '', fromFiles: false };
  const path = pathFor(cwd);
  // A folder right under the drive (e.g. D:\workspace) usually gathers several projects.
  const collects = path.dirname(path.dirname(cwd)) === path.dirname(cwd);
  if (collects) {
    const seen = new Map();
    for (const file of files) {
      const relative = path.relative(cwd, file);
      // A file on another drive comes back as a full path.
      if (path.isAbsolute(relative)) continue;
      const inside = relative.split(path.sep);
      if (inside.length < 2 || inside[0] === '..' || GENERIC.test(inside[0])) continue;
      seen.set(inside[0], (seen.get(inside[0]) ?? 0) + 1);
    }
    const [top] = [...seen].sort((a, b) => b[1] - a[1]);
    if (top) return { name: top[0], dir: path.join(cwd, top[0]), fromFiles: true };
  }
  return { name: path.basename(cwd), dir: cwd, fromFiles: false };
}

const isInside = (child, parent) => child.toLowerCase().startsWith(`${parent.toLowerCase()}${pathFor(parent).sep}`);

/**
 * A project started from a subfolder of another one belongs to the outer project.
 * Folders right under the drive are left out, since they only gather projects.
 */
export function mergeNested(agents) {
  const roots = [...new Map(agents.filter((agent) => agent.projectDir).map((agent) => [agent.projectDir.toLowerCase(), agent])).values()]
    .filter(({ projectDir }) => {
      const path = pathFor(projectDir);
      return path.dirname(path.dirname(projectDir)) !== path.dirname(projectDir);
    })
    .sort((a, b) => a.projectDir.length - b.projectDir.length);
  return agents.map((agent) => {
    const outer = roots.find((root) => agent.projectDir && isInside(agent.projectDir, root.projectDir));
    return outer ? { ...agent, project: outer.project, projectDir: outer.projectDir, projectAbout: outer.projectAbout } : agent;
  });
}

function readDoc(file) {
  try {
    return statSync(file).size <= MAX_DOC_BYTES ? readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

/** One line about the project, taken from its own README or CLAUDE.md. */
export function describeProject(dir, read = readDoc) {
  if (!dir) return '';
  const path = pathFor(dir);
  for (const name of ['README.md', 'CLAUDE.md']) {
    const lines = read(path.join(dir, name)).split(/\r?\n/).map((line) => line.trim());
    const start = lines.findIndex((line) => line && !/^([#!<|`\-*>[]|\d+\.)/.test(line));
    if (start < 0) continue;
    const end = lines.findIndex((line, index) => index > start && !line);
    const text = lines.slice(start, end < 0 ? undefined : end).join(' ').replace(/[*_`]/g, '');
    return redact(text.length > MAX_ABOUT ? `${text.slice(0, MAX_ABOUT - 1)}…` : text);
  }
  return '';
}

/** The project of a scheduled task: the folder carrying its source label, above where it works. */
export function scheduledProject(folder, label = '') {
  if (!folder) return null;
  const path = pathFor(folder);
  let dir = folder;
  while (path.dirname(dir) !== dir && path.basename(dir).toLowerCase() !== label.toLowerCase()) dir = path.dirname(dir);
  const projectDir = path.dirname(dir) === dir ? folder : dir;
  return { project: path.basename(projectDir), projectDir, projectAbout: describeProject(projectDir) };
}
