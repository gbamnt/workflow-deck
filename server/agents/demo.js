// A made-up production team whose actions follow the clock, for trying the dashboard without Claude Code.
import { MODELS } from './definitions.js';
import { ForbiddenError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';

const STEP_MS = 6000;

const PROJECTS = {
  video: { project: 'launch-video', projectDir: '/demo/launch-video', projectAbout: 'Animated launch video for the new app, from research to final render.' },
  plugin: { project: 'review-plugin', projectDir: '/demo/review-plugin', projectAbout: 'Claude Code plugin that reviews pull requests before they are opened.' },
  shop: { project: 'shop-api', projectDir: '/demo/shop-api', projectAbout: 'Order and payment API. Kept stopped until the next billing cycle.' },
};

const CAST = [
  {
    id: 'lead', parent: null, type: 'Claude Code', title: 'Launch video for the new app', model: 'claude-opus',
    task: 'Plan, produce and review a 45 second launch video', tools: ['Read', 'Agent'], definition: false,
    script: [['delegating', 'Research competitors'], ['thinking', ''], ['reading', 'brief.md'], ['delegating', 'Write the script'], ['writing', 'plan.md']],
  },
  {
    id: 'researcher', parent: 'lead', type: 'researcher', title: 'Research competitors', model: 'claude-sonnet',
    task: 'Find what similar launch videos do well', tools: ['WebSearch', 'WebFetch', 'Read'], definition: true,
    script: [['web', 'producthunt.com'], ['web', 'youtube.com'], ['reading', 'notes.md'], ['thinking', ''], ['writing', 'research.md']],
    mcps: ['browser'],
  },
  {
    id: 'writer', parent: 'lead', type: 'scriptwriter', title: 'Write the script', model: 'claude-sonnet',
    task: 'Turn the research into a scene by scene script', tools: ['Read', 'Write', 'Skill'], definition: true,
    script: [['reading', 'research.md'], ['thinking', ''], ['writing', 'script.md'], ['skill', 'storytelling'], ['writing', 'script.md']],
    skills: ['storytelling'],
  },
  {
    id: 'animator', parent: 'lead', type: 'animator', title: 'Render the scenes', model: 'claude-opus',
    task: 'Animate and render each scene', tools: ['Bash', 'Edit', 'Read'], definition: true,
    script: [['writing', 'scene-3.js'], ['running', 'Render scene 3'], ['running', 'Render scene 4'], ['searching', '*.png'], ['reading', 'scene-4.png']],
  },
  {
    id: 'critic', parent: 'animator', type: 'critic', title: 'Review the frames', model: 'claude-haiku',
    task: 'Check the rendered frames for defects', tools: ['Read', 'Grep'], definition: true,
    script: [['reading', 'sheet.png'], ['searching', 'overlap'], ['thinking', ''], ['done', ''], ['done', '']],
  },
  {
    id: 'plugin-lead', parent: null, group: 'plugin', type: 'Claude Code', title: 'Make the review faster', model: 'claude-opus',
    task: 'Cut the time the review takes', tools: ['Read', 'Edit', 'Agent'], definition: false,
    script: [['reading', 'hooks.js'], ['writing', 'hooks.js'], ['running', 'npm test'], ['delegating', 'Audit the hooks'], ['thinking', '']],
  },
  {
    id: 'auditor', parent: 'plugin-lead', group: 'plugin', type: 'security-reviewer', title: 'Audit the hooks', model: 'claude-sonnet',
    task: 'Look for unsafe shell calls in the hooks', tools: ['Read', 'Grep'], definition: true,
    script: [['searching', 'execSync'], ['reading', 'run.js'], ['asking', ''], ['writing', 'findings.md']],
  },
  {
    id: 'shop-lead', parent: null, group: 'shop', type: 'Claude Code', title: 'Add instant payments', model: 'claude-sonnet',
    task: 'Add instant payments to the checkout', tools: ['Read', 'Edit'], definition: false,
    script: [['idle', '']],
  },
  {
    id: 'shop-docs', parent: 'shop-lead', group: 'shop', type: 'doc-writer', title: 'Document the webhook', model: 'claude-haiku',
    task: 'Write the webhook guide', tools: ['Read', 'Write'], definition: true,
    script: [['done', '']],
  },
];

const TOOL_BY_KIND = { reading: 'Read', writing: 'Write', running: 'Bash', searching: 'Grep', web: 'WebSearch', delegating: 'Agent', skill: 'Skill' };

export function createDemoAgents({ now = Date.now } = {}) {
  const startedAt = now();
  const models = new Map(CAST.filter((member) => member.definition).map((member) => [member.type, 'inherit']));
  const setups = new Map(CAST.filter((member) => member.definition).map((member) => [member.type, { tools: member.tools, skills: member.skills ?? [] }]));

  function toAgent(member, position, offset) {
    const step = Math.floor(now() / STEP_MS) + offset;
    const current = member.script[step % member.script.length];
    const history = Array.from({ length: 8 }, (_, back) => {
      const [kind, target] = member.script[(step - back + member.script.length * 8) % member.script.length];
      return { kind, target, name: TOOL_BY_KIND[kind] ?? '', at: new Date((step - back) * STEP_MS).toISOString() };
    });
    return {
      id: member.id,
      parentId: member.parent,
      kind: member.parent ? 'subagent' : 'session',
      type: member.type,
      title: member.title,
      provider: 'claude',
      ...PROJECTS[member.group ?? 'video'],
      model: member.model,
      effort: position === 0 ? 'high' : 'medium',
      activity: current[0],
      target: current[1],
      tool: TOOL_BY_KIND[current[0]] ?? '',
      task: member.task,
      startedAt: new Date(startedAt - (CAST.length - position) * 75_000).toISOString(),
      lastAt: new Date(now()).toISOString(),
      tools: member.tools.map((name, index) => ({ name, count: 12 - index * 4 })),
      skills: (member.skills ?? []).map((name) => ({ name, count: 2 })),
      mcps: (member.mcps ?? []).map((name) => ({ name, count: 5 })),
      tokens: { input: 1200 * (position + 1), output: 8400 + 900 * (step % 20) },
      history,
      cwd: PROJECTS[member.group ?? 'video'].projectDir,
      definition: member.definition
        ? { name: member.type, model: models.get(member.type), ...setups.get(member.type), description: member.task }
        : null,
    };
  }

  return {
    id: 'demo-agents',
    demo: true,
    async snapshot() {
      return { agents: CAST.map((member, index) => toAgent(member, index, index * 2)) };
    },
    async log(id) {
      const index = CAST.findIndex((member) => member.id === id);
      if (index < 0) return null;
      const agent = toAgent(CAST[index], index, index * 2);
      return {
        version: String(Math.floor(now() / STEP_MS)),
        lines: [
          { kind: 'prompt', text: agent.task, at: agent.startedAt },
          ...[...agent.history].reverse().map((entry) => ({ kind: 'step', tool: entry.name, action: entry.kind, text: entry.target, at: entry.at, ok: true })),
        ],
        tasks: [{ id: '1', subject: agent.title, status: 'in_progress' }],
      };
    },
    async definition(name) {
      if (!models.has(name)) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
      return { name, model: models.get(name), ...setups.get(name), description: 'Demo agent' };
    },
    async setSetup(name, _folder, { tools, skills }) {
      if (!models.has(name)) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
      if (!Array.isArray(tools) || !Array.isArray(skills)) throw new ValidationError('Tools and skills must be lists of names', 'setup_invalid_lists');
      const currentTools = setups.get(name)?.tools ?? [];
      if (currentTools.length > 0) {
        const allowed = new Set(currentTools);
        if (tools.length === 0 || tools.some((tool) => !allowed.has(tool))) {
          throw new ForbiddenError('Cannot grant tools this agent did not already have', 'setup_tools_escalation');
        }
      }
      setups.set(name, { tools, skills });
    },
    async setModel(name, model) {
      if (!models.has(name)) throw new NotFoundError('Agent definition not found', 'agent_definition_not_found');
      if (!MODELS.includes(model)) throw new ValidationError(`Unknown model: ${model}`, 'model_unknown');
      models.set(name, model);
    },
  };
}

export function createDemoCatalog() {
  const tools = [
    ['Read', 'Opens and reads files', 'Abre e lê arquivos'], ['Write', 'Creates files', 'Cria arquivos'],
    ['Edit', 'Changes existing files', 'Altera arquivos existentes'], ['Grep', 'Searches text in files', 'Procura texto nos arquivos'],
    ['Bash', 'Runs terminal commands', 'Roda comandos no terminal'], ['WebSearch', 'Searches the internet', 'Pesquisa na internet'],
    ['WebFetch', 'Reads a web page', 'Lê uma página da internet'], ['Skill', 'Loads an installed skill', 'Carrega uma skill instalada'],
  ].map(([name, en, pt]) => ({ name, en, pt }));
  const skills = [
    { name: 'storytelling', about: 'Turns research into a story with a hook, a conflict and a payoff' },
    { name: 'code-review', about: 'Looks for bugs and unclear code before a change is merged' },
    { name: 'video-editing', about: 'Cuts, captions and exports short videos' },
  ];
  return { list: async () => ({ tools, skills }), instructions: async (names) => names.map((name) => ({ name, body: name })) };
}

const DEMO_TEAM = [
  [
    'video-chief',
    'Chefe da produção: planeja o vídeo e distribui as tarefas.',
    'opus',
    'Você coordena a equipe de vídeo. Receba o objetivo do pedido, divida em pesquisa, roteiro, animação e revisão, e entregue um plano final claro e objetivo.',
  ],
  [
    'video-researcher',
    'Pesquisa o que vídeos parecidos fazem bem.',
    'sonnet',
    'Analise referências, ganchos dos primeiros 3 segundos e padrões de retenção. Traga recomendações curtas e práticas para o roteirista.',
  ],
  [
    'video-writer',
    'Escreve o roteiro cena a cena.',
    'sonnet',
    'Escreva roteiros diretos e visuais, cena por cena, com gancho forte na abertura, ritmo ágil e chamada final clara.',
  ],
  [
    'video-animator',
    'Anima e renderiza cada cena.',
    'opus',
    'Transforme o roteiro em direção visual e movimento: enquadramento, transições, tempo de cada cena e consistência de estilo.',
  ],
  [
    'video-critic',
    'Confere os quadros e aprova ou reprova.',
    'haiku',
    'Revise o resultado final buscando problemas de clareza, ritmo, cortes abruptos e legibilidade. Liste melhorias em ordem de prioridade.',
  ],
];

export const demoDefinitions = () => DEMO_TEAM.map(([name, description, model, body]) => ({ name, description, model, body }));
