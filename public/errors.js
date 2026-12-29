// Pure helpers for turning server error codes and stored run/step errors into plain messages.
import { hasTranslation, t } from './i18n.js';

export const errorKey = (code) => (typeof code === 'string' && code ? `err_${code}` : '');

export function createApiError(payload, fallback = '') {
  const message = (typeof payload?.error === 'string' && payload.error) || fallback || '';
  const error = new Error(message);
  if (typeof payload?.code === 'string' && payload.code) error.code = payload.code;
  if (payload?.vars && typeof payload.vars === 'object' && !Array.isArray(payload.vars)) {
    error.vars = { ...payload.vars };
  }
  if (Array.isArray(payload?.conflicts)) {
    error.conflicts = [...payload.conflicts];
  }
  return error;
}

export function normalizeError(input) {
  if (!input) return { code: '', vars: {}, raw: '' };
  if (typeof input === 'string') return { code: '', vars: {}, raw: input.trim() };
  const code = typeof input.code === 'string'
    ? input.code
    : typeof input.errorCode === 'string'
      ? input.errorCode
      : '';
  const rawVars = input.vars ?? input.errorVars;
  const vars = rawVars && typeof rawVars === 'object' && !Array.isArray(rawVars) ? { ...rawVars } : {};
  const raw = String(input.message ?? input.error ?? '').trim();
  return { code, vars, raw };
}

export function formatError(input, { translate = t, has = hasTranslation } = {}) {
  const { code, vars, raw } = normalizeError(input);
  const key = errorKey(code);
  if (key && has(key)) return translate(key, vars);
  const generic = translate('err_unknown');
  return raw ? `${generic} — ${raw}` : generic;
}
