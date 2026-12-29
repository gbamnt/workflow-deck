// Who reports to whom among the agent definitions, guessed from their names and descriptions.
// Also manages team editing (with backups & undo) and resolving teams for Claude runs.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadDefinitions, parseBody } from './definitions.js';
import {
  createAgentFileManager,
  isPluginPath,
  resolveAgentsDir,
  validateAgentName,
  validateTeamPrefix,
} from './team-store.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';

const TEAM_SIZE = 3;
const CHIEF = /^\s*(chefe|líder|diretor geral|gerente do projeto|produtor executivo|editor-chefe|presidente)(?![\p{L}-])/iu;
const SUB_LEAD = /^\s*(líder|presidente)(?![\p{L}-])/iu;
const WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/].*$/;

const prefixOf = (name) => (name.includes('-') ? name.slice(0, name.indexOf('-')) : '');
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text, name) => new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(text);
const byName = (a, b) => a.name.localeCompare(b.name);
const flattenNodes = (nodes) => nodes.flatMap((node) => [node, ...flattenNodes(node.reports)]);

function groupByPrefix(definitions, chosen = {}) {
  const groups = new Map();
  for (const item of definitions) {
    const prefix = prefixOf(item.name);
    groups.set(prefix, [...(groups.get(prefix) ?? []), item]);
  }
  return new Map([...groups].filter(([prefix, members]) => {
    if (!prefix) return false;
    if (members.length >= TEAM_SIZE) return true;
    if (members.length < 2) return false;
    if (members.some((item) => CHIEF.test(item.description))) return true;
    const memberNames = new Set(members.map((item) => item.name));
    return members.some((item) => memberNames.has(chosen[item.name]));
  }));
}

/** The boss each member of one team most likely has. */
function guessTeam(members) {
  const chiefs = members.filter((item) => CHIEF.test(item.description));
  const main = chiefs.find((item) => !SUB_LEAD.test(item.description));
  const subLeads = chiefs.filter((item) => SUB_LEAD.test(item.description));

  const leadOf = (member) => subLeads.find((lead) => mentions(lead.description, member.name))
    ?? subLeads.find((lead) => lead.name.endsWith('-presidente')
      && member.name.startsWith(lead.name.slice(0, -'presidente'.length)));

  return members.map((item) => {
    if (subLeads.includes(item)) return [item.name, main?.name ?? ''];
    if (chiefs.includes(item)) return [item.name, ''];
    return [item.name, (leadOf(item) ?? main)?.name ?? ''];
  });
}

const closesLoop = (bosses, name, boss) => {
  const seen = new Set([name]);
  for (let at = boss; at; at = bosses.get(at)) {
    if (seen.has(at)) return true;
    seen.add(at);
  }
  return false;
};

/** The guess with the person's choices applied. A choice that no longer makes sense is left out. */
function resolveBosses(definitions, groups, chosen) {
  const guess = new Map(definitions.map((item) => [item.name, '']));
  for (const members of groups.values()) {
    for (const [name, boss] of guessTeam(members)) guess.set(name, boss);
  }
  const usable = Object.entries(chosen).filter(([name, boss]) => guess.has(name) && (boss === '' || guess.has(boss)));
  const bosses = new Map(guess);
  for (const [name] of usable) bosses.set(name, '');
  const custom = new Set();
  for (const [name, boss] of usable) {
    if (closesLoop(bosses, name, boss)) continue;
    bosses.set(name, boss);
    custom.add(name);
  }
  for (const [name] of usable) {
    if (!custom.has(name) && !closesLoop(bosses, name, guess.get(name))) bosses.set(name, guess.get(name));
  }
  return { bosses, custom };
}

/** The longest start, cut at hyphens, that every name of a team shares. */
function labelOf(names) {
  const parts = names.map((name) => name.split('-').slice(0, -1));
  const differs = parts[0].findIndex((part, i) => parts.some((other) => other[i] !== part));
  return parts[0].slice(0, differs < 0 ? parts[0].length : differs).join('-');
}

function chiefOfTeam(roots) {
  if (!roots.length) return '';
  const lead = roots.find((root) => CHIEF.test(root.description) && !SUB_LEAD.test(root.description))
    ?? roots.find((root) => root.reports.length > 0)
    ?? roots.find((root) => CHIEF.test(root.description));
  return lead?.name ?? '';
}

/**
 * @param {Array<{ name: string, description: string, model: string, scope?: string, readOnly?: boolean }>} definitions
 * @param {Record<string, string>} [chosen] agent name to boss name; an empty string means no boss
 */
