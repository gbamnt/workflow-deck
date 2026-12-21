import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError, NotFoundError } from './errors.js';
import { validateAction, validateSpec, ValidationError } from './schedule.js';
import { mergeNested, scheduledProject } from './agents/projects.js';
import { workflowFolder } from './terminal.js';
import { createOriginResolver } from './origin.js';

const MAX_BODY_BYTES = 16 * 1024;
const HEARTBEAT_MS = 25_000;
const AGENTS_POLL_MS = 1500;
const BOARD_ORIGINS = new Set(['ai', 'script']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const hostnameOf = (host) => {
  if (!host) return '';
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.split(':')[0];
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve(null);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

export function createApp({ adapter, agents = null, runner = null, origins = createOriginResolver(), publicDir, version = '0.0.0', pollMs = 3000, catalog = null, terminal = null, flows = null, backup = () => {}, usage = null, usageMs = 15_000, token = randomBytes(24).toString('hex') }) {
  let state = { workflows: [], error: null, loaded: false };
  let serialized = '';
  let refreshing = null;
  let poller = null;
  let agentsPoller = null;
  let agentsState = { agents: [], error: null };
  let agentsSerialized = '';
  let agentsRefreshing = null;
  const clients = new Set();

  const runsSnapshot = () => ({ available: Boolean(runner?.available), runs: runner?.list() ?? [] });
  const runsFrame = () => `event: runs\ndata: ${JSON.stringify(runsSnapshot())}\n\n`;
  runner?.subscribe(() => { for (const client of clients) client.write(runsFrame()); });

  const flowsFrame = () => `event: flows\ndata: ${JSON.stringify(flows.snapshot())}\n\n`;

  /** The person's own workflows also appear on the board, grouped with the agents of the same project. */
  function placeOnBoard(workflows) {
    const placed = workflows.map((workflow) => {
      if (!BOARD_ORIGINS.has(workflow.origin.type)) return workflow;
      if (workflow.readOnly && workflow.origin.type !== 'ai') return workflow;
      if (workflow.projectDir) return workflow;
      return { ...workflow, ...scheduledProject(workflowFolder(workflow), workflow.origin.label) };
    });
    return mergeNested(placed);
  }

  const snapshot = () => ({
    source: { id: adapter.id, label: adapter.label, demo: adapter.demo },
    serverTime: new Date().toISOString(),
    error: state.error,
    workflows: state.workflows,
  });

  function broadcast(force = false) {
    const next = JSON.stringify({ error: state.error, workflows: state.workflows });
    if (!force && next === serialized) return;
    serialized = next;
    const frame = `event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const client of clients) client.write(frame);
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const workflows = placeOnBoard((await adapter.list()).map((workflow) => ({ ...workflow, origin: origins.resolve(workflow) })));
        state = { workflows, error: null, loaded: true };
      } catch (error) {
        state = { ...state, error: error instanceof Error ? error.message : String(error), loaded: true };
      } finally {
        refreshing = null;
      }
      broadcast();
    })();
    return refreshing;
  }

  const agentsSnapshot = () => ({ demo: Boolean(agents?.demo), ...agentsState });
  const agentsFrame = () => `event: agents\ndata: ${JSON.stringify(agentsSnapshot())}\n\n`;

  function refreshAgents() {
    if (!agents) return Promise.resolve();
    agentsRefreshing ??= (async () => {
      try {
        agentsState = { ...(await agents.snapshot()), error: null };
      } catch (error) {
        agentsState = { ...agentsState, error: error instanceof Error ? error.message : String(error) };
      } finally {
        agentsRefreshing = null;
      }
      const next = JSON.stringify(agentsState);
      if (next === agentsSerialized) return;
      agentsSerialized = next;
      for (const client of clients) client.write(agentsFrame());
    })();
    return agentsRefreshing;
  }

  let usagePoller = null;
  let usageState = { accounts: [] };
  const usageFrame = () => `event: usage\ndata: ${JSON.stringify(usageState)}\n\n`;

  /** A file being rewritten must not take the meters away, so a failure keeps the last numbers. */
  async function refreshUsage() {
    const next = await usage.snapshot().catch(() => usageState);
    if (JSON.stringify(next) === JSON.stringify(usageState)) return;
    usageState = next;
    for (const client of clients) client.write(usageFrame());
  }

  function startPolling() {
    if (usage) usagePoller ??= setInterval(refreshUsage, usageMs);
    if (agents) agentsPoller ??= setInterval(refreshAgents, AGENTS_POLL_MS);
    if (poller) return;
    poller = setInterval(refresh, pollMs);
  }

  function stopPollingIfIdle() {
    if (clients.size === 0 && usagePoller) {
      clearInterval(usagePoller);
      usagePoller = null;
    }
    if (clients.size === 0 && poller) {
      clearInterval(poller);
      poller = null;
    }
    if (clients.size === 0 && agentsPoller) {
      clearInterval(agentsPoller);
      agentsPoller = null;
    }
  }

  function assertSameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return;
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      throw new HttpError(403, 'Bad origin');
    }
    if (originHost !== req.headers.host) throw new HttpError(403, 'Cross-origin request blocked');
  }

  function assertToken(req) {
    const supplied = Buffer.from(String(req.headers['x-wd-token'] ?? ''));
    const expected = Buffer.from(token);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new HttpError(403, 'Missing or invalid session token');
    }
  }

  async function mutate(req, res, action) {
    assertSameOrigin(req);
    assertToken(req);
    await action();
    await refresh();
    sendJson(res, 200, { ok: true, snapshot: snapshot() });
  }

  function assertChange(req) {
    assertSameOrigin(req);
    assertToken(req);
  }

  /** The folder is always worked out here, from what the server already knows about the id. */
  async function openTerminal({ target, id, resume } = {}) {
    if (target === 'workflow') {
      if (!state.loaded) await refresh();
      const workflow = state.workflows.find((item) => item.id === id);
      if (!workflow) throw new NotFoundError('Workflow not found');
      return terminal.open(workflowFolder(workflow));
    }
    await refreshAgents();
    const agent = agentsState.agents.find((item) => item.id === id);
    if (!agent) throw new NotFoundError('Agent not found');
    if (!resume) return terminal.open(agent.projectDir || agent.cwd);
    if (agent.kind !== 'session' || agent.provider !== 'claude') throw new NotFoundError('Only Claude sessions can be continued');
    return terminal.open(agent.cwd, { resume: agent.id.replace(/^s:/, ''), fork: !['done', 'idle'].includes(agent.activity) });
  }

  const runOf = (sessionId) => runner?.list().find((run) => run.sessionId === sessionId) ?? null;

  /** What the agent terminal shows. A session just started by the dashboard may have no file yet. */
  async function agentLog(id, known) {
    if (!agentsState.agents.some((item) => item.id === id)) await refreshAgents();
    const log = await agents.log?.(id, known);
    const run = runOf(id.replace(/^s:/, ''));
    if (!log && !run) throw new NotFoundError('Agent not found');
    return { ...(log ?? { version: '', lines: [], tasks: [] }), run };
  }

  /** A follow-up from the agent terminal. It runs read-only, like every run started here. */
  async function commandAgent(id, { prompt } = {}) {
    await refreshAgents();
    const sessionId = id.replace(/^s:/, '');
    const agent = agentsState.agents.find((item) => item.id === id);
    const mine = runOf(sessionId);
    if (!agent && !mine) throw new NotFoundError('Agent not found');
    if (agent && (agent.kind !== 'session' || agent.provider !== 'claude')) throw new ValidationError('Only Claude sessions take commands');
    return runner.start({
      agent: mine?.agent ?? 'assistant',
      folder: mine?.folder ?? agent.cwd,
      prompt,
      // Sessions the dashboard did not start are copied, never written to.
      resume: { id: sessionId, fork: !mine },
    });
  }

  async function handleApi(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    const [resource, id, sub, subId] = parts;

    if (req.method === 'GET' && resource === 'session' && parts.length === 1) {
      return sendJson(res, 200, { token, version, source: snapshot().source });
    }

    if (req.method === 'GET' && resource === 'workflows' && parts.length === 1) {
      if (!state.loaded) await refresh();
      return sendJson(res, 200, snapshot());
    }

    if (req.method === 'GET' && resource === 'usage' && usage && parts.length === 1) {
      await refreshUsage();
      return sendJson(res, 200, usageState);
    }

    if (req.method === 'GET' && resource === 'catalog' && catalog && parts.length === 1) {
      return sendJson(res, 200, await catalog.list(url.searchParams.get('folder') ?? ''));
    }

    if (req.method === 'POST' && resource === 'terminal' && terminal && parts.length === 1) {
      assertChange(req);
      await openTerminal(await readJsonBody(req) ?? {});
      return sendJson(res, 200, { ok: true, demo: Boolean(terminal.demo) });
    }

    if (resource === 'agents' && agents) {
      if (req.method === 'GET' && sub === 'log' && parts.length === 3) {
        // A conversation is more private than the board, so reading one needs the page's token.
        assertChange(req);
        return sendJson(res, 200, await agentLog(id, url.searchParams.get('v') ?? ''));
      }
      if (req.method === 'POST' && sub === 'command' && parts.length === 3 && runner) {
        assertChange(req);
        const run = await commandAgent(id, await readJsonBody(req) ?? {});
        return sendJson(res, 200, { ok: true, run });
      }
      if (req.method === 'GET' && id === 'definitions' && parts.length === 3) {
        return sendJson(res, 200, { definition: await agents.definition(sub, url.searchParams.get('folder') ?? '') });
      }
      if (req.method === 'PUT' && parts.length === 4 && id === 'definitions' && subId === 'setup') {
        assertChange(req);
        const { folder = '', tools, skills } = await readJsonBody(req) ?? {};
        await agents.setSetup(sub, String(folder), { tools, skills });
        await refreshAgents();
        return sendJson(res, 200, { ok: true, snapshot: agentsSnapshot() });
      }
      if (req.method === 'GET' && parts.length === 1) {
        await refreshAgents();
        return sendJson(res, 200, agentsSnapshot());
      }
      if (req.method === 'PUT' && parts.length === 4 && id === 'definitions' && subId === 'model') {
        assertSameOrigin(req);
        assertToken(req);
        await agents.setModel(sub, (await readJsonBody(req))?.model);
        await refreshAgents();
        return sendJson(res, 200, { ok: true, snapshot: agentsSnapshot() });
      }
    }

    if (resource === 'flows' && flows) {
      if (req.method === 'GET' && parts.length === 1) return sendJson(res, 200, flows.snapshot());
      if (req.method === 'GET' && id === 'runs' && parts.length === 3) {
        // Answers can hold anything the agents read, so a whole run needs the page's token.
        assertChange(req);
        return sendJson(res, 200, { run: flows.getRun(sub) });
      }
      if (req.method === 'POST' && parts.length === 1) {
        assertChange(req);
        return sendJson(res, 200, { ok: true, flow: flows.create(await readJsonBody(req)) });
      }
      if (req.method === 'PUT' && parts.length === 2) {
        assertChange(req);
        return sendJson(res, 200, { ok: true, flow: flows.update(id, await readJsonBody(req)) });
      }
      if (req.method === 'DELETE' && parts.length === 2) {
        assertChange(req);
        flows.remove(id);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && parts.length === 3 && sub === 'run') {
        assertChange(req);
        return sendJson(res, 200, { ok: true, run: await flows.run(id) });
      }
      if (req.method === 'POST' && parts.length === 3 && sub === 'stop') {
        assertChange(req);
        flows.stop(id);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (resource === 'runs' && runner) {
      if (req.method === 'GET' && parts.length === 1) return sendJson(res, 200, runsSnapshot());
      if (req.method === 'GET' && id === 'options' && parts.length === 2) {
        return sendJson(res, 200, await runner.options(url.searchParams.get('folder') ?? ''));
      }
      if (req.method === 'POST' && parts.length === 1) {
        assertSameOrigin(req);
        assertToken(req);
        const run = await runner.start(await readJsonBody(req) ?? {});
        return sendJson(res, 200, { ok: true, run });
      }
      if (req.method === 'DELETE' && parts.length === 2) {
        assertSameOrigin(req);
        assertToken(req);
        runner.stop(id);
        return sendJson(res, 200, { ok: true });
      }
    }

    if (req.method === 'GET' && resource === 'events' && parts.length === 1) {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write('retry: 2000\n\n');
      if (runner) res.write(runsFrame());
      if (flows) res.write(flowsFrame());
      clients.add(res);
      startPolling();
      if (usage) refreshUsage().then(() => { if (clients.has(res)) res.write(usageFrame()); });
      if (!state.loaded) await refresh();
      res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
      // Reading transcripts can take a moment the first time; do not delay the task list for it.
      refreshAgents().then(() => { if (agents && clients.has(res)) res.write(agentsFrame()); });
      const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), HEARTBEAT_MS);
      req.on('close', () => {
        clearInterval(heartbeat);
        clients.delete(res);
        stopPollingIfIdle();
      });
      return undefined;
    }

    if (resource === 'workflows' && id) {
      if (req.method === 'POST' && parts.length === 3 && ['run', 'stop', 'enable', 'disable'].includes(sub)) {
        return mutate(req, res, () => {
          if (sub === 'run') return adapter.run(id);
          if (sub === 'stop') return adapter.stop(id);
          return adapter.setEnabled(id, sub === 'enable');
        });
      }

      if (req.method === 'PUT' && sub === 'origin' && parts.length === 3) {
        return mutate(req, res, async () => {
          if (!state.workflows.some((workflow) => workflow.id === id)) throw new NotFoundError('Workflow not found');
          origins.set(id, (await readJsonBody(req))?.type ?? null);
        });
      }

      if (req.method === 'PUT' && sub === 'actions' && /^\d+$/.test(subId ?? '') && parts.length === 4) {
        return mutate(req, res, async () => {
          const action = validateAction(await readJsonBody(req));
          // With no page open nothing polls, and the backup must hold what the task runs right now.
          await refresh();
          const workflow = state.workflows.find((item) => item.id === id);
          if (!workflow) throw new NotFoundError('Workflow not found');
          await backup(workflow);
          await adapter.setAction(id, Number(subId), action);
        });
      }

      if (sub === 'triggers' && /^\d+$/.test(subId ?? '') && parts.length === 4) {
        const index = Number(subId);
        if (req.method === 'PUT') {
          return mutate(req, res, async () => {
            const body = await readJsonBody(req);
            await adapter.setTrigger(id, index, validateSpec(body));
          });
        }
        if (req.method === 'DELETE') {
          return mutate(req, res, () => adapter.setTrigger(id, index, null));
        }
      }
    }

    throw new NotFoundError('Unknown API route');
  }

  async function serveStatic(res, pathname) {
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    const resolved = normalize(join(publicDir, relative));
    if (!resolved.startsWith(publicDir + sep) || !CONTENT_TYPES[extname(resolved)]) {
      throw new NotFoundError();
    }
    let data;
    try {
      data = await readFile(resolved);
    } catch {
      throw new NotFoundError();
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': CONTENT_TYPES[extname(resolved)],
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!LOCAL_HOSTNAMES.has(hostnameOf(req.headers.host))) throw new HttpError(421, 'Unexpected Host header');
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(res, url.pathname);
      } else {
        throw new HttpError(405, 'Method not allowed');
      }
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message });
      if (error instanceof ValidationError) return sendJson(res, 400, { error: error.message });
      return sendJson(res, 500, { error: error instanceof Error ? error.message : 'Internal error' });
    }
    return undefined;
  });

  return {
    server,
    token,
    refresh,
    broadcastFlows() { if (flows) for (const client of clients) client.write(flowsFrame()); },
    close() {
      if (poller) clearInterval(poller);
      if (agentsPoller) clearInterval(agentsPoller);
      if (usagePoller) clearInterval(usagePoller);
      for (const client of clients) client.end();
      clients.clear();
      adapter.close?.();
      flows?.close();
      runner?.close();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
