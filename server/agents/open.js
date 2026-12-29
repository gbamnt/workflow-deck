// A small command line for open models, so they run like the other engines. It talks to any OpenAI-compatible
// server (Ollama, OmniRoute, LM Studio) and offers the model two tools, both confined to the project folders.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockedEditReason, isSameOrInside, isUncPath, resolveRealTarget } from '../chat/paths.js';

export const OPEN_SCRIPT = fileURLToPath(import.meta.url);
const MAX_ROUNDS = 8;
const MAX_FILE_BYTES = 40_000;
const MAX_ENTRIES = 200;
const LIST_TIMEOUT_MS = 2500;

/** Where to look for models. Both addresses can be changed, and a key is only ever read from the environment. */
export function servers(env = process.env) {
  return [
    { id: 'ollama', url: env.WD_OLLAMA_URL || 'http://127.0.0.1:11434/v1', key: '' },
    { id: 'api', url: env.WD_OPENAI_URL || 'http://127.0.0.1:20128/v1', key: env.WD_OPENAI_KEY || '' },
  ];
}

const headers = (server) => ({ 'content-type': 'application/json', ...(server.key ? { authorization: `Bearer ${server.key}` } : {}) });

export async function listModels({ env = process.env, fetch = globalThis.fetch } = {}) {
  const found = await Promise.all(servers(env).map(async (server) => {
    try {
      const response = await fetch(`${server.url}/models`, { headers: headers(server), signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
      if (!response.ok) return [];
      const body = await response.json();
      return (body.data ?? []).map((model) => `${server.id}/${model.id}`).filter((id) => !/embed/i.test(id));
    } catch {
      return [];
    }
  }));
  return found.flat();
}

const TOOLS = [
  ['list_files', 'List the files and folders inside a folder of the project.'],
  ['read_file', 'Read a text file of the project.'],
].map(([name, description]) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
}));

/** Secrets and protected folders are refused too: what is read here is sent to the model's server. */
function inside(folders, path) {
  const asked = String(path ?? '').trim() || '.';
  if (isUncPath(asked)) return null;
  const real = resolveRealTarget(resolve(folders[0], asked));
  const root = folders.map((folder) => resolveRealTarget(folder)).find((folder) => isSameOrInside(real, folder));
  if (!root) return null;
  if (isSameOrInside(root, real)) return real;
  return blockedEditReason(real, root, { appRoot: null }) ? null : real;
}

export function runTool(name, args, folders) {
  try {
    const target = inside(folders, args?.path);
    if (!target) return 'Refused: that path is not part of the project.';
    if (name === 'list_files') {
      return readdirSync(target, { withFileTypes: true }).slice(0, MAX_ENTRIES)
        .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).join('\n') || '(empty)';
    }
    if (name === 'read_file') {
      if (!statSync(target).isFile()) return 'Not a file.';
      return readFileSync(target).subarray(0, MAX_FILE_BYTES).toString('utf8');
    }
    return 'Unknown tool.';
  } catch (error) {
    return `Failed: ${error.code ?? error.message}`;
  }
}

const parseArgs = (text) => {
  try { return JSON.parse(text || '{}'); } catch { return {}; }
};

export async function answer({ system, prompt, model, folders }, { env = process.env, fetch = globalThis.fetch } = {}) {
  const [serverId, ...rest] = String(model).split('/');
  const server = servers(env).find((item) => item.id === serverId);
  if (!server || !rest.length) return { ok: false, response: '', tokens: 0, error: 'Choose an open model' };
  const messages = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
  let tools = TOOLS;
  let tokens = 0;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const response = await fetch(`${server.url}/chat/completions`, {
      method: 'POST',
      headers: headers(server),
      body: JSON.stringify({
        model: rest.join('/'), messages, stream: false, ...(tools ? { tools } : {}),
        // Small local models can spend minutes thinking before they answer.
        ...(server.id === 'ollama' ? { reasoning_effort: 'none' } : {}),
      }),
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      // Some models cannot use tools; they can still talk.
      if (tools && response.status === 400 && /tool/i.test(detail)) { tools = null; continue; }
      return { ok: false, response: '', tokens, error: `${response.status}: ${detail}` };
    }
    const body = await response.json();
    tokens += body.usage?.completion_tokens ?? 0;
    const message = body.choices?.[0]?.message ?? {};
    if (!message.tool_calls?.length) {
      const text = String(message.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      return { ok: Boolean(text), response: text, tokens, error: text ? '' : 'The model returned no answer' };
    }
    messages.push(message);
    for (const call of message.tool_calls) {
      messages.push({ role: 'tool', tool_call_id: call.id, content: runTool(call.function?.name, parseArgs(call.function?.arguments), folders) });
    }
  }
  return { ok: false, response: '', tokens, error: 'The model kept using tools without answering' };
}

async function main() {
  if (process.argv.includes('--models')) {
    process.stdout.write((await listModels()).join('\n'));
    return;
  }
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const result = await answer(JSON.parse(input)).catch((error) => ({ ok: false, response: '', tokens: 0, error: error.message }));
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] === OPEN_SCRIPT) await main();