export function buildTeams(definitions, chosen = {}) {
  const groups = groupByPrefix(definitions, chosen);
  const { bosses, custom } = resolveBosses(definitions, groups, chosen);
  const node = (item) => ({
    name: item.name,
    description: item.description,
    model: item.model,
    boss: bosses.get(item.name),
    custom: custom.has(item.name),
    scope: item.scope ?? 'user',
    readOnly: Boolean(item.readOnly),
    reports: definitions.filter((other) => bosses.get(other.name) === item.name).sort(byName).map(node),
  });

  const teams = new Map();
  for (const root of definitions.filter((item) => !bosses.get(item.name)).sort(byName)) {
    const id = groups.has(prefixOf(root.name)) ? prefixOf(root.name) : '';
    teams.set(id, [...(teams.get(id) ?? []), node(root)]);
  }

  // Loose agents go last.
  const ids = [...teams.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b));
  return {
    teams: ids.map((id) => {
      const roots = teams.get(id);
      const chief = id ? chiefOfTeam(roots) : '';
      return {
        id,
        label: id ? labelOf(groups.get(id).map((item) => item.name)) : '',
        hasChief: Boolean(id) && (groups.get(id).some((item) => CHIEF.test(item.description)) || Boolean(chief)),
        chief,
        roots,
      };
    }),
  };
}

/** `.claude/agents` of a folder and of everything above it, furthest first. The home folder is the user scope. */
function projectDirs(folder) {
  const dirs = [];
  for (let dir = folder; dir && dirname(dir) !== dir && dir !== homedir(); dir = dirname(dir)) {
    dirs.unshift(join(dir, '.claude', 'agents'));
  }
  return dirs;
}

async function pluginAgentDirs(home, geminiConfig) {
  const dirs = [];
  if (home) {
    try {
      const installed = JSON.parse(await readFile(join(home, 'plugins', 'installed_plugins.json'), 'utf8'));
      const settings = JSON.parse(await readFile(join(home, 'settings.json'), 'utf8').catch(() => '{}'));
      const enabled = settings?.enabledPlugins ?? {};
      for (const [key, versions] of Object.entries(installed?.plugins ?? {})) {
        if (enabled[key] === false) continue;
        const installPath = Array.isArray(versions) ? versions.at(-1)?.installPath : '';
        if (installPath) dirs.push(join(installPath, 'agents'));
      }
    } catch { /* no plugins installed */ }
  }
  if (geminiConfig) {
    const pluginsDir = join(geminiConfig, 'plugins');
    const plugins = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
    for (const plugin of plugins.filter((entry) => entry.isDirectory())) {
      dirs.push(join(pluginsDir, plugin.name, 'agents'));
    }
  }
  return [...new Set(dirs)];
}

/** Plugin, user and project agents; on a repeated name the nearest project wins over user, and user over plugin. */
export async function collectDefinitions(home, folders, { geminiConfig = null } = {}) {
  const plugDirs = await pluginAgentDirs(home, geminiConfig);
  const userDir = join(home, 'agents');
  const projDirs = [...new Set([...folders].sort().flatMap(projectDirs))];

  const tag = async (dir, scope) => (await loadDefinitions(dir)).map((item) => {
    const plugin = scope === 'plugin' || isPluginPath(item.file, { home, geminiConfig });
    return { ...item, scope: plugin ? 'plugin' : scope, readOnly: plugin };
  });

  const groups = await Promise.all([
    ...plugDirs.map((dir) => tag(dir, 'plugin')),
    tag(userDir, 'user'),
    ...projDirs.map((dir) => tag(dir, 'project')),
  ]);
  return [...new Map(groups.flat().map((item) => [item.name, item])).values()];
}

