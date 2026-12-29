// Saves how each agent looks. Only the listed values are accepted, since they end up in the page's styles.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { LOOK_OPTIONS } from '../../public/looks.js';
import { ValidationError } from '../schedule.js';

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _:.-]{0,79}$/u;
const MAX_AGENTS = 500;

export function createLookService({ file = null } = {}) {
  let looks = {};
  if (file) {
    try {
      looks = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') process.stderr.write(`workflow-deck: could not read ${file}: ${error.message}\n`);
    }
  }

  function persist() {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, `${JSON.stringify(looks, null, 2)}\n`, 'utf8');
    renameSync(`${file}.tmp`, file);
  }

  return {
    list: () => ({ looks }),
    set(name, look = {}) {
      const entries = Object.entries(look ?? {});
      const known = entries.every(([field, value]) => Object.hasOwn(LOOK_OPTIONS, field) && LOOK_OPTIONS[field].includes(value));
      if (!NAME.test(String(name)) || !known) throw new ValidationError('That look is not valid', 'look_invalid');
      const { [name]: _old, ...others } = looks;
      if (entries.length && Object.keys(others).length >= MAX_AGENTS) throw new ValidationError('That look is not valid', 'look_invalid');
      looks = entries.length ? { ...others, [name]: Object.fromEntries(entries) } : others;
      persist();
      return { looks };
    },
  };
}
