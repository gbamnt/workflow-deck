// Runs workflows: starts each step once the steps that feed it are done, hands their answers over,
// follows the schedules while the dashboard is open, and keeps the history. Every step is a normal
// read-only run of the runner, so a workflow can never do more than one run can.
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError } from '../errors.js';
import { computeNext } from '../schedule.js';
import { validateFlow } from './model.js';

const TICK_MS = 20_000;
const HANDOFF_TOTAL = 20_000;
// Gemini takes its prompt on the command line, which refuses more than 24 000 characters: the
// instruction (up to 4 000), the headings and the handed-over answers must all fit under that.
const HANDOFF_TOTAL_GEMINI = 16_000;
const LABEL_LIMIT = 300;
const FINISHED = new Set(['done', 'failed', 'skipped', 'stopped']);
const BROKEN = new Set(['failed', 'skipped', 'stopped']);

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The step's instruction, then what the steps before it answered, so each agent knows its place. */
export function composePrompt(run, step) {
  const position = run.steps.findIndex((item) => item.id === step.id) + 1;
  const parts = [`You are step ${position} of ${run.steps.length} in the workflow "${run.name}".`, '', step.prompt];
  const inputs = step.after.map((id) => run.steps.find((item) => item.id === id));
  if (inputs.length) {
    const share = Math.floor((step.provider === 'gemini' ? HANDOFF_TOTAL_GEMINI : HANDOFF_TOTAL) / inputs.length);
    parts.push('', '---', 'Work received from the earlier steps. Use it as your input:');
    for (const input of inputs) parts.push('', `### ${input.label || input.agent} (${input.agent})`, clip(input.result || '(empty answer)', share));
  }
  return parts.join('\n');
}

const summary = (run) => ({
  ...run,
  steps: run.steps.map(({ result, ...step }) => ({ ...step, hasResult: Boolean(result) })),
});

