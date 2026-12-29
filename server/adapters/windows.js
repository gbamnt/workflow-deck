import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mapTask } from './windows-map.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../errors.js';

const SCRIPT_DIR = fileURLToPath(new URL('./scripts/', import.meta.url));
const FULL_DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const DEFAULT_TIMEOUT_MS = 45_000;

function runScript(script, args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(SCRIPT_DIR, script)],
      { env: { ...process.env, WD_ARGS: JSON.stringify(args) }, windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${script} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim().split(/\r?\n/)[0] || `${script} exited with code ${code}`));
    });
  });
}

export function createWindowsAdapter({ includeSystem = false } = {}) {
  let known = new Map();

  async function list() {
    const output = await runScript('list.ps1', { includeSystem });
    const parsed = output ? JSON.parse(output) : { items: [] };
    const workflows = (parsed.items ?? []).map(mapTask);
    known = new Map(workflows.map((workflow) => [workflow.id, workflow]));
    return workflows;
  }

  function resolve(id, { write }) {
    const workflow = known.get(id);
    if (!workflow) throw new NotFoundError('Workflow not found', 'workflow_not_found');
    if (write && workflow.readOnly) throw new ForbiddenError('System tasks are read-only', 'task_read_only');
    return workflow;
  }

  async function action(id, name) {
    await runScript('action.ps1', { id, action: name });
  }

  return {
    id: 'windows-task-scheduler',
    label: 'Windows Task Scheduler',
    demo: false,
    list,
    async run(id) {
      const workflow = resolve(id, { write: true });
      if (workflow.status === 'running') throw new ConflictError('Already running', 'workflow_already_running');
      await action(id, 'run');
    },
    async stop(id) {
      const workflow = resolve(id, { write: true });
      if (workflow.status !== 'running') throw new ConflictError('Not running', 'workflow_not_running');
      await action(id, 'stop');
    },
    async setEnabled(id, enabled) {
      resolve(id, { write: true });
      await action(id, enabled ? 'enable' : 'disable');
    },
    async setTrigger(id, index, spec) {
      const workflow = resolve(id, { write: true });
      if (index < 0 || index > workflow.triggers.length || (spec === null && index >= workflow.triggers.length)) {
        throw new NotFoundError('Trigger not found', 'trigger_not_found');
      }
      const payload = spec ? { ...spec, daysOfWeek: (spec.daysOfWeek ?? []).map((day) => FULL_DAY[day]) } : null;
      await runScript('schedule.ps1', { id, index, spec: payload });
    },
    async setAction(id, index, action) {
      const workflow = resolve(id, { write: true });
      if (index >= workflow.actions.length) throw new NotFoundError('Command not found', 'command_not_found');
      await runScript('edit-action.ps1', { id, index, ...action });
    },
    close() {},
  };
}
