// A project is a name and the folders that belong to it. Chats and teams of a project work only inside them.
// The check is made here, on the server, so a request cannot point a project's chat somewhere else.
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { parse, resolve } from 'node:path';
import { isSameOrInside, isUncPath, normalizeForCompare, resolveRealTarget } from '../chat/paths.js';
import { NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';

const MAX_FOLDERS = 8;

function realFolder(folder, home) {
  const raw = String(folder ?? '').trim();
  const refuse = () => new ValidationError(`Not a project folder: ${raw}`, 'project_folder_invalid', { folder: raw });
  if (!raw || isUncPath(raw)) throw refuse();
  let real;
  try {
    real = resolveRealTarget(raw);
    if (!statSync(real).isDirectory()) throw refuse();
  } catch {
    throw refuse();
  }
  // A whole drive or the home folder would put everything inside the project.
  if (real === parse(real).root || normalizeForCompare(real) === normalizeForCompare(resolve(home))) throw refuse();
  return real;
}

export function createProjectService({ store, onChange = () => {}, home = homedir() }) {
  const now = () => new Date().toISOString();

  function clean({ name, folders }) {
    const title = String(name ?? '').trim().slice(0, 60);
    if (!title) throw new ValidationError('Give the project a name', 'project_name_required');
    const list = Array.isArray(folders) ? folders : [];
    if (!list.length || list.length > MAX_FOLDERS) {
      throw new ValidationError(`Add 1 to ${MAX_FOLDERS} folders`, 'project_folders_required', { max: MAX_FOLDERS });
    }
    return { name: title, folders: [...new Set(list.map((folder) => realFolder(folder, home)))] };
  }

  const get = (id) => {
    try {
      return store.get(id);
    } catch {
      throw new NotFoundError('That project no longer exists', 'project_not_found');
    }
  };

  return {
    list: () => ({ projects: store.list().map(({ id, name, folders }) => ({ id, name, folders })).sort((a, b) => a.name.localeCompare(b.name)) }),
    get,
    create(input = {}) {
      const saved = store.save({ id: randomUUID(), ...clean(input), createdAt: now(), updatedAt: now() });
      onChange();
      return saved;
    },
    update(id, input = {}) {
      const current = get(id);
      const saved = store.save({ ...current, ...clean({ ...current, ...input }), updatedAt: now() });
      onChange();
      return saved;
    },
    remove(id) {
      get(id);
      store.remove(id);
      onChange();
    },
    /** The folder a chat of this project works in: the one asked for, if it belongs to it, else its first one. */
    folderFor(id, folder) {
      const project = get(id);
      const asked = String(folder ?? '').trim();
      if (!asked) return project.folders[0];
      let real = '';
      try { real = isUncPath(asked) ? '' : resolveRealTarget(asked); } catch { real = ''; }
      if (!real || !project.folders.some((base) => isSameOrInside(real, base))) {
        throw new ValidationError(`That folder is not part of the project "${project.name}"`, 'project_folder_outside', { project: project.name });
      }
      return real;
    },
    /** What a run is told about its project, and which other folders it may read. */
    scope(id, folder) {
      const project = get(id);
      return { name: project.name, folders: project.folders, extra: project.folders.filter((item) => !isSameOrInside(folder, item)) };
    },
  };
}

export function scopeInstructions({ name, folders }) {
  return [
    `This conversation belongs to the project "${name}". Its folders:`,
    ...folders.map((folder) => `- ${folder}`),
    'Work only on this project: do not read or act on anything outside these folders, and say so if a request needs that.',
  ].join('\n');
}
