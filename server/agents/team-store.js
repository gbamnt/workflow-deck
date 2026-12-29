// Safe file operations for .claude/agents/*.md: validation, symlink confinement, backups, move-on-remove and undo.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { constants, copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { assertEditableFolder, isSameOrInside, isUncPath, normalizeForCompare, resolveRealTarget } from '../chat/paths.js';
import { formatNewAgent, parseBody, parseDefinition, withMemberDetails } from './definitions.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';

export const AGENT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const TEAM_PREFIX_RE = /^[a-z0-9]{1,20}$/;
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const MAX_HISTORY = 30;

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export function validateAgentName(name) {
  const str = String(name ?? '').trim();
  if (!AGENT_NAME_RE.test(str)) {
    throw new ValidationError('Agent name must use lowercase letters, digits and hyphens (1-64 chars)', 'agent_name_invalid');
  }
  if (WIN_RESERVED.test(str)) {
    throw new ValidationError(`Reserved Windows name: ${str}`, 'agent_name_reserved');
  }
  return str;
}

export function validateTeamPrefix(prefix) {
  const str = String(prefix ?? '').trim();
  if (!TEAM_PREFIX_RE.test(str)) {
    throw new ValidationError('Team prefix must use only lowercase letters and digits (1-20 chars)', 'team_prefix_invalid');
  }
  if (WIN_RESERVED.test(str)) {
    throw new ValidationError(`Reserved Windows name: ${str}`, 'agent_name_reserved');
  }
  return str;
}

export function isPluginPath(filePath, { home = '', geminiConfig = '' } = {}) {
  const resolved = resolve(String(filePath ?? ''));
  if (home && isSameOrInside(resolved, join(home, 'plugins'))) return true;
  if (geminiConfig && isSameOrInside(resolved, join(geminiConfig, 'plugins'))) return true;
  return /[\\/]plugins[\\/]/i.test(resolved);
}

