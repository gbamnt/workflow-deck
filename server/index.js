#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createOriginResolver } from './origin.js';
import { createApp } from './app.js';
import { createCatalog } from './agents/catalog.js';
import { createDemoUsage, createUsageSource } from './agents/usage.js';
import { findClaude } from './agents/providers.js';
import { createTerminal } from './terminal.js';
import { createDemoAgents, createDemoCatalog } from './agents/demo.js';
import { createClaudeSource } from './agents/source.js';
import { createAntigravitySource } from './agents/antigravity.js';
import { mergeNested } from './agents/projects.js';
import { createDemoRunner, createRunner } from './agents/runner.js';
import { createFlowEngine } from './flows/engine.js';
import { createFlowStore } from './flows/store.js';
import { createDemoAdapter } from './adapters/demo.js';
import { createWindowsAdapter } from './adapters/windows.js';
import { createEmptyAdapter } from './adapters/none.js';
import { combineAdapters, createAntigravityAdapter } from './adapters/antigravity.js';
import { findRunningDeck } from './running.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, '..', 'public');
const { version } = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8'));
const HOST = '127.0.0.1';
const DEFAULT_PORT = 4848;
const PORT_ATTEMPTS = 10;

const HELP = `Workflow Deck ${version}
A live control room for the workflows running and scheduled on your machine.

Usage: workflow-deck [options]

  --demo            Use simulated workflows (works on any OS)
  --port <number>   Port to listen on (default ${DEFAULT_PORT})
  --include-system  Also list Windows system tasks (read-only)
  --no-open         Do not open the browser automatically
  -h, --help        Show this help
`;

function parseArgs(argv) {
  const options = { demo: false, port: DEFAULT_PORT, includeSystem: false, open: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--demo') options.demo = true;
    else if (arg === '--include-system') options.includeSystem = true;
    else if (arg === '--no-open') options.open = false;
    else if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--port') {
      const port = Number(argv[++i]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port needs a number between 1 and 65535');
      options.port = port;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

/** The command a task had before it was edited, so a change can always be undone by hand. */
function backupAction(workflow) {
  const dir = join(homedir(), '.workflow-deck', 'backups');
  mkdirSync(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${workflow.name.replace(/[^\w-]+/g, '_')}.json`;
  writeFileSync(join(dir, name), `${JSON.stringify({ id: workflow.id, actions: workflow.actions }, null, 2)}\n`);
}

function openBrowser(url) {
  const [command, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

function listen(server, port, attemptsLeft) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE' && attemptsLeft > 1) resolve(listen(server, port + 1, attemptsLeft - 1));
      else reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  const running = await findRunningDeck(options.port, { demo: options.demo });
  if (running) {
    process.stdout.write(`Workflow Deck is already running on ${running}\n`);
    if (options.open) openBrowser(running);
    return;
  }

  const geminiConfig = join(homedir(), '.gemini', 'config');
  const antigravityRoot = join(homedir(), '.gemini', 'antigravity');
  const realAdapter = () => {
    const primary = process.platform === 'win32'
      ? createWindowsAdapter({ includeSystem: options.includeSystem })
      : createEmptyAdapter();
    return combineAdapters(primary, [createAntigravityAdapter({ configDir: geminiConfig })]);
  };
  const adapter = options.demo ? createDemoAdapter() : realAdapter();
  // Claude Code can be told to keep its files somewhere else.
  const claudeDir = process.env.CLAUDE_CONFIG_DIR;
  const claudeHome = claudeDir || join(homedir(), '.claude');
  // The board and the runner help each other: runs are labelled, and their folders are suggested.
  let runner = null;
  const agents = options.demo ? createDemoAgents() : createClaudeSource({ home: claudeHome, describe: (id) => runner?.describe(id) });
  const antigravity = options.demo ? null : createAntigravitySource({ root: antigravityRoot });
  const catalog = createCatalog({
    home: claudeHome,
    config: claudeDir ? join(claudeDir, '.claude.json') : join(homedir(), '.claude.json'),
    geminiConfig,
    antigravityRoot,
  });
  const knownFolders = () => [...new Set([...agents.folders(), ...(antigravity?.folders() ?? [])])];
  runner = options.demo ? createDemoRunner() : createRunner({ home: claudeHome, geminiConfig, knownFolders, catalog });
  // Demo mode opens nothing and changes nothing on the computer.
  const terminal = options.demo ? { demo: true, open: async () => {} } : createTerminal({ claude: findClaude() });
  const origins = createOriginResolver({ file: options.demo ? null : join(homedir(), '.workflow-deck', 'origins.json') });
  // Claude and Antigravity sessions appear through their transcripts; ad-hoc non-Claude runs are added here.
  const board = options.demo ? agents : {
    ...agents,
    snapshot: async () => {
      const [claudeSnap, agySnap] = await Promise.all([agents.snapshot(), antigravity.snapshot()]);
      return { agents: mergeNested([...claudeSnap.agents, ...agySnap.agents, ...runner.cards()]) };
    },
    log: async (id, known) => (id.startsWith('g:') ? antigravity.log(id, known) : agents.log(id, known)),
  };
  const usage = options.demo ? createDemoUsage() : createUsageSource({
    home: claudeHome,
    config: claudeDir ? join(claudeDir, '.claude.json') : join(homedir(), '.claude.json'),
    tapDir: process.env.HABBLAUD_USAGE_DIR || join(homedir(), '.habblaud', 'usage'),
    codexHome: process.env.CODEX_HOME || join(homedir(), '.codex'),
    antigravityRoot,
  });
  // Workflows are kept in memory in demo mode, and in the user's own folder otherwise.
  const flowStore = createFlowStore({ dir: options.demo ? null : join(homedir(), '.workflow-deck') });
  let broadcastFlows = () => {};
  const flows = createFlowEngine({ runner, store: flowStore, onChange: () => broadcastFlows() });
  const app = createApp({
    adapter, agents: board, runner, flows, usage, origins, publicDir: PUBLIC_DIR, version, terminal,
    catalog: options.demo ? createDemoCatalog() : catalog,
    backup: options.demo ? undefined : backupAction,
  });
  broadcastFlows = app.broadcastFlows;
  flows.start();
  const port = await listen(app.server, options.port, PORT_ATTEMPTS);
  const url = `http://${HOST}:${port}`;

  process.stdout.write(`Workflow Deck ${version} (${adapter.label})\nListening on ${url}\nPress Ctrl+C to stop.\n`);
  if (options.open) openBrowser(url);

  const shutdown = () => {
    app.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  process.stderr.write(`workflow-deck: ${error.message}\n`);
  process.exit(1);
});