export function createFlowEngine({ runner, store, now = () => new Date(), tickMs = TICK_MS, onChange = () => {} }) {
  let runs = store.runs().map((run) => (run.status === 'running'
    ? { ...run, status: 'stopped', endedAt: now().toISOString(), steps: run.steps.map((step) => (FINISHED.has(step.status) ? step : { ...step, status: 'stopped', error: 'The dashboard was closed', errorCode: 'dashboard_closed', errorVars: null })) }
    : run));
  const checked = new Map();
  let timer = null;
  let processing = false;
  let again = false;
  let unsubscribe = null;

  const persist = () => store.saveRuns(runs);
  const active = (flowId) => runs.find((run) => run.flowId === flowId && run.status === 'running');

  function sync(run) {
    let changed = false;
    const known = runner.list();
    for (const step of run.steps.filter((item) => item.status === 'running')) {
      const found = known.find((item) => item.id === step.runId);
      if (found?.status === 'running') continue;
      const ok = found?.status === 'done';
      Object.assign(step, {
        status: ok ? 'done' : found?.status === 'stopped' ? 'stopped' : 'failed',
        endedAt: found?.endedAt ?? now().toISOString(),
        result: found?.result ?? '',
        error: ok ? '' : found?.error || 'The agent did not finish',
        errorCode: ok ? null : (found?.error ? (found.errorCode ?? null) : 'step_not_finished'),
        errorVars: ok ? null : (found?.error && found?.errorVars ? { ...found.errorVars } : null),
        costUsd: found?.costUsd ?? null,
      });
      changed = true;
    }
    return changed;
  }

  async function startStep(run, step) {
    try {
      const started = await runner.start({
        agent: step.agent, folder: run.folder, prompt: composePrompt(run, step), provider: step.provider || 'claude', model: step.model, tools: step.tools, skills: step.skills,
      }, { internal: { label: clip(step.label || step.prompt, LABEL_LIMIT) } });
      Object.assign(step, { status: 'running', runId: started.id, startedAt: now().toISOString() });
      return true;
    } catch (error) {
      // No free slot yet: the step waits and is tried again when a run finishes.
      if (error instanceof ConflictError) return false;
      Object.assign(step, {
        status: 'failed',
        startedAt: now().toISOString(),
        endedAt: now().toISOString(),
        error: error.message,
        errorCode: typeof error?.code === 'string' && error.code ? error.code : null,
        errorVars: error?.vars && typeof error.vars === 'object' ? { ...error.vars } : null,
      });
      return true;
    }
  }

  async function advance(run) {
    let changed = false;
    for (const step of run.steps.filter((item) => item.status === 'pending')) {
      const inputs = step.after.map((id) => run.steps.find((item) => item.id === id));
      if (inputs.some((input) => BROKEN.has(input.status))) {
        Object.assign(step, { status: 'skipped', error: 'An earlier step did not finish', errorCode: 'step_dependency_failed', errorVars: null });
        changed = true;
      } else if (inputs.every((input) => input.status === 'done')) {
        changed = (await startStep(run, step)) || changed;
      }
    }
    return changed;
  }

  function finish(run) {
    if (run.status !== 'running' || !run.steps.every((step) => FINISHED.has(step.status))) return false;
    const steps = run.steps.map((step) => step.status);
    Object.assign(run, {
      status: steps.includes('stopped') ? 'stopped' : steps.includes('failed') ? 'failed' : 'done',
      endedAt: now().toISOString(),
      costUsd: run.steps.reduce((total, step) => total + (step.costUsd ?? 0), 0),
    });
    try { run.reportFile = store.writeReport(run); } catch { run.reportFile = ''; }
    return true;
  }

  async function process() {
    if (processing) {
      again = true;
      return;
    }
    processing = true;
    try {
      do {
        again = false;
        let changed = false;
        for (const run of runs.filter((item) => item.status === 'running')) {
          changed = sync(run) || changed;
          changed = (await advance(run)) || changed;
          // A step may finish the moment it starts, which frees the next one in the same pass.
          if (changed) changed = sync(run) || changed;
          changed = finish(run) || changed;
        }
        if (changed) {
          persist();
          onChange();
        }
      } while (again);
    } finally {
      processing = false;
    }
  }

  async function run(flowId, trigger = 'manual') {
    const flow = store.flow(flowId);
    if (active(flowId)) throw new ConflictError('This workflow is already running', 'flow_already_running');
    const started = {
      id: randomUUID(),
      flowId,
      name: flow.name,
      folder: flow.folder,
      trigger,
      status: 'running',
      startedAt: now().toISOString(),
      endedAt: null,
      costUsd: 0,
      reportFile: '',
      steps: flow.steps.map((step) => ({ ...step, status: 'pending', runId: null, startedAt: null, endedAt: null, result: '', error: '', errorCode: null, errorVars: null, costUsd: null })),
    };
    runs = [started, ...runs].slice(0, 40);
    persist();
    onChange();
    await process();
    return summary(started);
  }

  function fireDueSchedules() {
    const at = now();
    for (const flow of store.flows()) {
      // After a long pause (sleep, closed laptop) missed times are skipped, never replayed in a burst.
      const from = checked.get(flow.id) ?? at;
      const since = at - from > tickMs * 3 ? new Date(at - tickMs) : from;
      checked.set(flow.id, at);
      const due = flow.enabled && flow.triggers.some((spec) => {
        const next = computeNext(spec, since);
        return next && next <= at;
      });
      if (due && !active(flow.id)) run(flow.id, 'schedule').catch(() => {});
    }
  }

  function save(input, id = null) {
    const flow = validateFlow(input, now());
    if (id) {
      checked.delete(id);
      const updated = store.update(id, flow);
      onChange();
      return updated;
    }
    const created = store.create(flow);
    checked.set(created.id, now());
    onChange();
    return created;
  }

  function stopRunning(current, reason, errorCode = null) {
    for (const step of current.steps) {
      if (step.status === 'running') {
        try { runner.stop(step.runId); } catch { /* already finished */ }
        Object.assign(step, { status: 'stopped', endedAt: now().toISOString(), error: reason, errorCode, errorVars: null });
      } else if (step.status === 'pending') {
        Object.assign(step, { status: 'stopped', error: reason, errorCode, errorVars: null });
      }
    }
  }

  return {
    start() {
      unsubscribe = runner.subscribe?.(() => { process(); });
      timer = setInterval(() => {
        fireDueSchedules();
        process();
      }, tickMs);
      timer.unref?.();
    },
    close() {
      clearInterval(timer);
      for (const current of runs.filter((item) => item.status === 'running')) stopRunning(current, 'The dashboard was closed', 'dashboard_closed');
    },
    snapshot() {
      const at = now();
      return {
        available: Boolean(runner.available),
        flows: store.flows().map((flow) => {
          const next = flow.enabled ? flow.triggers.map((spec) => computeNext(spec, at)).filter(Boolean).sort((a, b) => a - b)[0] : null;
          return { ...flow, nextRun: next?.toISOString() ?? null };
        }),
        runs: runs.map(summary),
      };
    },
    getRun(id) {
      const found = runs.find((item) => item.id === id);
      if (!found) throw new NotFoundError('Run not found', 'run_not_found');
      return found;
    },
    create: (input) => save(input),
    update: (id, input) => save(input, id),
    remove(id) {
      if (active(id)) throw new ConflictError('Stop the workflow before removing it', 'flow_running_remove');
      store.remove(id);
      checked.delete(id);
      onChange();
    },
    run,
    stop(flowId) {
      const current = active(flowId);
      if (!current) throw new NotFoundError('This workflow is not running', 'flow_not_running');
      stopRunning(current, 'Stopped', 'flow_stopped');
      finish(current);
      persist();
      onChange();
    },
    fireDueSchedules,
    process,
  };
}
