// Keeps workflows, their history and the written reports on disk. With no folder it lives in memory (demo).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { NotFoundError } from '../errors.js';
import { redact } from '../agents/activity.js';

const HISTORY_LIMIT = 40;
const REPORT_LIMIT = 20_000;

function readJson(file, fallback) {
  if (!file) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Written beside the target and renamed, so a crash never leaves half a file. */
function writeJson(file, value) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  renameSync(temp, file);
}

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workflow';
const stamp = (iso) => iso.replace(/[:.]/g, '-').slice(0, 19);

export function createFlowStore({ dir = null } = {}) {
  const flowsFile = dir && join(dir, 'flows.json');
  const runsFile = dir && join(dir, 'flow-runs.json');
  let flows = readJson(flowsFile, { flows: [] }).flows ?? [];
  let runs = readJson(runsFile, { runs: [] }).runs ?? [];

  const saveFlows = () => writeJson(flowsFile, { flows });
  const saveRuns = () => writeJson(runsFile, { runs });

  const find = (id) => {
    const flow = flows.find((item) => item.id === id);
    if (!flow) throw new NotFoundError('Workflow not found', 'workflow_not_found');
    return flow;
  };

  return {
    flows: () => flows,
    flow: find,
    create(flow) {
      const created = { ...flow, id: randomUUID(), createdAt: new Date().toISOString() };
      flows = [...flows, created];
      saveFlows();
      return created;
    },
    update(id, flow) {
      const current = find(id);
      const updated = { ...current, ...flow, id };
      flows = flows.map((item) => (item.id === id ? updated : item));
      saveFlows();
      return updated;
    },
    remove(id) {
      find(id);
      flows = flows.filter((item) => item.id !== id);
      saveFlows();
    },
    runs: () => runs,
    saveRuns(next) {
      runs = next.slice(0, HISTORY_LIMIT);
      saveRuns();
    },
    /** A readable copy of what every step answered, for workflows nobody watches run. */
    writeReport(run) {
      if (!dir) return '';
      const lines = [`# ${run.name}`, '', `Started ${run.startedAt} · ${run.status}`, ''];
      for (const step of run.steps) {
        lines.push(`## ${step.label || step.agent} (${step.agent}) · ${step.status}`, '', redact(step.result || step.error || '—').slice(0, REPORT_LIMIT), '');
      }
      const folder = join(dir, 'reports', slug(run.name));
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `${stamp(run.startedAt)}.md`);
      writeFileSync(file, lines.join('\n'), 'utf8');
      return file;
    },
  };
}
