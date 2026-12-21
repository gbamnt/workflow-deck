export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const KINDS = ['daily', 'weekly', 'once', 'interval'];

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export const pad = (n) => String(n).padStart(2, '0');
export const toDateString = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function combine(dateString, time) {
  const date = DATE_RE.exec(dateString);
  const clock = TIME_RE.exec(time);
  if (!date || !clock) return null;
  const [y, m, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
  const result = new Date(y, m - 1, d, Number(clock[1]), Number(clock[2]), 0, 0);
  const valid = result.getFullYear() === y && result.getMonth() === m - 1 && result.getDate() === d;
  return valid ? result : null;
}

function boundedInt(value, min, max, label, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new ValidationError(`${label} is required`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ValidationError(`${label} must be a whole number between ${min} and ${max}`);
  }
  return n;
}

export function validateSpec(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ValidationError('schedule must be an object');
  }
  if (!KINDS.includes(input.kind)) {
    throw new ValidationError(`kind must be one of: ${KINDS.join(', ')}`);
  }
  if (typeof input.time !== 'string' || !TIME_RE.test(input.time)) {
    throw new ValidationError('time must look like HH:mm (24h)');
  }

  const spec = { kind: input.kind, time: input.time, date: toDateString(now) };

  if (input.kind === 'once') {
    if (typeof input.date !== 'string' || !combine(input.date, input.time)) {
      throw new ValidationError('date must be a real calendar date like YYYY-MM-DD');
    }
    spec.date = input.date;
    if (combine(spec.date, spec.time) <= now) {
      throw new ValidationError('a one-time run must be in the future');
    }
  }

  if (input.kind === 'daily') {
    spec.daysInterval = boundedInt(input.daysInterval, 1, 365, 'daysInterval', 1);
  }

  if (input.kind === 'weekly') {
    const days = Array.isArray(input.daysOfWeek) ? input.daysOfWeek : [];
    if (days.length === 0 || !days.every((d) => DAYS.includes(d))) {
      throw new ValidationError(`daysOfWeek needs at least one of: ${DAYS.join(', ')}`);
    }
    spec.daysOfWeek = DAYS.filter((d) => days.includes(d));
  }

  if (input.kind === 'interval') {
    spec.everyMinutes = boundedInt(input.everyMinutes, 1, 1440, 'everyMinutes');
  }

  return spec;
}

const JS_DAY_TO_NAME = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function computeNext(spec, from = new Date()) {
  const startToday = combine(toDateString(from), spec.time);
  if (!startToday) return null;

  switch (spec.kind) {
    case 'daily': {
      return startToday > from ? startToday : new Date(startToday.getTime() + (spec.daysInterval || 1) * DAY_MS);
    }
    case 'weekly': {
      for (let offset = 0; offset < 8; offset += 1) {
        const day = new Date(startToday.getFullYear(), startToday.getMonth(), startToday.getDate() + offset);
        const candidate = combine(toDateString(day), spec.time);
        if (candidate > from && spec.daysOfWeek.includes(JS_DAY_TO_NAME[candidate.getDay()])) return candidate;
      }
      return null;
    }
    case 'once': {
      const when = combine(spec.date, spec.time);
      return when && when > from ? when : null;
    }
    case 'interval': {
      const step = spec.everyMinutes * 60_000;
      const anchor = startToday.getTime() - DAY_MS;
      const steps = Math.floor((from.getTime() - anchor) / step) + 1;
      return new Date(anchor + steps * step);
    }
    default:
      return null;
  }
}

/** The command a scheduled task runs, as typed by the person. */
export function validateAction(input) {
  const read = (key, limit) => {
    const value = input?.[key] ?? '';
    if (typeof value !== 'string' || value.length > limit || /[\r\n\0]/.test(value)) throw new ValidationError(`Invalid ${key}`);
    return value.trim();
  };
  const action = { command: read('command', 1000), args: read('args', 8000), workdir: read('workdir', 1000) };
  if (!action.command) throw new ValidationError('The command cannot be empty');
  return action;
}
