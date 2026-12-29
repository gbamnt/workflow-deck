// The tools and skills an agent can be given, each with a line saying what it does.
import { open, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const HEAD_BYTES = 6 * 1024;
const MAX_ABOUT = 320;
const MAX_SKILL_BODY = 20_000;
const CACHE_MS = 60_000;

/** Claude Code's own tools. Descriptions are written here because the CLI does not publish them on disk. */
const BUILT_IN = [
  ['Read', 'Opens and reads files, images and PDFs', 'Abre e lê arquivos, imagens e PDFs'],
  ['Write', 'Creates a file or replaces all of it', 'Cria um arquivo ou substitui o conteúdo inteiro'],
  ['Edit', 'Changes parts of an existing file', 'Altera trechos de um arquivo que já existe'],
  ['NotebookEdit', 'Edits Jupyter notebook cells', 'Edita células de notebooks Jupyter'],
  ['Glob', 'Finds files by name pattern', 'Encontra arquivos pelo nome'],
  ['Grep', 'Searches text inside files', 'Procura um texto dentro dos arquivos'],
  ['Bash', 'Runs terminal commands (can change anything you can)', 'Roda comandos no terminal (pode alterar tudo que você pode)'],
  ['PowerShell', 'Runs PowerShell commands (can change anything you can)', 'Roda comandos no PowerShell (pode alterar tudo que você pode)'],
  ['WebSearch', 'Searches the internet', 'Pesquisa na internet'],
  ['WebFetch', 'Opens a web page and reads it', 'Abre uma página da internet e lê'],
  ['Agent', 'Delegates work to another agent', 'Delega uma tarefa para outro agente'],
  ['Skill', 'Loads an installed skill when the task calls for it', 'Carrega uma skill instalada quando a tarefa pede'],
  ['ToolSearch', 'Loads extra tools that are not loaded yet', 'Carrega ferramentas extras que ainda não estão carregadas'],
  ['TodoWrite', 'Keeps a task list while working', 'Mantém uma lista de tarefas enquanto trabalha'],
  ['AskUserQuestion', 'Asks you a multiple-choice question', 'Faz uma pergunta de múltipla escolha para você'],
  ['SendMessage', 'Sends a message to another agent', 'Manda mensagem para outro agente'],
  ['Monitor', 'Watches a long process and reports events', 'Acompanha um processo demorado e avisa o que acontece'],
  ['TaskStop', 'Stops a background task', 'Para uma tarefa em segundo plano'],
];

const readJson = (file) => readFile(file, 'utf8').then(JSON.parse).catch(() => null);

/** The name and description of a SKILL.md, without reading the whole file. */
export function parseSkillHead(text) {
  const match = /^---\r?\n([\s\S]*?)(?:\r?\n---|$)/.exec(text);
  if (!match) return null;
  const lines = match[1].split(/\r?\n/);
  const value = (key) => {
    const at = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (at < 0) return '';
    const first = lines[at].slice(key.length + 1).trim();
    // Folded and multi-line values continue on indented lines.
    const rest = [];
    for (const line of lines.slice(at + 1)) {
      if (!/^\s+\S/.test(line)) break;
      rest.push(line.trim());
    }
    const own = /^[>|][+-]?$/.test(first) ? '' : first;
    return [own, ...rest].join(' ').trim().replace(/^["']|["']$/g, '');
  };
  const about = value('description');
  return { name: value('name'), about: about.length > MAX_ABOUT ? `${about.slice(0, MAX_ABOUT - 1)}…` : about };
}

async function readHead(file) {
  const handle = await open(file, 'r').catch(() => null);
  if (!handle) return '';
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function skillsIn(dir, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.filter((entry) => !entry.isFile()).map(async (entry) => {
    const file = join(dir, entry.name, 'SKILL.md');
    const head = parseSkillHead(await readHead(file));
    return head ? { name: `${prefix}${head.name || entry.name}`, about: head.about, file } : null;
  }));
  return found.filter(Boolean);
}

/** The folder and everything above it, nearest first. */
export function lineage(folder) {
  const found = [];
  for (let dir = folder; dir && dirname(dir) !== dir; dir = dirname(dir)) found.push(dir);
  return found;
}

export function createCatalog({
  home = join(homedir(), '.claude'),
  config = join(homedir(), '.claude.json'),
  geminiConfig = null,
  antigravityRoot = null,
  codexHome = null,
  now = Date.now,
} = {}) {
  const cache = new Map();

  async function antigravitySkillGroups(folder) {
    const groups = [];
    if (antigravityRoot) groups.push(skillsIn(join(antigravityRoot, 'builtin', 'skills')));
    if (geminiConfig) {
      const pluginsDir = join(geminiConfig, 'plugins');
      const plugins = await readdir(pluginsDir, { withFileTypes: true }).catch(() => []);
      for (const plugin of plugins.filter((entry) => entry.isDirectory())) {
        groups.push(skillsIn(join(pluginsDir, plugin.name, 'skills')));
      }
      groups.push(skillsIn(join(geminiConfig, 'skills')));
    }
    for (const dir of lineage(folder).reverse()) {
      groups.push(skillsIn(join(dir, '.agent', 'skills')));
    }
    return Promise.all(groups);
  }

  async function loadSkills(folder) {
    const installed = await readJson(join(home, 'plugins', 'installed_plugins.json'));
    const enabled = (await readJson(join(home, 'settings.json')))?.enabledPlugins ?? {};
    const plugins = Object.entries(installed?.plugins ?? {}).filter(([key]) => enabled[key] !== false);
    const groups = await Promise.all([
      ...(await antigravitySkillGroups(folder)),
      ...(codexHome ? [skillsIn(join(codexHome, 'skills'))] : []),
      ...plugins.map(([key, versions]) => skillsIn(join(versions.at(-1)?.installPath ?? '', 'skills'), `${key.split('@')[0]}:`)),
      skillsIn(join(home, 'skills')),
      // The nearest project wins, so it goes last.
      ...lineage(folder).reverse().map((dir) => skillsIn(join(dir, '.claude', 'skills'))),
    ]);
    const byName = new Map(groups.flat().map((skill) => [skill.name, skill]));
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async function skills(folder = '') {
    let cached = cache.get(folder);
    if (!cached || now() - cached.at > CACHE_MS) {
      cached = { at: now(), items: await loadSkills(folder) };
      cache.set(folder, cached);
    }
    return cached.items;
  }

  async function connectors(folder) {
    const main = await readJson(config);
    const local = await Promise.all(lineage(folder).map((dir) => readJson(join(dir, '.mcp.json'))));
    return [...new Set([main, ...local].flatMap((file) => Object.keys(file?.mcpServers ?? {})))].sort();
  }

  return {
    skills,
    async list(folder = '') {
      return {
        tools: [
          ...BUILT_IN.map(([name, en, pt]) => ({ name, en, pt })),
          ...(await connectors(folder)).map((server) => ({
            name: `mcp__${server}`,
            en: `Every tool of the "${server}" connector`,
            pt: `Todas as ferramentas do conector "${server}"`,
          })),
        ],
        skills: (await skills(folder)).map(({ name, about }) => ({ name, about })),
      };
    },
    /** The instructions of the chosen skills, to hand to an agent that cannot load them itself. */
    async instructions(names, folder) {
      const known = new Map((await skills(folder)).map((skill) => [skill.name, skill]));
      return Promise.all(names.map(async (name) => {
        const skill = known.get(name);
        if (!skill) return null;
        const text = await readFile(skill.file, 'utf8');
        return { name, body: text.replace(/^---[\s\S]*?\r?\n---\r?\n?/, '').slice(0, MAX_SKILL_BODY) };
      }));
    },
  };
}
