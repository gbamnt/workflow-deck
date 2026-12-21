// What a workflow of agents is, and the checks every saved one passes: a name, a folder, steps that
// each name an agent and say which earlier steps feed them, and optional schedules.
import { CLAUDE_MODELS, CLAUDE_TOOLS } from '../agents/providers.js';
import { ValidationError, validateSpec } from '../schedule.js';

export const LIMITS = { name: 80, label: 60, steps: 12, prompt: 4000, triggers: 4, skills: 4, folder: 500 };
export const PROVIDERS = ['claude', 'codex', 'gemini'];
const MODEL_ID = /^[\w.:-]{1,80}$/;
const STEP_ID = /^s\d{1,3}$/;
const AGENT_NAME = /^[\w .:-]{1,80}$/;

const text = (value, label, max, { required = true } = {}) => {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean && required) throw new ValidationError(`${label} is required`);
  if (clean.length > max) throw new ValidationError(`${label} must have at most ${max} characters`);
  return clean;
};

function validateStep(input, index, earlier) {
  if (!input || typeof input !== 'object') throw new ValidationError(`Step ${index + 1} is not valid`);
  const where = `Step ${index + 1}`;
  const id = String(input.id ?? '');
  if (!STEP_ID.test(id) || earlier.has(id)) throw new ValidationError(`${where} needs its own id`);
  const after = Array.isArray(input.after) ? [...new Set(input.after.map(String))] : [];
  // Only earlier steps can feed a step, so a workflow can never wait on itself.
  const missing = after.find((ref) => !earlier.has(ref));
  if (missing) throw new ValidationError(`${where} receives from a step that does not come before it`);
  const agent = input.agent === undefined || input.agent === '' ? 'assistant' : String(input.agent);
  if (!AGENT_NAME.test(agent)) throw new ValidationError(`${where}: invalid agent name`);
  const tools = input.tools === undefined ? [...CLAUDE_TOOLS] : input.tools;
  if (!Array.isArray(tools) || !tools.length || !tools.every((tool) => CLAUDE_TOOLS.includes(tool))) {
    throw new ValidationError(`${where}: choose at least one of ${CLAUDE_TOOLS.join(', ')}`);
  }
  const skills = input.skills ?? [];
  if (!Array.isArray(skills) || skills.length > LIMITS.skills || !skills.every((skill) => typeof skill === 'string' && skill.length < 120)) {
    throw new ValidationError(`${where}: choose up to ${LIMITS.skills} skills`);
  }
  const provider = input.provider === undefined || input.provider === '' ? 'claude' : String(input.provider);
  if (!PROVIDERS.includes(provider)) throw new ValidationError(`${where}: unknown provider`);
  const model = input.model ?? '';
  // Claude's models are fixed; the others list theirs at run time, so the runner has the last word on them.
  if (model && provider === 'claude' && !CLAUDE_MODELS.includes(model)) throw new ValidationError(`${where}: unknown model`);
  if (model && provider !== 'claude' && !MODEL_ID.test(model)) throw new ValidationError(`${where}: unknown model`);
  return {
    id,
    label: text(input.label, `${where} name`, LIMITS.label, { required: false }),
    agent,
    prompt: text(input.prompt, `${where} instruction`, LIMITS.prompt),
    after,
    tools: [...new Set(tools)],
    skills: [...new Set(skills)],
    provider,
    model,
  };
}

export function validateFlow(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('The workflow must be an object');
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > LIMITS.steps) {
    throw new ValidationError(`A workflow has between 1 and ${LIMITS.steps} steps`);
  }
  const seen = new Set();
  const steps = input.steps.map((step, index) => {
    const valid = validateStep(step, index, seen);
    seen.add(valid.id);
    return valid;
  });
  const triggers = input.triggers ?? [];
  if (!Array.isArray(triggers) || triggers.length > LIMITS.triggers) throw new ValidationError(`Use at most ${LIMITS.triggers} schedules`);
  return {
    name: text(input.name, 'Name', LIMITS.name),
    folder: text(input.folder, 'Folder', LIMITS.folder),
    enabled: input.enabled !== false,
    triggers: triggers.map((spec) => validateSpec(spec, now)),
    steps,
  };
}
