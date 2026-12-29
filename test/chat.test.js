import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertEditableFolder } from '../server/chat/paths.js';
import { runBackupHook } from '../server/chat/backup-hook.js';
import { finalizeTurnChanges, undoTurn } from '../server/chat/undo.js';
import { createChatStore } from '../server/chat/store.js';
import { createChatService } from '../server/chat/service.js';
import { createProviders } from '../server/agents/providers.js';
import { createRunner } from '../server/agents/runner.js';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const tick = () => new Promise((resolveFn) => setTimeout(resolveFn, 20));
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

test('refuses unsafe folders for edit mode (drive root, home, containing ~/.claude or ~/.workflow-deck, Workflow Deck itself)', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-paths-'));
  try {
    const fakeHome = join(sandbox, 'userhome');
    const fakeClaude = join(fakeHome, '.claude');
    const fakeDeck = join(fakeHome, '.workflow-deck');
    const fakeApp = join(sandbox, 'workflow-deck');
    const safeProject = join(sandbox, 'my-project');
    mkdirSync(fakeClaude, { recursive: true });
    mkdirSync(fakeDeck, { recursive: true });
    mkdirSync(fakeApp, { recursive: true });
    mkdirSync(safeProject, { recursive: true });

    const opts = { home: fakeHome, claudeDir: fakeClaude, deckDir: fakeDeck, appRoot: fakeApp };

    // Drive root
    assert.throws(() => assertEditableFolder(parse(sandbox).root, opts), (err) => err.code === 'chat_edit_folder_refused');
    // User home folder
    assert.throws(() => assertEditableFolder(fakeHome, opts), (err) => err.code === 'chat_edit_folder_refused');
    // Parent folder containing ~/.claude and ~/.workflow-deck
    assert.throws(() => assertEditableFolder(sandbox, opts), (err) => err.code === 'chat_edit_folder_refused');
    // ~/.claude itself
    assert.throws(() => assertEditableFolder(fakeClaude, opts), (err) => err.code === 'chat_edit_folder_refused');
    // ~/.workflow-deck itself
    assert.throws(() => assertEditableFolder(fakeDeck, opts), (err) => err.code === 'chat_edit_folder_refused');
    // Workflow Deck project itself
    assert.throws(() => assertEditableFolder(fakeApp, opts), (err) => err.code === 'chat_edit_folder_refused');
    // Regular project folder is allowed
    assert.equal(assertEditableFolder(safeProject, opts), resolve(safeProject));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('backup hook blocks outside folder, .. traversal, protected dirs/files, and backs up existing & new files', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-hook-'));
  try {
    const project = join(sandbox, 'proj');
    const outside = join(sandbox, 'outside.txt');
    const undoDir = join(sandbox, 'undo', 'c1', 't1');
    mkdirSync(join(project, 'src'), { recursive: true });
    mkdirSync(join(project, '.claude'), { recursive: true });
    mkdirSync(join(project, '.git'), { recursive: true });
    writeFileSync(outside, 'secret', 'utf8');
    writeFileSync(join(project, 'src', 'app.js'), 'console.log(1);\n', 'utf8');

    // Outside folder
    assert.equal(runBackupHook({ input: { tool_input: { file_path: outside } }, rootDir: project, undoDir }).allow, false);
    // .. traversal
    assert.equal(runBackupHook({ input: { tool_input: { file_path: join(project, '..', 'outside.txt') } }, rootDir: project, undoDir }).allow, false);
    // Protected dirs & files
    for (const bad of [
      join(project, '.claude', 'settings.json'),
      join(project, '.git', 'config'),
      join(project, '.gemini', 'config.json'),
      join(project, '.agents', 'a.md'),
      join(project, '.agent', 'a.md'),
      join(project, '.vscode', 'settings.json'),
      join(project, 'node_modules', 'pkg', 'index.js'),
      join(project, '.env'),
      join(project, '.env.local'),
      join(project, '.mcp.json'),
      join(project, 'CLAUDE.md'),
      join(project, 'AGENTS.md'),
    ]) {
      assert.equal(runBackupHook({ input: { tool_input: { file_path: bad } }, rootDir: project, undoDir }).allow, false, `must block ${bad}`);
    }

    // Symlink pointing outside (best-effort on platforms that allow symlinks without admin)
    const linkPath = join(project, 'escape-link.txt');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, linkPath);
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode may disallow symlinks
    }
    if (symlinkCreated) {
      assert.equal(runBackupHook({ input: { tool_input: { file_path: linkPath } }, rootDir: project, undoDir }).allow, false);
    }

    // Existing file: allowed and backed up
    const resExisting = runBackupHook({ input: { tool_input: { file_path: join(project, 'src', 'app.js') } }, rootDir: project, undoDir });
    assert.equal(resExisting.allow, true);

    // New file: allowed and recorded as existed: false
    const resNew = runBackupHook({ input: { tool_input: { file_path: join(project, 'src', 'new.js') } }, rootDir: project, undoDir });
    assert.equal(resNew.allow, true);

    const manifest = JSON.parse(readFileSync(join(undoDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.entries.length, 2);
    const existingEntry = manifest.entries.find((e) => e.relativePath.endsWith('app.js'));
    const newEntry = manifest.entries.find((e) => e.relativePath.endsWith('new.js'));
    assert.equal(existingEntry.existed, true);
    assert.equal(readFileSync(join(undoDir, 'files', existingEntry.backupFile), 'utf8'), 'console.log(1);\n');
    assert.equal(newEntry.existed, false);
    assert.equal(newEntry.backupFile, null);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('undo restores modified files, deletes created files, and detects later changes before overwriting', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-undo-'));
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo', 'c1', 't1');
    mkdirSync(project, { recursive: true });
    const modFile = join(project, 'a.txt');
    const newFile = join(project, 'b.txt');
    writeFileSync(modFile, 'before', 'utf8');

    // Simulate PreToolUse hook before edits
    assert.equal(runBackupHook({ input: { tool_input: { file_path: modFile } }, rootDir: project, undoDir }).allow, true);
    assert.equal(runBackupHook({ input: { tool_input: { file_path: newFile } }, rootDir: project, undoDir }).allow, true);

    // Simulate Claude performing the edits
    writeFileSync(modFile, 'after-turn', 'utf8');
    writeFileSync(newFile, 'created-in-turn', 'utf8');

    const changes = finalizeTurnChanges(undoDir);
    assert.equal(changes.length, 2);
    assert.deepEqual(changes.map((c) => c.kind).sort(), ['created', 'modified']);

    // User modifies modFile again after the turn finished -> undo detects conflict
    writeFileSync(modFile, 'user-manual-edit', 'utf8');
    const conflict = undoTurn(undoDir, { force: false });
    assert.equal(conflict.undone, false);
    assert.deepEqual(conflict.conflicts, ['a.txt']);
    assert.equal(readFileSync(modFile, 'utf8'), 'user-manual-edit', 'must not overwrite without force');
    assert.equal(existsSync(newFile), true);

    // With force: true, restores modFile and deletes newFile
    const forced = undoTurn(undoDir, { force: true });
    assert.equal(forced.undone, true);
    assert.equal(readFileSync(modFile, 'utf8'), 'before');
    assert.equal(existsSync(newFile), false);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('Claude arguments differ correctly between read-only mode and edit mode', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-claude-args-'));
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo', 'c1', 't1');
    mkdirSync(project, { recursive: true });

    const calls = [];
    const spawn = (file, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
      const settingsIdx = args.indexOf('--settings');
      const settings = settingsIdx !== -1 ? JSON.parse(readFileSync(args[settingsIdx + 1], 'utf8')) : null;
      const call = { file, args, options, child, settings };
      calls.push(call);
      return child;
    };

    const providers = createProviders({ claude: 'claude.exe', codex: null, gemini: null });
    const runner = createRunner({ home: join(sandbox, 'claude-home'), spawn, providers });

    // Read-only run
    await runner.start({ agent: 'assistant', folder: project, prompt: 'Read README' });
    const ro = calls[0];
    assert.equal(flag(ro, '--tools'), 'Read,Grep,Glob');
    assert.equal(flag(ro, '--permission-mode'), 'dontAsk');
    assert.equal(flag(ro, '--permission-prompts'), 'none');
    assert.ok(ro.args.includes('--restricted'));
    assert.ok(ro.args.includes('--strict-mcp-config'));
    assert.ok(ro.args.includes('--disable-slash-commands'));
    assert.ok(!ro.args.includes('--add-dir'));
    assert.ok(!ro.args.includes('--settings'));
    ro.child.stdout.end(JSON.stringify({ result: 'ok', is_error: false }));
    ro.child.emit('close', 0);
    await tick();

    // Edit mode run (only via internal)
    await runner.start(
      { agent: 'assistant', folder: project, prompt: 'Edit README' },
      { internal: { chat: true, edit: { undoDir } } },
    );
    const ed = calls[1];
    assert.equal(flag(ed, '--tools'), 'Read,Grep,Glob,Edit,Write');
    assert.equal(flag(ed, '--permission-mode'), 'acceptEdits');
    assert.equal(flag(ed, '--permission-prompts'), 'none');
    assert.ok(ed.args.includes('--restricted'));
    assert.ok(ed.args.includes('--strict-mcp-config'));
    assert.ok(ed.args.includes('--disable-slash-commands'));
    assert.ok(!ed.args.includes('--add-dir'));
    assert.ok(!ed.args.join(' ').includes('bypassPermissions'));
    assert.ok(!flag(ed, '--tools').includes('Bash'));
    assert.ok(!flag(ed, '--tools').includes('PowerShell'));
    assert.ok(!flag(ed, '--tools').includes('WebFetch'));
    assert.equal(ed.options.cwd, project);
    assert.equal(ed.options.env.WD_EDIT_ROOT, project);
    assert.equal(ed.options.env.WD_UNDO_DIR, undoDir);
    assert.ok(ed.settings?.hooks?.PreToolUse?.[0]?.matcher === 'Edit|Write');
    assert.match(ed.settings.hooks.PreToolUse[0].hooks[0].command, /backup-hook\.js/);
    ed.child.stdout.end(JSON.stringify({ result: 'edited', is_error: false }));
    ed.child.emit('close', 0);
    await tick();
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('chat API routes require the session token for both reading and writing, and edit mode turns on over HTTP', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-chat-http-'));
  try {
    const project = join(sandbox, 'proj');
    mkdirSync(project, { recursive: true });
    const fakeRunner = {
      available: true,
      list: () => [],
      subscribe: () => {},
      stop: () => {},
      async start() {
        return { id: 'r1', sessionId: '00000000-0000-4000-8000-000000000001', status: 'running', result: '', error: '' };
      },
    };
    const chat = createChatService({
      store: createChatStore({ dir: null }),
      runner: fakeRunner,
      undoRoot: join(sandbox, 'undo'),
    });
    const app = createApp({ adapter: createDemoAdapter({ tickMs: 0 }), chat, publicDir: PUBLIC_DIR, token: 'test-token' });
    await new Promise((resolveFn) => app.server.listen(0, '127.0.0.1', resolveFn));
    const base = `http://127.0.0.1:${app.server.address().port}/api/chat`;
    const call = (path, method = 'GET', body, headers = {}) => fetch(`${base}${path}`, {
      method,
      headers: { 'x-wd-token': 'test-token', origin: new URL(base).origin, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    try {
      // Reading without token is rejected
      assert.equal((await fetch(base)).status, 403);
      // Reading with token succeeds
      const listed = await call('');
      assert.equal(listed.status, 200);
      const listedBody = await listed.json();
      assert.equal(Array.isArray(listedBody.conversations), true);

      // Create a conversation and turn edit mode on
      const created = await (await call('', 'POST', { provider: 'claude', folder: project })).json();
      assert.equal(created.conversation.allowEdit, false);
      const enabled = await call(`/${created.conversation.id}`, 'PUT', { allowEdit: true });
      assert.equal(enabled.status, 200);
      assert.equal((await enabled.json()).conversation.allowEdit, true);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
