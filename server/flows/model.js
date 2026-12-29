// What a workflow of agents is, and the checks every saved one passes: a name, a folder, steps that
// each name an agent and say which earlier steps feed them, and optional schedules.
import { CLAUDE_MODELS, CLAUDE_TOOLS } from '../agents/providers.js';
import { ValidationError, validateSpec } from '../schedule.js';

export const LIMITS = { name: 80, label: 60, steps: 12, prompt: 4000, triggers: 4, skills: 4, folder: 500 };
export const PROVIDERS = ['claude', 'codex', 'gemini'];
const MODEL_ID = /^[\w.:-]{1,80}$/;
const STEP_ID = /^s\d{1,3}$/;
const AGENT_NAME = /^[\w .:-]{1,80}$/;

const text = (value, label, max, { required = true, requiredCode = null, maxCode = null, vars = null } = {}) => {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean && required) throw new ValidationError(`${label} is required`, requiredCode, vars);
  if (clean.length > max) throw new ValidationError(`${label} must have at most ${max} characters`, maxCode, { ...vars, max });
  return clean;
};

function validateStep(input, index, earlier) {
  const stepNum = index + 1;
  const stepVars = { step: stepNum };
  if (!input || typeof input !== 'object') throw new ValidationError(`Step ${stepNum} is not valid`, 'flow_step_invalid', stepVars);
  const where = `Step ${stepNum}`;
  const id = String(input.id ?? '');
  if (!STEP_ID.test(id) || earlier.has(id)) throw new ValidationError(`${where} needs its own id`, 'flow_step_id_invalid', stepVars);
  const after = Array.isArray(input.after) ? [...new Set(input.after.map(String))] : [];
  // Only earlier steps can feed a step, so a workflow can never wait on itself.
  const missing = after.find((ref) => !earlier.has(ref));
  if (missing) throw new ValidationError(`${where} receives from a step that does not come before it`, 'flow_step_order_invalid', stepVars);
  const agent = input.agent === undefined || input.agent === '' ? 'assistant' : String(input.agent);
  if (!AGENT_NAME.test(agent)) throw new ValidationError(`${where}: invalid agent name`, 'flow_step_agent_invalid', stepVars);
  const tools = input.tools === undefined ? [...CLAUDE_TOOLS] : input.tools;
  if (!Array.isArray(tools) || !tools.length || !tools.every((tool) => CLAUDE_TOOLS.includes(tool))) {
    throw new ValidationError(`${where}: choose at least one of ${CLAUDE_TOOLS.join(', ')}`, 'flow_step_tools_invalid', stepVars);
  }
  const skills = input.skills ?? [];
  if (!Array.isArray(skills) || skills.length > LIMITS.skills || !skills.every((skill) => typeof skill === 'string' && skill.length < 120)) {
    throw new ValidationError(`${where}: choose up to ${LIMITS.skills} skills`, 'flow_step_skills_too_many', { step: stepNum, max: LIMITS.skills });
  }
  const provider = input.provider === undefined || input.provider === '' ? 'claude' : String(input.provider);
  if (!PROVIDERS.includes(provider)) throw new ValidationError(`${where}: unknown provider`, 'flow_step_provider_unknown', stepVars);
  const model = input.model ?? '';
  // Claude's models are fixed; the others list theirs at run time, so the runner has the last word on them.
  if (model && provider === 'claude' && !CLAUDE_MODELS.includes(model)) throw new ValidationError(`${where}: unknown model`, 'flow_step_model_unknown', stepVars);
  if (model && provider !== 'claude' && !MODEL_ID.test(model)) throw new ValidationError(`${where}: unknown model`, 'flow_step_model_unknown', stepVars);
  return {
    id,
    label: text(input.label, `${where} name`, LIMITS.label, { required: false, maxCode: 'flow_step_label_too_long', vars: stepVars }),
    agent,
    prompt: text(input.prompt, `${where} instruction`, LIMITS.prompt, {
      requiredCode: 'flow_step_prompt_required',
      maxCode: 'flow_step_prompt_too_long',
      vars: stepVars,
    }),
    after,
    tools: [...new Set(tools)],
    skills: [...new Set(skills)],
    provider,
    model,
  };
}

export function validateFlow(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('The workflow must be an object', 'flow_invalid');
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > LIMITS.steps) {
    throw new ValidationError(`A workflow has between 1 and ${LIMITS.steps} steps`, 'flow_steps_count', { max: LIMITS.steps });
  }
  const seen = new Set();
  const steps = input.steps.map((step, index) => {
    const valid = validateStep(step, index, seen);
    seen.add(valid.id);
    return valid;
  });
  const triggers = input.triggers ?? [];
  if (!Array.isArray(triggers) || triggers.length > LIMITS.triggers) {
    throw new ValidationError(`Use at most ${LIMITS.triggers} schedules`, 'flow_triggers_too_many', { max: LIMITS.triggers });
  }
  return {
    name: text(input.name, 'Name', LIMITS.name, { requiredCode: 'flow_name_required', maxCode: 'flow_name_too_long' }),
    folder: text(input.folder, 'Folder', LIMITS.folder, { requiredCode: 'flow_folder_required', maxCode: 'flow_folder_too_long' }),
    enabled: input.enabled !== false,
    triggers: triggers.map((spec) => validateSpec(spec, now)),
    steps,
  };
}
