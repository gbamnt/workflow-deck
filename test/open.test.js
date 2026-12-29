import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answer, listModels, runTool } from '../server/agents/open.js';

const reply = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'wd-open-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'app'));
  writeFileSync(join(root, 'app', 'note.txt'), 'blue');
  writeFileSync(join(root, 'app', '.env'), 'KEY=1');
  writeFileSync(join(root, 'secret.txt'), 'outside');
  return join(root, 'app');
}

test('lists the models of the servers that answer', async () => {
  const fetch = async (url) => {
    if (!url.includes('11434')) throw new Error('off');
    return reply({ data: [{ id: 'qwen:4b' }, { id: 'nomic-embed' }] });
  };
  assert.deepEqual(await listModels({ env: {}, fetch }), ['ollama/qwen:4b']);
});

test('the file tools stay inside the project and away from secrets', (t) => {
  const app = project(t);
  assert.equal(runTool('read_file', { path: 'note.txt' }, [app]), 'blue');
  assert.match(runTool('read_file', { path: '../secret.txt' }, [app]), /Refused/);
  assert.match(runTool('read_file', { path: '.env' }, [app]), /Refused/);
  assert.match(runTool('list_files', { path: '.' }, [app]), /note\.txt/);
});

test('runs the tool a model asks for and returns its final text', async (t) => {
  const app = project(t);
  const sent = [];
  const fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return sent.length === 1
      ? reply({ choices: [{ message: { tool_calls: [{ id: '1', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] } }] })
      : reply({ choices: [{ message: { content: '<think>x</think>It is blue.' } }], usage: { completion_tokens: 4 } });
  };
  const result = await answer({ system: 's', prompt: 'p', model: 'ollama/qwen:4b', folders: [app] }, { env: {}, fetch });
  assert.deepEqual(result, { ok: true, response: 'It is blue.', tokens: 4, error: '' });
  assert.equal(sent[1].messages.at(-1).content, 'blue');
  assert.equal(sent[0].model, 'qwen:4b');
});

test('a model without tools is asked again without them', async () => {
  let calls = 0;
  const fetch = async (_url, options) => {
    calls += 1;
    return JSON.parse(options.body).tools ? reply({ error: 'does not support tools' }, 400) : reply({ choices: [{ message: { content: 'ok' } }] });
  };
  const result = await answer({ system: 's', prompt: 'p', model: 'ollama/tiny', folders: ['.'] }, { env: {}, fetch });
  assert.equal(result.response, 'ok');
  assert.equal(calls, 2);
});
