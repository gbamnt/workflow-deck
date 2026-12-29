// Agent definition files (.claude/agents/*.md): read and change their model, tools and skills.
import { readdir, readFile, writeFile, copyFile, constants } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ForbiddenError } from '../errors.js';
import { ValidationError } from '../schedule.js';

export const MODELS = ['inherit', 'opus', 'sonnet', 'haiku', 'fable'];
export const DEFAULT_NEW_AGENT_TOOLS = ['Read', 'Grep', 'Glob'];
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---/;
const FORBIDDEN_LINE_BREAK = /[\r\n\u0085\u2028\u2029\0]/;
const YAML_NEEDS_QUOTES = /^[\s"'`[{>|*&!%@?:-]|[:#]\s|[:\s]$|---/;
const MAX_DESCRIPTION = 500;
const MAX_BODY = 20_000;

export function parseBody(text) {
  return String(text ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

export function validateFrontmatterValue(value) {
  const str = String(value ?? '');
  if (FORBIDDEN_LINE_BREAK.test(str)) {
    throw new ValidationError('Frontmatter values cannot contain line breaks', 'agent_frontmatter_multiline');
  }
  return str.trim();
}

export function formatFrontmatterScalar(value) {
  const clean = validateFrontmatterValue(value);
  if (!clean) return '""';
  return YAML_NEEDS_QUOTES.test(clean) ? JSON.stringify(clean) : clean;
}

export function formatNewAgent({ name, description = '', model = 'inherit', body = '' }) {
  const cleanName = validateFrontmatterValue(name);
  const cleanDesc = validateFrontmatterValue(description);
  const cleanModel = validateFrontmatterValue(model || 'inherit');
  if (cleanDesc.length > MAX_DESCRIPTION) {
    throw new ValidationError(`Description can have at most ${MAX_DESCRIPTION} characters`, 'agent_description_too_long', { max: MAX_DESCRIPTION });
  }
  if (!MODELS.includes(cleanModel)) throw new ValidationError(`Unknown model: ${cleanModel}`, 'model_unknown');
  const cleanBody = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (cleanBody.length > MAX_BODY) {
    throw new ValidationError(`Instructions can have at most ${MAX_BODY} characters`, 'agent_body_too_long', { max: MAX_BODY });
  }
  const lines = [
    '---',
    `name: ${cleanName}`,
    `description: ${formatFrontmatterScalar(cleanDesc)}`,
    `tools: ${DEFAULT_NEW_AGENT_TOOLS.join(', ')}`,
    `model: ${cleanModel}`,
    '---',
    '',
    cleanBody,
    '',
  ];
  return lines.join('\n');
}

/** Finds the end line index (exclusive) of a frontmatter field, including indented continuations across blank lines. */
function fieldSpanEnd(lines, at) {
  let end = at + 1;
  while (end < lines.length - 1) {
    if (/^\s+\S/.test(lines[end])) {
      end += 1;
      continue;
    }
    if (/^\s*$/.test(lines[end])) {
      let look = end + 1;
      while (look < lines.length - 1 && /^\s*$/.test(lines[look])) look += 1;
      if (look < lines.length - 1 && /^\s+\S/.test(lines[look])) {
        end = look + 1;
        continue;
      }
    }
    break;
  }
  return end;
}

/** Replaces a single-line frontmatter field (including any indented continuation lines) while keeping all other fields intact. */
function withScalarField(block, key, formattedValue, eol) {
  const lines = block.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith(`${key}:`));
  const nextLine = `${key}: ${formattedValue}`;
  if (at < 0) {
    lines.splice(-1, 0, nextLine);
    return lines.join(eol);
  }
  const end = fieldSpanEnd(lines, at);
  lines.splice(at, end - at, nextLine);
  return lines.join(eol);
}

/** Edits description, model and body while preserving unknown frontmatter fields and leaving `tools` untouched. */
export function withMemberDetails(text, { description, model, body }) {
  const match = FRONTMATTER.exec(text);
  if (!match) throw new ValidationError('This agent file has no frontmatter', 'agent_file_invalid');
  const eol = match[0].includes('\r\n') ? '\r\n' : '\n';
  let head = match[0];

  if (description !== undefined) {
    const cleanDesc = validateFrontmatterValue(description);
    if (cleanDesc.length > MAX_DESCRIPTION) {
      throw new ValidationError(`Description can have at most ${MAX_DESCRIPTION} characters`, 'agent_description_too_long', { max: MAX_DESCRIPTION });
    }
    head = withScalarField(head, 'description', formatFrontmatterScalar(cleanDesc), eol);
  }

  if (model !== undefined) {
    const cleanModel = validateFrontmatterValue(model || 'inherit');
    if (!MODELS.includes(cleanModel)) throw new ValidationError(`Unknown model: ${cleanModel}`, 'model_unknown');
    head = withScalarField(head, 'model', cleanModel, eol);
  }

  if (body === undefined) {
    return head + text.slice(match[0].length);
  }

  const cleanBody = String(body ?? '').replace(/\r\n/g, '\n').trim();
  if (cleanBody.length > MAX_BODY) {
    throw new ValidationError(`Instructions can have at most ${MAX_BODY} characters`, 'agent_body_too_long', { max: MAX_BODY });
  }
  const renderedBody = cleanBody ? cleanBody.replace(/\n/g, eol) : '';
  return `${head}${eol}${eol}${renderedBody}${eol}`;
}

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
  if (!MODELS.includes(model)) throw new ValidationError(`Unknown model: ${model}`, 'model_unknown');
  const match = FRONTMATTER.exec(text);
  if (!match) throw new ValidationError('This agent file has no frontmatter', 'agent_file_invalid');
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
  const end = fieldSpanEnd(lines, at);
  lines.splice(at, end - at, ...next);
  return lines.join(eol);
}

/** The panel never hands an agent a tool it did not already have (an empty list means every tool). */
export function assertNoNewTools(text, tools) {
  const existing = parseDefinition(text)?.tools ?? [];
  if (!existing.length || !Array.isArray(tools)) return;
  const allowed = new Set(existing);
  if (!tools.length || tools.some((tool) => !allowed.has(tool))) {
    throw new ForbiddenError('Cannot grant tools this agent did not already have', 'setup_tools_escalation');
  }
}

export function withSetup(text, { tools, skills }) {
  const match = FRONTMATTER.exec(text);
  if (!match) throw new ValidationError('This agent file has no frontmatter', 'agent_file_invalid');
  for (const list of [tools, skills]) {
    if (!Array.isArray(list) || list.length > 100 || !list.every((item) => typeof item === 'string' && ITEM.test(item))) {
      throw new ValidationError('Tools and skills must be lists of names', 'setup_invalid_lists');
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
