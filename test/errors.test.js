import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES } from '../server/errors.js';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';
import { validateFlow } from '../server/flows/model.js';
import { validateSpec, validateAction } from '../server/schedule.js';
import { createFlowEngine } from '../server/flows/engine.js';
import { createFlowStore } from '../server/flows/store.js';
import { createApiError, errorKey, formatError, normalizeError } from '../public/errors.js';
import { hasTranslation, setLanguage, t } from '../public/i18n.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const SERVER_DIR = join(ROOT_DIR, 'server');
const PUBLIC_DIR = join(ROOT_DIR, 'public');

function listJsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...listJsFiles(full));
    else if (entry.name.endsWith('.js')) results.push(full);
  }
  return results;
}

test('every server error code has non-empty translations in both English and Portuguese', () => {
  assert.ok(ERROR_CODES.length > 0);
  for (const code of ERROR_CODES) {
    const key = errorKey(code);
    for (const lang of ['en', 'pt']) {
      assert.equal(hasTranslation(key, lang), true, `missing ${lang} translation for ${code}`);
      setLanguage(lang);
      const text = t(key, { min: 1, max: 10, step: 2, code: 1 });
      assert.ok(text.trim().length > 0 && text !== key, `empty ${lang} translation for ${code}`);
      assert.doesNotMatch(text, /\{\w+\}/, `unresolved placeholder in ${lang} translation for ${code}`);
    }
  }
  for (const lang of ['en', 'pt']) {
    assert.equal(hasTranslation('err_unknown', lang), true, `missing ${lang} fallback translation`);
  }
  setLanguage('en');
});

test('every error code referenced in server/ is registered in ERROR_CODES', () => {
  const registered = new Set(ERROR_CODES);
  const found = new Set();
  const patterns = [
    /new (?:HttpError|NotFoundError|ConflictError|ForbiddenError|ValidationError)\([^;\n]+?,\s*'([a-z][a-z0-9_]+)'/g,
    /\berrorCode:\s*'([a-z][a-z0-9_]+)'/g,
    /\bcode:\s*'([a-z][a-z0-9_]+)'/g,
    /stopRunning\([^,\n]+,[^,\n]+,\s*'([a-z][a-z0-9_]+)'/g,
  ];
  for (const file of listJsFiles(SERVER_DIR)) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        found.add(match[1]);
      }
    }
  }
  for (const code of found) {
    assert.equal(registered.has(code), true, `server code "${code}" is not listed in ERROR_CODES`);
  }
});

test('public/errors.js translates known codes with vars and falls back cleanly for unknown ones', () => {
  const vars = { max: 2 };
  const apiErr = createApiError({ error: 'Already running 2 agents; wait for one to finish', code: 'run_limit_reached', vars });
  vars.max = 99;
  assert.equal(apiErr.code, 'run_limit_reached');
  assert.equal(apiErr.vars.max, 2, 'createApiError copies vars instead of mutating in place');

  setLanguage('pt');
  const ptText = formatError(apiErr);
  assert.match(ptText, /2/);
  assert.doesNotMatch(ptText, /Already running/);

  setLanguage('en');
  const enText = formatError(apiErr);
  assert.match(enText, /2/);

  const unknownPt = (() => {
    setLanguage('pt');
    return formatError(createApiError({ error: 'Disk full', code: 'not_a_real_code' }));
  })();
  assert.match(unknownPt, /Algo deu errado/);
  assert.match(unknownPt, /Disk full/);

  const rawOnly = formatError('Raw failure');
  assert.match(rawOnly, /Algo deu errado/);
  assert.match(rawOnly, /Raw failure/);

  const empty = formatError(null);
  assert.equal(empty, t('err_unknown'));

  const stepObj = { error: 'An earlier step did not finish', errorCode: 'step_dependency_failed', errorVars: null };
  assert.equal(normalizeError(stepObj).code, 'step_dependency_failed');
  assert.match(formatError(stepObj), /passo anterior/);
  setLanguage('en');
});

