// Reads Antigravity scheduled automations (~/.gemini/config/sidecars/*/sidecar.json) as read-only workflows.
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeNext } from '../schedule.js';
import { describeProject } from '../agents/projects.js';
import { HttpError } from '../errors.js';

const CRON_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = (n) => String(n).padStart(2, '0');

function parseDayField(field) {
  const days = new Set();
  for (const part of field.split(',')) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      for (let d = start; d <= end; d += 1) {
        const name = CRON_DAYS[d % 7];
        if (name) days.add(name);
      }
    } else if (/^\d$/.test(part)) {
      const name = CRON_DAYS[Number(part) % 7];
      if (name) days.add(name);
    } else {
      return null;
    }
  }
  return DAY_ORDER.filter((day) => days.has(day));
}

/** Translates a 5-field cron expression (with optional CRON_TZ= prefix) into a read-only trigger. */
export function parseCronTrigger(raw, now = new Date()) {
  const cleaned = String(raw ?? '').trim().replace(/^(?:CRON_TZ|TZ)=\S+\s+/i, '');
  const fields = cleaned.split(/\s+/);
  if (fields.length !== 5) return { trigger: { index: 0, enabled: true, kind: 'other', date: null, time: null, editable: false }, nextRun: null };

  const [minute, hour, dom, month, dow] = fields;
  const base = { index: 0, enabled: true, date: null, time: null, editable: false };

  // Every N minutes: "*/N * * * *"
  const everyMin = /^\*\/(\d+)$/.exec(minute);
  if (everyMin && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    const everyMinutes = Number(everyMin[1]);
    const trigger = { ...base, kind: 'interval', everyMinutes };
    return { trigger, nextRun: computeNext(trigger, now) };
  }

  // Hourly: "<m> * * * *"
  if (/^\d{1,2}$/.test(minute) && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    const trigger = { ...base, kind: 'interval', everyMinutes: 60 };
    return { trigger, nextRun: computeNext(trigger, now) };
  }

  // Daily or Weekly at fixed HH:MM
  if (/^\d{1,2}$/.test(minute) && /^\d{1,2}$/.test(hour) && dom === '*' && month === '*') {
    const time = `${pad(Number(hour))}:${pad(Number(minute))}`;
    if (dow === '*') {
      const trigger = { ...base, kind: 'daily', time, daysInterval: 1, everyMinutes: null };
      return { trigger, nextRun: computeNext(trigger, now) };
    }
    const daysOfWeek = parseDayField(dow);
    if (daysOfWeek?.length) {
      const trigger = { ...base, kind: 'weekly', time, daysOfWeek, everyMinutes: null };
      return { trigger, nextRun: computeNext(trigger, now) };
    }
  }

  return { trigger: { ...base, kind: 'other' }, nextRun: null };
}

function uriToPath(uri) {
  if (typeof uri !== 'string' || !uri) return '';
  if (uri.startsWith('file://')) {
    try { return fileURLToPath(uri); } catch { return ''; }
  }
  return uri;
}

export function mapSidecar(id, raw, now = new Date()) {
  if (!raw || raw.builtin !== 'schedule' || !Array.isArray(raw.args) || !raw.args.length) return null;
  const [cron, ...commandArgs] = raw.args;
  const { trigger, nextRun } = parseCronTrigger(cron, now);
  const workspaces = (raw.agent_permissions?.workspace_uris ?? []).map(uriToPath).filter(Boolean);
  const projectDir = workspaces[0] ?? '';
  const project = projectDir ? basename(projectDir) : 'Antigravity';
  const separator = commandArgs.indexOf('--');
  const prompt = separator >= 0 ? commandArgs.slice(separator + 1).join(' ') : '';
  const command = commandArgs[0] ?? 'agentapi';
  const args = commandArgs.slice(1).join(' ');

  return {
    id: `antigravity:${id}`,
    name: raw.display_name || id,
    folder: '\\Antigravity',
    description: raw.description || prompt.slice(0, 180),
    status: nextRun ? 'scheduled' : 'ready',
    enabled: true,
    readOnly: true,
    startedAt: null,
    nextRun,
    lastRun: null,
    triggers: [trigger],
    actions: [{ command, args, workdir: projectDir }],
    origin: { type: 'ai', label: project, manual: false },
    ...(projectDir ? { project, projectDir, projectAbout: describeProject(projectDir) } : { project: 'Antigravity', projectDir: '', projectAbout: '' }),
  };
}

export function createAntigravityAdapter({ configDir = join(homedir(), '.gemini', 'config'), now = () => new Date() } = {}) {
  const dir = join(configDir, 'sidecars');
  return {
    id: 'antigravity',
    label: 'Antigravity Automations',
    demo: false,
    async list() {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      const found = await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
        const file = join(dir, entry.name, 'sidecar.json');
        const raw = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
        return mapSidecar(entry.name, raw, now());
      }));
      return found.filter(Boolean);
    },
  };
}

/** Merges extra read-only workflow sources (like Antigravity automations) into the primary scheduler adapter. */
export function combineAdapters(primary, extras = []) {
  const readonlyError = () => { throw new HttpError(403, 'Antigravity automations are managed inside Antigravity', 'antigravity_read_only'); };
  const isExtra = (id) => String(id ?? '').startsWith('antigravity:');
  return {
    id: primary.id,
    label: primary.label,
    demo: primary.demo,
    async list() {
      const [main, ...rest] = await Promise.all([primary.list(), ...extras.map((extra) => extra.list().catch(() => []))]);
      return [...main, ...rest.flat()];
    },
    run: (id) => (isExtra(id) ? readonlyError() : primary.run(id)),
    stop: (id) => (isExtra(id) ? readonlyError() : primary.stop(id)),
    setEnabled: (id, enabled) => (isExtra(id) ? readonlyError() : primary.setEnabled(id, enabled)),
    setTrigger: (id, index, spec) => (isExtra(id) ? readonlyError() : primary.setTrigger(id, index, spec)),
    setAction: (id, index, action) => (isExtra(id) ? readonlyError() : primary.setAction(id, index, action)),
    close: () => primary.close?.(),
  };
}
