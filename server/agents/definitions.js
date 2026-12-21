// Agent definition files (.claude/agents/*.md): read and change their model, tools and skills.
import { readdir, readFile, writeFile, copyFile, constants } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ValidationError } from '../schedule.js';

export const MODELS = ['inherit', 'opus', 'sonnet', 'haiku', 'fable'];
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;

export function parseDefinition(text) {
  const match = FRONTMATTER.exec(text);
  if (!match) return null;
  const fields = {};
  let last = null;
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^(\w+):\s*(.*)$/.exec(line);
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (field) {
      [, last] = field;
      fields[last] = field[2].replace(/^["']|["']$/g, '').trim();
    } else if (item && last) {
      // A list written one item per line.
      fields[last] = [fields[last], item[1]].filter(Boolean).join(',');
    }
  }
  if (!fields.name) return null;
  const list = (value) => (value ?? '').replace(/^\[|\]$/g, '').split(',').map((part) => part.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  return {
    name: fields.name,
    description: fields.description ?? '',
    tools: list(fields.tools),
    skills: list(fields.skills),
    model: fields.model || 'inherit',
  };
}

export function withModel(text, model) {
  if (!MODELS.includes(model)) throw new ValidationError(`Unknown model: ${model}`);
  const match = FRONTMATTER.exec(text);
  if (!match) throw new ValidationError('This agent file has no frontmatter');
  const eol = match[0].includes('\r\n') ? '\r\n' : '\n';
  const head = /^model:.*$/m.test(match[0])
    ? match[0].replace(/^model:[^\r\n]*/m, `model: ${model}`)
    : match[0].replace(/---$/, `model: ${model}${eol}---`);
  return head + text.slice(match[0].length);
}

const ITEM = /^[\w:.*()\/ -]{1,120}$/;

/** Replaces one frontmatter list. An empty list removes the field, which for tools means "all of them". */
function withList(block, key, items, eol) {
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));
  const next = items.length ? [`${key}: ${items.join(', ')}`] : [];
  if (at < 0) {
    lines.splice(-1, 0, ...next);
    return lines.join(eol);
  }
  let end = at + 1;
  while (end < lines.length - 1 && /^\s+\S/.test(lines[end])) end += 1;
  lines.splice(at, end - at, ...next);
  return lines.join(eol);
}

export function withSetup(text, { tools, skills }) {
  const match = FRONTMATTER.exec(text);
  if (!match) throw new ValidationError('This agent file has no frontmatter');
  for (const list of [tools, skills]) {
    if (!Array.isArray(list) || list.length > 100 || !list.every((item) => typeof item === 'string' && ITEM.test(item))) {
      throw new ValidationError('Tools and skills must be lists of names');
    }
  }
  const eol = match[0].includes('\r\n') ? '\r\n' : '\n';
  return withList(withList(match[0], 'tools', tools, eol), 'skills', skills, eol) + text.slice(match[0].length);
}

/** Looks in the folder's own agents and in every folder above it, then in the user's. */
export async function findDefinition(home, folder, name) {
  const dirs = [];
  for (let dir = folder; dir && dirname(dir) !== dir; dir = dirname(dir)) dirs.push(join(dir, '.claude', 'agents'));
  dirs.push(join(home, 'agents'));
  for (const dir of dirs) {
    const found = (await loadDefinitions(dir)).find((item) => item.name === name);
    if (found) return found;
  }
  return null;
}

/** Antigravity agent folders: plugins, user config, and project .agent/.gemini folders (furthest first). */
export async function antigravityAgentDirs(geminiConfig, folder = '') {
  const dirs = [];
  if (geminiConfig) {
    const pluginsDir = join(geminiConfig, 'plugins');
    const plugins = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
    for (const plugin of plugins.filter((entry) => entry.isDirectory())) {
      dirs.push(join(pluginsDir, plugin.name, 'agents'));
    }
    dirs.push(join(geminiConfig, 'agents'));
  }
  const above = [];
  for (let dir = folder; dir && dirname(dir) !== dir; dir = dirname(dir)) {
    above.unshift(join(dir, '.gemini', 'agents'), join(dir, '.agent', 'agents'));
  }
  return [...dirs, ...above];
}

export async function loadDefinitions(dir) {
  const names = await readdir(dir).catch(() => []);
  const found = await Promise.all(names.filter((name) => name.endsWith('.md')).map(async (name) => {
    const file = join(dir, name);
    const parsed = parseDefinition(await readFile(file, 'utf8').catch(() => ''));
    return parsed ? { ...parsed, file } : null;
  }));
  return found.filter(Boolean);
}

async function rewrite(file, change) {
  const next = change(await readFile(file, 'utf8'));
  // Keep the first original next to the file so a change can always be undone.
  await copyFile(file, `${file}.bak`, constants.COPYFILE_EXCL).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await writeFile(file, next, 'utf8');
}

export const writeModel = (file, model) => rewrite(file, (text) => withModel(text, model));
export const writeSetup = (file, setup) => rewrite(file, (text) => withSetup(text, setup));