test('validation helpers attach stable codes and safe vars while keeping English messages', () => {
  assert.throws(
    () => validateFlow({ name: 'Test', folder: 'C:\\proj', steps: [] }),
    (err) => err.code === 'flow_steps_count' && err.vars?.max === 12 && /between 1 and 12/.test(err.message),
  );
  assert.throws(
    () => validateFlow({ name: 'Test', folder: 'C:\\proj', steps: [{ id: 's1', agent: 'assistant', prompt: '   ', after: [] }] }),
    (err) => err.code === 'flow_step_prompt_required' && err.vars?.step === 1 && /Step 1 instruction is required/.test(err.message),
  );
  assert.throws(
    () => validateSpec({ kind: 'daily', time: '99:99' }),
    (err) => err.code === 'schedule_invalid_time' && /HH:mm/.test(err.message),
  );
  assert.throws(
    () => validateAction({ command: '   ', args: '', workdir: '' }),
    (err) => err.code === 'action_command_required' && /command cannot be empty/i.test(err.message),
  );
});

test('HTTP error responses keep English messages and status codes while adding code and vars', async () => {
  const adapter = createDemoAdapter({ tickMs: 0 });
  const app = createApp({ adapter, publicDir: PUBLIC_DIR, token: 'test-token' });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const noToken = await fetch(`${base}/api/workflows/nope/run`, { method: 'POST', headers: { origin: new URL(base).origin } });
    assert.equal(noToken.status, 403);
    const noTokenBody = await noToken.json();
    assert.equal(noTokenBody.error, 'Missing or invalid session token');
    assert.equal(noTokenBody.code, 'invalid_token');

    const missing = await fetch(`${base}/api/workflows/nope/run`, {
      method: 'POST',
      headers: { 'x-wd-token': 'test-token', origin: new URL(base).origin },
    });
    assert.equal(missing.status, 404);
    const missingBody = await missing.json();
    assert.equal(missingBody.error, 'Workflow not found');
    assert.equal(missingBody.code, 'workflow_not_found');

    const listed = await (await fetch(`${base}/api/workflows`)).json();
    const badJson = await fetch(`${base}/api/workflows/${encodeURIComponent(listed.workflows[0].id)}/origin`, {
      method: 'PUT',
      headers: { 'x-wd-token': 'test-token', 'content-type': 'application/json', origin: new URL(base).origin },
      body: '{not-json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error, 'Body must be valid JSON');
    assert.equal(badJsonBody.code, 'invalid_json');
  } finally {
    await app.close();
  }
});

test('flow runs store errorCode alongside English error messages on skipped and stopped steps', async () => {
  const runs = [];
  const runner = {
    available: true,
    list: () => [...runs].reverse(),
    subscribe: () => {},
    stop(id) {
      const target = runs.find((r) => r.id === id);
      if (target) target.status = 'stopped';
    },
    async start() {
      const run = { id: `r${runs.length + 1}`, status: 'running', result: '', error: '', errorCode: null, errorVars: null, costUsd: null };
      runs.push(run);
      return { ...run };
    },
  };
  const engine = createFlowEngine({ runner, store: createFlowStore(), tickMs: 10_000 });
  engine.start();
  try {
    const flow = engine.create({
      name: 'Check',
      folder: process.cwd(),
      steps: [
        { id: 's1', agent: 'assistant', prompt: 'one', after: [] },
        { id: 's2', agent: 'assistant', prompt: 'two', after: ['s1'] },
      ],
    });
    await engine.run(flow.id);
    Object.assign(runs[0], { status: 'failed', error: 'Time limit reached', errorCode: 'run_timeout', errorVars: null });
    await engine.process();
    const finished = engine.snapshot().runs[0];
    assert.equal(finished.steps[0].errorCode, 'run_timeout');
    assert.equal(finished.steps[1].status, 'skipped');
    assert.equal(finished.steps[1].errorCode, 'step_dependency_failed');
  } finally {
    engine.close();
  }
});
