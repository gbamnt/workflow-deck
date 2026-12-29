// A chat can propose a team for the Live team screen. It is only a proposal: the person creates it with a click.
const MAX_NODES = 8;
const MAX_AGENTS_LISTED = 400;
const MAX_AGENTS_DESCRIBED = 40;
const MAX_ROLE = 1500;

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const usable = (catalog) => catalog.providers.filter((provider) => provider.available);

/** With many agents only the names go, so none is left out: names like pd-roteirista already say what they do. */
function listAgents(agents) {
  if (agents.length > MAX_AGENTS_DESCRIBED) return [agents.slice(0, MAX_AGENTS_LISTED).map((agent) => agent.name).join(', ')];
  return agents.map((agent) => `- ${agent.name}: ${String(agent.description ?? '').slice(0, 90)}`);
}

export function buildTeamPrompt(token, catalog) {
  return [
    '[Workflow Deck can create a team of agents from this conversation]',
    'Only when the person asks for a team or for agents: you CAN create it. Explain it briefly and add one block in exactly this format:',
    `<<<WD-TEAM ${token}>>>`,
    '{"title":"...","nodes":[{"name":"one-word","provider":"claude","model":"opus","agent":"assistant","role":"what it does and how it must work"}]}',
    `<<<WD-END ${token}>>>`,
    `Up to ${MAX_NODES} agents; the first one leads. Pick for each agent the engine and model that suit its job. The person sees a button to create it; do not say you lack permission.`,
    'Engines and models:',
    ...usable(catalog).map((provider) => `- ${provider.id}: ${provider.models.join(', ') || '(its default model, leave model empty)'}`),
    'Agent files that already exist (use the name in "agent" to reuse its instructions, otherwise "assistant"):',
    ...listAgents(catalog.agents),
  ].join('\n');
}

function cleanTeam(raw, catalog) {
  const providers = usable(catalog);
  const agents = new Set(catalog.agents.map((agent) => agent.name));
  const names = new Set();
  const nodes = (Array.isArray(raw?.nodes) ? raw.nodes : []).slice(0, MAX_NODES).map((node, index) => {
    const base = String(node?.name ?? '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'agent';
    const name = names.has(base.toLowerCase()) || base.toLowerCase() === 'user' ? `${base}-${index + 1}` : base;
    names.add(name.toLowerCase());
    const provider = providers.find((item) => item.id === node?.provider) ?? providers[0];
    const model = provider?.id === node?.provider && provider.models.includes(node?.model) ? node.model : '';
    return {
      name,
      provider: provider?.id ?? 'claude',
      model,
      agent: agents.has(node?.agent) ? node.agent : 'assistant',
      role: String(node?.role ?? '').trim().slice(0, MAX_ROLE),
    };
  });
  return nodes.length ? { title: String(raw.title ?? '').trim().slice(0, 60), nodes } : null;
}

/** Takes the team block out of a reply. A block that cannot be read is left in the text. */
export function parseTeamProposal(reply, token, catalog) {
  const source = String(reply ?? '');
  const mark = escape(token);
  const match = new RegExp(`<<<WD-TEAM ${mark}>>>\\s*([\\s\\S]*?)\\s*<<<WD-END ${mark}>>>`).exec(source);
  if (!match) return { text: source, team: null };
  let team = null;
  try {
    team = cleanTeam(JSON.parse(match[1].replace(/^```\w*\s*|\s*```$/g, '')), catalog);
  } catch {
    return { text: source, team: null };
  }
  if (!team) return { text: source, team: null };
  const text = `${source.slice(0, match.index)}${source.slice(match.index + match[0].length)}`;
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), team };
}
