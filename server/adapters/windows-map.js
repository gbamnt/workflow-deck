const DAY_BITS = [
  ['Sun', 1],
  ['Mon', 2],
  ['Tue', 4],
  ['Wed', 8],
  ['Thu', 16],
  ['Fri', 32],
  ['Sat', 64],
];
const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const RESULT_NEVER_RUN = 267011;
const RESULT_NEUTRAL = new Set([267008, 267009, 267010, 267012, 267014]);
// 0x800710E0: a second start was refused because the task was already running.
const RESULT_ALREADY_RUNNING = 2147946720;
const OTHER_KINDS = new Set(['logon', 'boot', 'idle', 'event', 'registration', 'monthly', 'monthlydow', 'sessionstatechange']);

export function daysFromMask(mask) {
  const value = Number(mask) || 0;
  const set = new Set(DAY_BITS.filter(([, bit]) => (value & bit) !== 0).map(([name]) => name));
  return DAY_ORDER.filter((name) => set.has(name));
}

export function mapTrigger(raw, fallbackIndex = 0) {
  const type = String(raw.type ?? '').toLowerCase();
  const start = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(raw.start ?? '');
  const base = {
    index: Number.isInteger(raw.index) ? raw.index : fallbackIndex,
    enabled: raw.enabled !== false,
    date: start ? start[1] : null,
    time: start ? start[2] : null,
  };
  const repeat = Number(raw.repeatMinutes) > 0 ? Number(raw.repeatMinutes) : null;

  if (type === 'daily') {
    return { ...base, kind: 'daily', daysInterval: Number(raw.daysInterval) || 1, everyMinutes: repeat, editable: true };
  }
  if (type === 'weekly') {
    return { ...base, kind: 'weekly', daysOfWeek: daysFromMask(raw.daysOfWeek), everyMinutes: repeat, editable: true };
  }
  if (type === 'time') {
    return repeat
      ? { ...base, kind: 'interval', everyMinutes: repeat, editable: true }
      : { ...base, kind: 'once', editable: true };
  }
  return { ...base, kind: OTHER_KINDS.has(type) ? type : 'other', editable: false };
}

export function mapTask(raw) {
  const path = raw.path ?? '\\';
  const enabled = raw.state !== 'Disabled';
  const running = raw.state === 'Running';
  const nextRun = enabled ? (raw.nextRun ?? null) : null;

  const refusedDuplicate = running && Number(raw.lastResult) === RESULT_ALREADY_RUNNING;
  let lastRun = null;
  if (raw.lastRun && raw.lastResult !== RESULT_NEVER_RUN) {
    const code = Number(raw.lastResult ?? 0);
    lastRun = { at: raw.lastRun, code, ok: code === 0 ? true : RESULT_NEUTRAL.has(code) || refusedDuplicate ? null : false };
  }

  let status = 'ready';
  if (running) status = 'running';
  else if (!enabled) status = 'disabled';
  else if (nextRun) status = 'scheduled';

  return {
    id: `${path}${raw.name}`,
    name: raw.name,
    folder: path === '\\' ? '\\' : path.replace(/\\$/, ''),
    description: raw.description ?? '',
    status,
    enabled,
    readOnly: /^\\Microsoft(\\|$)/i.test(path),
    startedAt: running && !refusedDuplicate ? (raw.lastRun ?? null) : null,
    nextRun,
    lastRun,
    triggers: (raw.triggers ?? []).map((trigger, index) => mapTrigger(trigger, index)),
    actions: (raw.actions ?? []).map((action) => ({ command: action.command ?? '', args: action.args ?? '', workdir: action.workdir ?? '' })),
  };
}