function lstatOrNull(filePath) {
  try {
    return lstatSync(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
    throw error;
  }
}

function resolveSafeHome(home) {
  if (!home || isUncPath(home)) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  const resolved = resolve(home);
  if (lstatOrNull(resolved)?.isSymbolicLink()) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  try {
    return existsSync(resolved) ? realpathSync.native(resolved) : resolveRealTarget(resolved);
  } catch {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
}

function assertNoSymlinkSegments(baseReal, segments) {
  let current = baseReal;
  for (const segment of segments) {
    current = join(current, segment);
    const info = lstatOrNull(current);
    if (!info) continue;
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
    }
  }
  const expected = join(baseReal, ...segments);
  let realDir;
  try {
    realDir = resolveRealTarget(expected);
  } catch {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  if (normalizeForCompare(realDir) !== normalizeForCompare(expected) || !isSameOrInside(realDir, baseReal)) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  return realDir;
}

function assertSafeProjectFolder(folder, { home = '' } = {}) {
  const raw = String(folder ?? '').trim();
  if (!raw || isUncPath(raw)) {
    throw new ValidationError('Choose an existing project folder', 'folder_invalid');
  }
  const resolved = resolve(raw);
  const info = lstatOrNull(resolved);
  if (info?.isSymbolicLink()) {
    throw new ForbiddenError('Unsafe project folder', 'agent_path_unsafe');
  }
  const realProject = assertEditableFolder(raw);
  if (home) {
    const realHome = resolveSafeHome(home);
    if (isSameOrInside(realProject, realHome) || isSameOrInside(realHome, realProject)) {
      throw new ValidationError('Edit mode is not allowed for this folder', 'chat_edit_folder_refused');
    }
  }
  return realProject;
}

/** Validates that `agentsDir` is an authorized user or project agents folder with no symlinks in `.claude` or `agents`. */
export function assertSafeAgentsDir(agentsDir, { home = '' } = {}) {
  if (!agentsDir || isUncPath(agentsDir)) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  const resolved = resolve(agentsDir);
  if (home) {
    const resolvedHome = resolve(home);
    const realHome = resolveSafeHome(home);
    if (
      normalizeForCompare(resolved) === normalizeForCompare(join(resolvedHome, 'agents'))
      || normalizeForCompare(resolved) === normalizeForCompare(join(realHome, 'agents'))
    ) {
      return assertNoSymlinkSegments(realHome, ['agents']);
    }
  }
  if (basename(resolved).toLowerCase() === 'agents' && basename(dirname(resolved)).toLowerCase() === '.claude') {
    const projectDir = dirname(dirname(resolved));
    const realProject = assertSafeProjectFolder(projectDir, { home });
    return assertNoSymlinkSegments(realProject, ['.claude', 'agents']);
  }
  throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
}

function assertDirNotSymlinkAndResolve(agentsDir) {
  if (!agentsDir || isUncPath(agentsDir)) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  const resolved = resolve(agentsDir);
  if (lstatOrNull(resolved)?.isSymbolicLink()) {
    throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
  }
  const parent = dirname(resolved);
  if (basename(resolved).toLowerCase() === 'agents' && basename(parent).toLowerCase() === '.claude') {
    if (lstatOrNull(parent)?.isSymbolicLink()) {
      throw new ForbiddenError('Unsafe agents directory', 'agent_path_unsafe');
    }
  }
  return resolveRealTarget(resolved);
}

function validateAgentFileName(fileName) {
  const str = String(fileName ?? '').trim();
  if (!str || basename(str) !== str || /[\\/: \0]/.test(str) || !/\.md$/i.test(str)) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  const stem = str.slice(0, -3);
  if (!stem || stem === '.' || stem === '..' || WIN_RESERVED.test(stem)) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  return str;
}

/** Resolves symlinks and ensures the target .md file sits strictly inside the authorized agents folder. */
export function resolveSafeAgentTarget(agentsDir, fileName, { home = '' } = {}) {
  const safeFile = validateAgentFileName(fileName);
  const realDir = home ? assertSafeAgentsDir(agentsDir, { home }) : assertDirNotSymlinkAndResolve(agentsDir);
  const candidate = join(realDir, safeFile);
  const info = lstatOrNull(candidate);
  if (info?.isSymbolicLink()) {
    throw new ForbiddenError('Refused to modify a symbolic link', 'agent_path_unsafe');
  }
  if (info && !info.isFile()) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  let realTarget;
  try {
    realTarget = resolveRealTarget(candidate);
  } catch {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  if (
    !isSameOrInside(realTarget, realDir)
    || normalizeForCompare(dirname(realTarget)) !== normalizeForCompare(realDir)
  ) {
    throw new ForbiddenError('Agent file resolves outside the agents directory', 'agent_path_unsafe');
  }
  return { realDir, file: realTarget };
}

/** Resolves symlinks and ensures `<name>.md` sits strictly inside the agents folder. */
export function resolveSafeAgentFile(agentsDir, name, options = {}) {
  const safeName = validateAgentName(name);
  return resolveSafeAgentTarget(agentsDir, `${safeName}.md`, options);
}

/** Validates an existing agent file path against its expected agents folder. */
export function assertSafeExistingFile(filePath, agentsDir, { home = '' } = {}) {
  if (!filePath || !agentsDir || isUncPath(filePath) || isUncPath(agentsDir)) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  const realDir = home ? assertSafeAgentsDir(agentsDir, { home }) : assertDirNotSymlinkAndResolve(agentsDir);
  const info = lstatOrNull(filePath);
  if (info?.isSymbolicLink()) {
    throw new ForbiddenError('Refused to modify a symbolic link', 'agent_path_unsafe');
  }
  if (info && !info.isFile()) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  let realTarget;
  try {
    realTarget = resolveRealTarget(resolve(filePath));
  } catch {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  if (
    !isSameOrInside(realTarget, realDir)
    || normalizeForCompare(dirname(realTarget)) !== normalizeForCompare(realDir)
  ) {
    throw new ForbiddenError('Agent file resolves outside the agents directory', 'agent_path_unsafe');
  }
  return realTarget;
}

/** Validates an agent file against plugin rules, authorized roots, and symlink confinement. */
export function assertSafeAgentPath(filePath, { home = '', geminiConfig = '' } = {}) {
  if (isPluginPath(filePath, { home, geminiConfig })) {
    throw new ForbiddenError('Plugin agents are read-only', 'agent_read_only');
  }
  if (!filePath || isUncPath(filePath)) {
    throw new ForbiddenError('Unsafe agent file path', 'agent_path_unsafe');
  }
  const dir = dirname(resolve(String(filePath)));
  const realDir = assertSafeAgentsDir(dir, { home });
  const file = assertSafeExistingFile(filePath, realDir, { home });
  return { realDir, file };
}

/** Copies an agent file into `~/.workflow-deck/agent-backups/` before modifying it. */
export async function backupAgentFile(realFile, backupDir) {
  if (!backupDir) return null;
  const opId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const dest = join(backupDir, opId, basename(realFile));
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(realFile, dest, constants.COPYFILE_EXCL);
  return dest;
}

/** Resolves the target `.claude/agents` folder for user or project scope. */
export function resolveAgentsDir({ home, scope = 'user', folder = '' }) {
  if (scope === 'project') {
    const realProject = assertSafeProjectFolder(folder, { home });
    return assertNoSymlinkSegments(realProject, ['.claude', 'agents']);
  }
  const realHome = resolveSafeHome(home);
  return assertNoSymlinkSegments(realHome, ['agents']);
}

function readHistory(backupDir) {
  if (!backupDir) return [];
  const file = join(backupDir, 'history.json');
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHistoryAtomic(backupDir, history) {
  if (!backupDir) return;
  mkdirSync(backupDir, { recursive: true });
  const file = join(backupDir, 'history.json');
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(history.slice(-MAX_HISTORY), null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

async function moveToBackup(sourceFile, destFile) {
  await mkdir(dirname(destFile), { recursive: true });
  await copyFile(sourceFile, destFile, constants.COPYFILE_EXCL);
  await unlink(sourceFile);
}

export function createAgentFileManager({
  home,
  geminiConfig = '',
  backupDir = join(homedir(), '.workflow-deck', 'agent-backups'),
  demo = false,
}) {
  const demoHistory = [];

  const getHistory = () => (demo || !backupDir ? demoHistory : readHistory(backupDir));
  const peekOp = () => {
    const list = getHistory();
    return list.length ? list[list.length - 1] : null;
  };
  const pushOp = (op) => {
    if (demo || !backupDir) {
      demoHistory.push(op);
      if (demoHistory.length > MAX_HISTORY) demoHistory.shift();
      return;
    }
    const list = readHistory(backupDir);
    list.push(op);
    writeHistoryAtomic(backupDir, list);
  };
  const popOp = () => {
    if (demo || !backupDir) return demoHistory.pop() ?? null;
    const list = readHistory(backupDir);
    if (!list.length) return null;
    const op = list.pop();
    writeHistoryAtomic(backupDir, list);
    return op;
  };

  return {
    canUndo: () => getHistory().length > 0,

    async createAgents({ agentsDir, items, kind = 'create', chosenDiff = null }) {
      const prepared = [];
      const seen = new Set();
      for (const item of items) {
        const name = validateAgentName(item.name);
        if (seen.has(name)) throw new ConflictError(`Duplicate agent name: ${name}`, 'agent_already_exists');
        seen.add(name);
        const content = formatNewAgent({
          name,
          description: item.description ?? '',
          model: item.model || 'inherit',
          body: item.body ?? '',
        });
        prepared.push({ name, content });
      }

      if (demo || !backupDir) {
        pushOp({ id: randomUUID(), kind, chosenDiff, createdNames: prepared.map((item) => item.name) });
        return prepared.map((item) => ({
          ...parseDefinition(item.content),
          body: parseBody(item.content),
          scope: 'user',
          readOnly: false,
        }));
      }

      const safeDir = assertSafeAgentsDir(agentsDir, { home });
      const targets = prepared.map((item) => {
        const { realDir, file } = resolveSafeAgentFile(safeDir, item.name, { home });
        if (existsSync(file)) throw new ConflictError(`Agent "${item.name}" already exists`, 'agent_already_exists');
        return { ...item, agentsDir: realDir, file, fileName: basename(file) };
      });
      await mkdir(safeDir, { recursive: true });

      const opId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
      const written = [];
      try {
        for (const item of targets) {
          await writeFile(item.file, item.content, { encoding: 'utf8', flag: 'wx' });
          written.push({
            name: item.name,
            fileName: item.fileName,
            target: item.file,
            agentsDir: item.agentsDir,
            backup: null,
            afterHash: sha256(item.content),
          });
        }
      } catch (error) {
        for (let idx = 0; idx < written.length; idx += 1) {
          const done = written[idx];
          const rollback = join(backupDir, opId, 'rollback', `${idx}-${done.name}-${basename(done.target)}`);
          await moveToBackup(done.target, rollback).catch(() => {});
        }
        if (error?.code === 'EEXIST') throw new ConflictError('Agent already exists', 'agent_already_exists');
        throw error;
      }

      pushOp({ id: opId, kind, chosenDiff, files: written });
      return targets.map((item) => ({
        ...parseDefinition(item.content),
        body: parseBody(item.content),
        file: item.file,
      }));
    },

    async editAgent({ definition, description, model, body, chosenDiff = null }) {
      if (definition.readOnly || isPluginPath(definition.file, { home, geminiConfig })) {
        throw new ForbiddenError('Plugin agents are read-only', 'agent_read_only');
      }

      if (demo || !backupDir) {
        const before = { ...definition };
        const fakeText = formatNewAgent({
          name: definition.name,
          description: definition.description,
          model: definition.model,
          body: definition.body ?? '',
        });
        const nextText = withMemberDetails(fakeText, { description, model, body });
        const parsed = parseDefinition(nextText);
        pushOp({ id: randomUUID(), kind: 'edit', chosenDiff, before });
        return { ...definition, description: parsed.description, model: parsed.model, body: parseBody(nextText) };
      }

      const { realDir, file: realFile } = assertSafeAgentPath(definition.file, { home, geminiConfig });
      const original = await readFile(realFile, 'utf8');
      const updated = withMemberDetails(original, { description, model, body });

      const opId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
      const backupFile = join(backupDir, opId, `0-${definition.name}-${basename(realFile)}`);
      await mkdir(dirname(backupFile), { recursive: true });
      await copyFile(realFile, backupFile, constants.COPYFILE_EXCL);
      await writeFile(realFile, updated, 'utf8');

      pushOp({
        id: opId,
        kind: 'edit',
        chosenDiff,
        files: [{
          name: definition.name,
          fileName: basename(realFile),
          target: realFile,
          agentsDir: realDir,
          backup: backupFile,
          afterHash: sha256(updated),
        }],
      });
      return { ...parseDefinition(updated), body: parseBody(updated), file: realFile };
    },

    async removeAgents({ definitions, kind = 'remove', chosenDiff = null }) {
      if (!definitions.length) throw new NotFoundError('Agent not found', 'agent_not_found');
      for (const def of definitions) {
        if (def.readOnly || isPluginPath(def.file, { home, geminiConfig })) {
          throw new ForbiddenError('Plugin agents are read-only', 'agent_read_only');
        }
      }

      if (demo || !backupDir) {
        pushOp({ id: randomUUID(), kind, chosenDiff, removed: definitions.map((item) => ({ ...item })) });
        return;
      }

      const checked = definitions.map((def) => {
        const { realDir, file: realFile } = assertSafeAgentPath(def.file, { home, geminiConfig });
        if (!existsSync(realFile)) throw new NotFoundError('Agent not found', 'agent_not_found');
        return { name: def.name, fileName: basename(realFile), target: realFile, agentsDir: realDir };
      });

      const opId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
      const moved = [];
      try {
        for (let index = 0; index < checked.length; index += 1) {
          const item = checked[index];
          const backupFile = join(backupDir, opId, `${index}-${item.name}-${basename(item.target)}`);
          await moveToBackup(item.target, backupFile);
          moved.push({ ...item, backup: backupFile });
        }
      } catch (error) {
        if (moved.length) {
          pushOp({ id: opId, kind, chosenDiff: null, files: moved });
        }
        throw error;
      }
      pushOp({ id: opId, kind, chosenDiff, files: moved });
    },

    async undoLast() {
      const op = peekOp();
      if (!op) throw new NotFoundError('Nothing to undo', 'team_undo_empty');

      if (demo || !backupDir) {
        popOp();
        return op;
      }

      if (op.kind === 'create' || op.kind === 'create_team') {
        const plan = [];
        for (let index = 0; index < (op.files ?? []).length; index += 1) {
          const item = op.files[index];
          const safeDir = assertSafeAgentsDir(item.agentsDir, { home });
          const fileName = item.fileName || basename(item.target);
          const { file: safeTarget } = resolveSafeAgentTarget(safeDir, fileName, { home });
          if (!existsSync(safeTarget)) continue;
          const realFile = assertSafeExistingFile(safeTarget, safeDir, { home });
          if (item.afterHash) {
            const current = await readFile(realFile, 'utf8');
            if (sha256(current) !== item.afterHash) {
              throw new ConflictError(`Agent "${item.name}" was modified after it was created`, 'team_undo_conflict');
            }
          }
          plan.push({ index, item, realFile });
        }
        for (const { index, item, realFile } of plan) {
          const archive = join(backupDir, op.id, 'undone', `${index}-${item.name}-${basename(realFile)}`);
          await moveToBackup(realFile, archive);
        }
        popOp();
        return op;
      }

      const plan = [];
      for (let index = 0; index < (op.files ?? []).length; index += 1) {
        const item = op.files[index];
        const safeDir = assertSafeAgentsDir(item.agentsDir, { home });
        const fileName = item.fileName || basename(item.target);
        const { file: safeTarget } = resolveSafeAgentTarget(safeDir, fileName, { home });
        if (!item.backup || !existsSync(item.backup)) {
          throw new NotFoundError('Backup file not found', 'team_undo_empty');
        }
        if ((op.kind === 'remove' || op.kind === 'remove_team') && existsSync(safeTarget)) {
          throw new ConflictError(`Agent "${item.name}" already exists`, 'agent_already_exists');
        }
        if (op.kind === 'edit' && existsSync(safeTarget)) {
          assertSafeExistingFile(safeTarget, safeDir, { home });
          if (item.afterHash) {
            const current = await readFile(safeTarget, 'utf8');
            if (sha256(current) !== item.afterHash) {
              throw new ConflictError(`Agent "${item.name}" was modified after the last change`, 'team_undo_conflict');
            }
          }
        }
        plan.push({ index, item, safeDir, safeTarget });
      }

      const preUndoTag = randomUUID().slice(0, 8);
      for (const { index, item, safeDir, safeTarget } of plan) {
        await mkdir(safeDir, { recursive: true });
        if (op.kind === 'edit' && existsSync(safeTarget)) {
          const preUndo = join(backupDir, op.id, `pre-undo-${preUndoTag}`, `${index}-${item.name}-${basename(safeTarget)}`);
          await mkdir(dirname(preUndo), { recursive: true });
          await copyFile(safeTarget, preUndo, constants.COPYFILE_EXCL);
        }
        await copyFile(item.backup, safeTarget);
      }
      popOp();
      return op;
    },

    home,
  };
}
