import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSpec, computeNext, ValidationError } from '../server/schedule.js';

const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0);

test('validateSpec normalizes a daily spec and fills defaults', () => {
  const spec = validateSpec({ kind: 'daily', time: '09:30' }, at(2026, 12, 11, 8, 0));
  assert.equal(spec.kind, 'daily');
  assert.equal(spec.time, '09:30');
  assert.equal(spec.daysInterval, 1);
  assert.equal(spec.date, '2026-12-11');
});

test('validateSpec rejects unknown kinds and bad times', () => {
  assert.throws(() => validateSpec({ kind: 'hourly', time: '09:00' }), ValidationError);
  assert.throws(() => validateSpec({ kind: 'daily', time: '25:00' }), ValidationError);
  assert.throws(() => validateSpec({ kind: 'daily', time: '9:00' }), ValidationError);
  assert.throws(() => validateSpec(null), ValidationError);
});

test('validateSpec requires at least one valid weekday for weekly', () => {
  assert.throws(() => validateSpec({ kind: 'weekly', time: '08:00', daysOfWeek: [] }), ValidationError);
  assert.throws(() => validateSpec({ kind: 'weekly', time: '08:00', daysOfWeek: ['Funday'] }), ValidationError);
  const spec = validateSpec({ kind: 'weekly', time: '08:00', daysOfWeek: ['Thu', 'Mon', 'Mon'] });
  assert.deepEqual(spec.daysOfWeek, ['Mon', 'Thu']);
});

test('validateSpec bounds interval and daysInterval', () => {
  assert.throws(() => validateSpec({ kind: 'interval', time: '08:00', everyMinutes: 0 }), ValidationError);
  assert.throws(() => validateSpec({ kind: 'interval', time: '08:00', everyMinutes: 1441 }), ValidationError);
  assert.throws(() => validateSpec({ kind: 'daily', time: '08:00', daysInterval: 400 }), ValidationError);
  assert.equal(validateSpec({ kind: 'interval', time: '08:00', everyMinutes: 15 }).everyMinutes, 15);
});

test('validateSpec rejects a one-time run in the past', () => {
  const now = at(2026, 12, 11, 10, 0);
  assert.throws(() => validateSpec({ kind: 'once', date: '2026-12-11', time: '09:00' }, now), ValidationError);
  assert.throws(() => validateSpec({ kind: 'once', date: '2026-02-30', time: '09:00' }, now), ValidationError);
  assert.equal(validateSpec({ kind: 'once', date: '2026-12-12', time: '09:00' }, now).date, '2026-12-12');
});

test('computeNext daily picks today if still ahead, otherwise tomorrow', () => {
  const spec = { kind: 'daily', time: '09:00', daysInterval: 1 };
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 8, 0)), at(2026, 12, 11, 9, 0));
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 9, 0)), at(2026, 12, 12, 9, 0));
});

test('computeNext weekly finds the next matching weekday', () => {
  // 2026-12-11 is a Friday
  const spec = { kind: 'weekly', time: '08:30', daysOfWeek: ['Mon', 'Thu'] };
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 12, 0)), at(2026, 12, 14, 8, 30));
});

test('computeNext once returns null after the moment has passed', () => {
  const spec = { kind: 'once', date: '2026-12-12', time: '14:00' };
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 12, 0)), at(2026, 12, 12, 14, 0));
  assert.equal(computeNext(spec, at(2026, 12, 12, 14, 1)), null);
});

test('computeNext interval stays on the start-time grid', () => {
  const spec = { kind: 'interval', time: '08:00', everyMinutes: 30 };
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 10, 10)), at(2026, 12, 11, 10, 30));
  assert.deepEqual(computeNext(spec, at(2026, 12, 11, 10, 30)), at(2026, 12, 11, 11, 0));
});