/** Every project Claude Code has opened, so a team does not vanish when nothing ran lately. */
export async function projectFolders(configFile, seen = []) {
  let known = [];
  try {
    known = Object.keys(JSON.parse(await readFile(configFile, 'utf8')).projects ?? {});
  } catch (error) {
    // Claude Code may be rewriting the file; the folders of recent sessions still work.
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return [...new Set([...known, ...seen].map((folder) => folder.replace(WORKTREE, '')))].sort();
}

function combinePrefixedName(prefix, rawSuffix) {
  const suffix = String(rawSuffix ?? '').trim();
  const full = suffix.startsWith(`${prefix}-`) ? suffix : `${prefix}-${suffix}`;
  return validateAgentName(full);
}

function diffChosen(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const diff = {};
  for (const key of keys) {
    if (before[key] !== after[key]) {
      diff[key] = Object.prototype.hasOwnProperty.call(before, key) ? before[key] : null;
    }
  }
  return diff;
}

function applyChosenDiff(current, diff) {
  const next = { ...current };
  for (const [key, prevVal] of Object.entries(diff)) {
    if (prevVal === null) delete next[key];
    else next[key] = prevVal;
  }
  return next;
}

/**
 * @param {{ home?: string, folders?: () => Promise<string[]>, file?: string | null, load?: () => Promise<object[]>, backupDir?: string | null, demo?: boolean, geminiConfig?: string | null }} options
 * Without a file the choices are only kept in memory.
 */
export function createTeamService({
  home,
  folders = async () => [],
  file = null,
  load,
  backupDir = join(homedir(), '.workflow-deck', 'agent-backups'),
  demo = false,
  geminiConfig = null,
}) {
  const fileManager = createAgentFileManager({ home, geminiConfig: geminiConfig ?? '', backupDir: demo ? null : backupDir, demo });
  let memory = {};
  let demoDefs = null;

  async function definitions(extraFolders = []) {
    if (demo) {
      if (!demoDefs) {
        const initial = load ? await load() : [];
        demoDefs = initial.map((item) => ({
          tools: ['Read', 'Grep', 'Glob'],
          body: '',
          scope: 'user',
          readOnly: false,
          ...item,
        }));
      }
      return demoDefs.map((item) => ({ ...item }));
    }
    if (load) return load();
    const known = await folders();
    const allFolders = extraFolders.length ? [...new Set([...known, ...extraFolders])] : known;
    return collectDefinitions(home, allFolders, { geminiConfig });
  }

  async function chosen() {
    if (!file || demo) return memory;
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      return Object.fromEntries(Object.entries(saved ?? {}).filter(([, boss]) => typeof boss === 'string'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw new Error(`Could not read ${file}: ${error.message}`);
    }
  }

  async function save(next) {
    if (!file || demo) {
      memory = next;
      return;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  }

  async function readBody(def) {
    if (typeof def.body === 'string') return def.body;
    if (!def.file) return '';
    return parseBody(await readFile(def.file, 'utf8'));
  }

  async function snapshot() {
    const [all, current, knownFolders] = await Promise.all([
      definitions(),
      chosen(),
      demo ? Promise.resolve(['demo']) : folders().catch(() => []),
    ]);
    return {
      ...buildTeams(all, current),
      canUndo: fileManager.canUndo(),
      demo: Boolean(demo),
      folders: knownFolders,
    };
  }

  return {
    snapshot,

    /** Runnable teams summary (with a chief and at least 1 other member) for the Chat assistant selector. */
    async runnableTeams(folder = '') {
      const extra = folder ? [folder] : [];
      const [all, current] = await Promise.all([definitions(extra), chosen()]);
      const { teams } = buildTeams(all, current);
      const byNameMap = new Map(all.map((item) => [item.name, item]));
      return teams
        .filter((team) => team.id && team.chief && flattenNodes(team.roots).length >= 2)
        .map((team) => ({
          id: team.id,
          label: team.label,
          chief: team.chief,
          description: String(byNameMap.get(team.chief)?.description ?? '').slice(0, 180),
          memberCount: flattenNodes(team.roots).length,
        }));
    },

    /** Resolves a team's chief and members with full descriptions, models and instructions for Claude execution. */
    async resolveTeam(teamId, folder = '') {
      const id = String(teamId ?? '').trim();
      const extra = folder ? [folder] : [];
      const [all, current] = await Promise.all([definitions(extra), chosen()]);
      const { teams } = buildTeams(all, current);
      const team = teams.find((item) => item.id === id);
      if (!team || !team.id) throw new NotFoundError('Team not found', 'team_not_found');
      if (!team.chief) throw new ValidationError('This team has no chief yet', 'team_no_chief');
      const byId = new Map(all.map((item) => [item.name, item]));
      const flat = flattenNodes(team.roots);
      const chiefDef = byId.get(team.chief);
      if (!chiefDef) throw new NotFoundError('Team chief not found', 'team_no_chief');
      const memberDefs = flat
        .filter((node) => node.name !== team.chief)
        .map((node) => byId.get(node.name))
        .filter(Boolean);
      if (!memberDefs.length) throw new ValidationError('A team needs at least one member besides the chief', 'team_no_members');

      const [chiefBody, members] = await Promise.all([
        readBody(chiefDef),
        Promise.all(memberDefs.map(async (item) => ({
          name: item.name,
          description: item.description || item.name,
          model: item.model || 'inherit',
          body: await readBody(item),
        }))),
      ]);
      return {
        id: team.id,
        label: team.label,
        chief: {
          name: chiefDef.name,
          description: chiefDef.description || chiefDef.name,
          model: chiefDef.model || 'inherit',
          body: chiefBody,
          file: chiefDef.file,
        },
        members,
      };
    },

    async getMember(name) {
      const all = await definitions();
      const def = all.find((item) => item.name === name);
      if (!def) throw new NotFoundError('Agent not found', 'agent_not_found');
      return {
        name: def.name,
        description: def.description,
        model: def.model || 'inherit',
        tools: def.tools ?? [],
        body: await readBody(def),
        scope: def.scope ?? 'user',
        readOnly: Boolean(def.readOnly),
      };
    },

    /** `boss` is an agent name, an empty string for none, or null to go back to the guess. */
    async setBoss(name, boss) {
      const all = await definitions();
      const names = new Set(all.map((item) => item.name));
      if (!names.has(name)) throw new NotFoundError('Agent not found', 'agent_not_found');
      const current = await chosen();
      const others = Object.fromEntries(Object.entries(current).filter(([key]) => key !== name));
      if (boss === null) return save(others);
      if (typeof boss !== 'string') throw new ValidationError('The boss must be an agent name', 'team_invalid_boss');
      if (boss && !names.has(boss)) throw new NotFoundError('Boss not found', 'team_boss_not_found');
      const { bosses } = resolveBosses(all, groupByPrefix(all, others), others);
      if (boss && closesLoop(bosses, name, boss)) throw new ValidationError('That would close a loop: the boss already reports to this agent', 'team_loop');
      return save({ ...others, [name]: boss });
    },

    /** Sets `chiefName` as the leader of `teamId` by updating reporting relationships in `team.json`. */
    async setChief(teamId, chiefName) {
      const [all, current] = await Promise.all([definitions(), chosen()]);
      const { teams } = buildTeams(all, current);
      const team = teams.find((item) => item.id === teamId);
      if (!team || !team.id) throw new NotFoundError('Team not found', 'team_not_found');
      const flat = flattenNodes(team.roots);
      if (!flat.some((node) => node.name === chiefName)) {
        throw new NotFoundError('Agent not found in this team', 'agent_not_found');
      }
      const next = { ...current, [chiefName]: '' };
      const oldChief = team.chief;
      for (const node of flat) {
        if (node.name === chiefName) continue;
        if (!node.boss || node.boss === oldChief || node.name === oldChief) {
          next[node.name] = chiefName;
        }
      }
      await save(next);
      return snapshot();
    },

    async createTeam({ prefix, scope = 'user', folder = '', chief, members = [] } = {}) {
      const cleanPrefix = validateTeamPrefix(prefix);
      if (!chief || typeof chief !== 'object') {
        throw new ValidationError('A team needs a chief', 'team_no_chief');
      }
      if (!Array.isArray(members) || members.length < 1) {
        throw new ValidationError('A team needs at least one member besides the chief', 'team_members_required');
      }
      const chiefName = combinePrefixedName(cleanPrefix, chief.suffix || chief.name || 'chefe');
      const items = [
        {
          name: chiefName,
          description: chief.description || `Chefe da equipe ${cleanPrefix}`,
          model: chief.model || 'inherit',
          body: chief.body ?? '',
        },
        ...members.map((member) => ({
          name: combinePrefixedName(cleanPrefix, member.suffix || member.name),
          description: member.description ?? '',
          model: member.model || 'inherit',
          body: member.body ?? '',
        })),
      ];

      const all = await definitions(folder ? [folder] : []);
      const existing = new Set(all.map((item) => item.name));
      for (const item of items) {
        if (existing.has(item.name)) {
          throw new ConflictError(`Agent "${item.name}" already exists`, 'agent_already_exists');
        }
      }

      const agentsDir = demo ? '' : resolveAgentsDir({ home, scope, folder });
      const prevChosen = await chosen();
      const nextChosen = { ...prevChosen, [chiefName]: '' };
      for (const item of items.slice(1)) {
        nextChosen[item.name] = chiefName;
      }
      const chosenDiff = diffChosen(prevChosen, nextChosen);
      const created = await fileManager.createAgents({ agentsDir, items, kind: 'create_team', chosenDiff });
      if (demo) {
        demoDefs.push(...created);
      }
      await save(nextChosen);
      return snapshot();
    },

    async addMember({ teamId = '', scope = 'user', folder = '', name, suffix = '', description = '', model = 'inherit', body = '', boss = '' } = {}) {
      const cleanPrefix = teamId ? validateTeamPrefix(teamId) : '';
      const fullName = cleanPrefix ? combinePrefixedName(cleanPrefix, name || suffix) : validateAgentName(name);
      const all = await definitions(folder ? [folder] : []);
      if (all.some((item) => item.name === fullName)) {
        throw new ConflictError(`Agent "${fullName}" already exists`, 'agent_already_exists');
      }
      const agentsDir = demo ? '' : resolveAgentsDir({ home, scope, folder });
      const prevChosen = await chosen();
      let targetBoss = String(boss ?? '').trim();
      if (!targetBoss && cleanPrefix) {
        const { teams } = buildTeams(all, prevChosen);
        targetBoss = teams.find((item) => item.id === cleanPrefix)?.chief ?? '';
      }
      const nextChosen = targetBoss ? { ...prevChosen, [fullName]: targetBoss } : prevChosen;
      const chosenDiff = diffChosen(prevChosen, nextChosen);
      const [created] = await fileManager.createAgents({
        agentsDir,
        items: [{ name: fullName, description, model, body }],
        kind: 'create',
        chosenDiff,
      });
      if (demo) {
        demoDefs.push(created);
      }
      if (targetBoss) {
        await save(nextChosen);
      }
      return snapshot();
    },

    async editMember(name, { description, model, body } = {}) {
      const all = await definitions();
      const def = all.find((item) => item.name === name);
      if (!def) throw new NotFoundError('Agent not found', 'agent_not_found');
      if (def.readOnly) throw new ForbiddenError('Plugin agents are read-only', 'agent_read_only');
      const updated = await fileManager.editAgent({ definition: def, description, model, body, chosenDiff: {} });
      if (demo) {
        demoDefs = demoDefs.map((item) => (item.name === name ? updated : item));
      }
      return snapshot();
    },

    async removeMember(name) {
      const all = await definitions();
      const def = all.find((item) => item.name === name);
      if (!def) throw new NotFoundError('Agent not found', 'agent_not_found');
      if (def.readOnly) throw new ForbiddenError('Plugin agents are read-only', 'agent_read_only');
      const prevChosen = await chosen();
      const nextChosen = Object.fromEntries(
        Object.entries(prevChosen).filter(([key, val]) => key !== name && val !== name),
      );
      const chosenDiff = diffChosen(prevChosen, nextChosen);
      await fileManager.removeAgents({ definitions: [def], kind: 'remove', chosenDiff });
      if (demo) {
        demoDefs = demoDefs.filter((item) => item.name !== name);
      }
      await save(nextChosen);
      return snapshot();
    },

    async removeTeam(teamId) {
      const [all, prevChosen] = await Promise.all([definitions(), chosen()]);
      const { teams } = buildTeams(all, prevChosen);
      const team = teams.find((item) => item.id === teamId);
      if (!team || !team.id) throw new NotFoundError('Team not found', 'team_not_found');
      const memberNames = new Set(flattenNodes(team.roots).map((node) => node.name));
      const targets = all.filter((item) => memberNames.has(item.name));
      if (!targets.length) throw new NotFoundError('Team not found', 'team_not_found');
      const nextChosen = Object.fromEntries(
        Object.entries(prevChosen).filter(([key, val]) => !memberNames.has(key) && !memberNames.has(val)),
      );
      const chosenDiff = diffChosen(prevChosen, nextChosen);
      await fileManager.removeAgents({ definitions: targets, kind: 'remove_team', chosenDiff });
      if (demo) {
        demoDefs = demoDefs.filter((item) => !memberNames.has(item.name));
      }
      await save(nextChosen);
      return snapshot();
    },

    async undo() {
      const op = await fileManager.undoLast();
      if (demo) {
        if (op.kind === 'create' || op.kind === 'create_team') {
          const drop = new Set(op.createdNames ?? []);
          demoDefs = demoDefs.filter((item) => !drop.has(item.name));
        } else if (op.kind === 'edit' && op.before) {
          demoDefs = demoDefs.map((item) => (item.name === op.before.name ? op.before : item));
        } else if ((op.kind === 'remove' || op.kind === 'remove_team') && Array.isArray(op.removed)) {
          demoDefs.push(...op.removed);
        }
      }
      if (op.chosenDiff && typeof op.chosenDiff === 'object' && Object.keys(op.chosenDiff).length > 0) {
        const current = await chosen();
        await save(applyChosenDiff(current, op.chosenDiff));
      }
      return snapshot();
    },
  };
}
