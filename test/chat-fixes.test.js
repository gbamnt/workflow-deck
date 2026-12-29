import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertEditableFolder, blockedEditReason } from '../server/chat/paths.js';
import { runBackupHook } from '../server/chat/backup-hook.js';
import { finalizeTurnChanges, undoTurn } from '../server/chat/undo.js';
import { createChatStore } from '../server/chat/store.js';
import { createChatService } from '../server/chat/service.js';
import { buildBackupHookCommand, createRunner } from '../server/agents/runner.js';
import { createProviders } from '../server/agents/providers.js';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const BACKUP_HOOK = fileURLToPath(new URL('../server/chat/backup-hook.js', import.meta.url));
const tick = () => new Promise((resolveFn) => setTimeout(resolveFn, 20));

function flipDriveCase(filePath) {
  if (/^[A-Z]:/.test(filePath)) return `${filePath[0].toLowerCase()}${filePath.slice(1)}`;
  if (/^[a-z]:/.test(filePath)) return `${filePath[0].toUpperCase()}${filePath.slice(1)}`;
  return filePath;
}

function runHookProcess(scriptPath, { stdin, rootDir, undoDir }) {
  return new Promise((resolveFn, rejectFn) => {
    const child = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, WD_EDIT_ROOT: rootDir, WD_UNDO_DIR: undoDir },
      windowsHide: true,
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', rejectFn);
    child.on('close', (code) => resolveFn({ code, stderr }));
    child.stdin.end(stdin);
  });
}

// Item 1: backup-hook.js must exit 2 even when argv[1] drive/path case differs or input fails
test('backup-hook CLI executes with different path case on Windows and exits 2 on block or invalid JSON', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix1-'));
  try {
    const project = join(sandbox, 'proj');
    const outside = join(sandbox, 'outside.txt');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(project, { recursive: true });
    writeFileSync(outside, 'secret', 'utf8');

    const hookPath = process.platform === 'win32' ? flipDriveCase(BACKUP_HOOK) : BACKUP_HOOK;
    const blocked = await runHookProcess(hookPath, {
      stdin: JSON.stringify({ tool_input: { file_path: outside } }),
      rootDir: project,
      undoDir,
    });
    assert.equal(blocked.code, 2);

    const invalidJson = await runHookProcess(hookPath, {
      stdin: '{not-json',
      rootDir: project,
      undoDir,
    });
    assert.equal(invalidJson.code, 2);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Items 2 & 14: NTFS ADS, 8.3 short names, trailing dots/spaces, Windows device names, UNC paths
test('blocks NTFS ADS, 8.3 short names, trailing dots/spaces, Windows device names and UNC paths', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix2-'));
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(join(project, 'src'), { recursive: true });

    const dangerousTargets = [
      join(project, 'CLAUDE.md::$DATA'),
      join(project, 'AGENTS.md::$DATA'),
      join(project, '.mcp.json::$DATA'),
      join(project, 'src', 'app.js:hidden'),
      join(project, 'CLAUDE.md.'),
      join(project, 'AGENTS.md '),
      join(project, '.git.', 'config'),
      join(project, 'CLAUDE~1.MD'),
      join(project, 'NODEMO~1', 'pkg', 'index.js'),
      join(project, 'CON'),
      join(project, 'NUL'),
      join(project, 'PRN'),
      join(project, 'AUX'),
      join(project, 'COM1'),
      join(project, 'LPT1'),
      join(project, 'con.txt'),
      join(project, 'nul.json'),
      join(project, 'src', 'COM9.js'),
      '\\\\server\\share\\file.txt',
      '//server/share/file.txt',
      '\\\\?\\C:\\proj\\file.txt',
    ];

    for (const bad of dangerousTargets) {
      assert.equal(
        runBackupHook({ input: { tool_input: { file_path: bad } }, rootDir: project, undoDir }).allow,
        false,
        `runBackupHook must block ${bad}`,
      );
      assert.ok(blockedEditReason(bad, project), `blockedEditReason must block ${bad}`);
    }

    assert.throws(() => assertEditableFolder('\\\\server\\share'), (err) => err.code === 'chat_edit_folder_refused');
    assert.throws(() => assertEditableFolder('//server/share'), (err) => err.code === 'chat_edit_folder_refused');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 3: A folder that contains Workflow Deck can be edited, and blockedEditReason blocks Workflow Deck itself
test('allows the parent folder of Workflow Deck and still blocks edits inside appRoot', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix3-'));
  try {
    const parent = join(sandbox, 'workspace');
    const fakeApp = join(parent, 'workflow-deck');
    const fakeHome = join(sandbox, 'home');
    mkdirSync(join(fakeApp, 'server', 'chat'), { recursive: true });
    mkdirSync(join(fakeHome, '.claude'), { recursive: true });
    mkdirSync(join(fakeHome, '.workflow-deck'), { recursive: true });

    const opts = {
      home: fakeHome,
      claudeDir: join(fakeHome, '.claude'),
      deckDir: join(fakeHome, '.workflow-deck'),
      appRoot: fakeApp,
    };

    assert.ok(assertEditableFolder(parent, opts));
    assert.ok(
      blockedEditReason(join(fakeApp, 'server', 'chat', 'backup-hook.js'), parent, { appRoot: fakeApp }),
      'must block edits targeting Workflow Deck itself',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Items 4 & 15: Chat conversation text must never leak without token on /api/runs, /api/events, /api/agents, or /api/agents/:id/log
test('chat conversation text never appears without token on runs, SSE events, agents, or agent log routes', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix4-'));
  try {
    const project = join(sandbox, 'proj');
    mkdirSync(project, { recursive: true });
    const SECRET_PROMPT = 'SUPER_SECRET_CHAT_PROMPT_9981';
    const SECRET_ANSWER = 'SUPER_SECRET_CHAT_ANSWER_7742';

    const calls = [];
    const fakeSpawn = (file, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
      calls.push({ file, args, options, child });
      return child;
    };

    const providers = createProviders({ claude: 'claude.exe', codex: null, gemini: null });
    const runner = createRunner({ home: join(sandbox, 'claude-home'), spawn: fakeSpawn, providers });
    const chat = createChatService({
      store: createChatStore({ dir: null }),
      runner,
      undoRoot: join(sandbox, 'undo'),
    });

    const conv = chat.create({ provider: 'claude', folder: project });
    const { turn } = await chat.send(conv.id, { prompt: SECRET_PROMPT });
    const sessionId = turn.runId;
    calls[0].child.stdout.end(JSON.stringify({ result: SECRET_ANSWER, is_error: false }));
    calls[0].child.emit('close', 0);
    await tick();

    const fakeAgents = {
      demo: false,
      snapshot: async () => ({
        agents: [
          {
            id: `s:${sessionId}`,
            kind: 'session',
            provider: 'claude',
            title: SECRET_PROMPT,
            task: SECRET_PROMPT,
            activity: 'done',
          },
        ],
      }),
      log: async (id) => (id === `s:${sessionId}`
        ? { version: '1', lines: [{ kind: 'prompt', text: SECRET_PROMPT }, { kind: 'text', text: SECRET_ANSWER }], tasks: [] }
        : null),
    };

    const app = createApp({
      adapter: createDemoAdapter({ tickMs: 0 }),
      agents: fakeAgents,
      runner,
      chat,
      publicDir: PUBLIC_DIR,
      token: 'tok-secret',
    });
    await new Promise((resolveFn) => app.server.listen(0, '127.0.0.1', resolveFn));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
      // GET /api/runs requires token
      assert.equal((await fetch(`${base}/api/runs`)).status, 403);
      assert.equal((await fetch(`${base}/api/runs`, { headers: { 'x-wd-token': 'tok-secret' } })).status, 200);

      // GET /api/agents/:id/log requires token
      assert.equal((await fetch(`${base}/api/agents/${encodeURIComponent(`s:${sessionId}`)}/log`)).status, 403);
      assert.equal(
        (await fetch(`${base}/api/agents/${encodeURIComponent(`s:${sessionId}`)}/log`, { headers: { 'x-wd-token': 'tok-secret' } })).status,
        200,
      );

      // GET /api/agents without token must not contain chat prompt/answer
      const agentsRes = await fetch(`${base}/api/agents`);
      assert.equal(agentsRes.status, 200);
      const agentsBody = await agentsRes.text();
      assert.equal(agentsBody.includes(SECRET_PROMPT), false);
      assert.equal(agentsBody.includes(SECRET_ANSWER), false);

      // SSE GET /api/events without token must not contain chat prompt/answer
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      let sseText = '';
      try {
        const res = await fetch(`${base}/api/events`, { signal: controller.signal });
        const reader = res.body.getReader();
        while (!(sseText.includes('event: runs') && sseText.includes('event: snapshot') && sseText.includes('event: agents'))) {
          const { value, done } = await reader.read();
          if (done) break;
          sseText += new TextDecoder().decode(value);
        }
      } catch {
        // AbortError after collecting events
      } finally {
        clearTimeout(timeout);
        controller.abort();
      }
      assert.match(sseText, /event: runs/);
      assert.equal(sseText.includes(SECRET_PROMPT), false);
      assert.equal(sseText.includes(SECRET_ANSWER), false);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 5: undoTurn refuses symlinks / directory junctions pointing outside the project folder
test('undoTurn refuses symlinks or directory junctions escaping the project folder', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix5-'));
  try {
    const project = join(sandbox, 'proj');
    const subDir = join(project, 'sub');
    const outsideDir = join(sandbox, 'outside');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(subDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const targetFile = join(subDir, 'a.txt');
    const externalFile = join(outsideDir, 'a.txt');
    writeFileSync(targetFile, 'before', 'utf8');
    writeFileSync(externalFile, 'external-secret', 'utf8');

    assert.equal(runBackupHook({ input: { tool_input: { file_path: targetFile } }, rootDir: project, undoDir }).allow, true);
    writeFileSync(targetFile, 'after', 'utf8');
    finalizeTurnChanges(undoDir);

    // Replace project/sub with a junction (Windows, works without admin) or dir symlink (POSIX) pointing outside
    rmSync(subDir, { recursive: true, force: true });
    symlinkSync(outsideDir, subDir, process.platform === 'win32' ? 'junction' : 'dir');

    assert.throws(() => undoTurn(undoDir, { force: true }), (err) => err.code === 'chat_undo_unsafe');
    assert.equal(readFileSync(externalFile, 'utf8'), 'external-secret');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 6: service.undo blocks during an active turn and startup recovery finalizes interrupted edit turns
test('service.undo rejects active turns with chat_busy and startup recovery finalizes interrupted edits', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix6-'));
  try {
    const project = join(sandbox, 'proj');
    const chatsDir = join(sandbox, 'chats');
    const undoRoot = join(sandbox, 'undo');
    mkdirSync(project, { recursive: true });
    const fileA = join(project, 'a.txt');
    writeFileSync(fileA, 'original', 'utf8');


    const runningRunner = {
      available: true,
      list: () => [{ id: 'run-1', sessionId: '00000000-0000-4000-8000-000000000001', status: 'running', result: '', error: '' }],
      subscribe: () => {},
      stop: () => {},
      async start() {
        return { id: 'run-1', sessionId: '00000000-0000-4000-8000-000000000001', status: 'running', result: '', error: '' };
      },
    };

    const store = createChatStore({ dir: chatsDir });
    const service = createChatService({ store, runner: runningRunner, undoRoot });
    const conv = service.create({ provider: 'claude', folder: project });
    const { turn } = await service.send(conv.id, { prompt: 'Edit a.txt', allowEdit: true });

    // Simulate Claude editing file while turn is still running
    const turnUndoDir = join(undoRoot, conv.id, turn.id);
    assert.equal(runBackupHook({ input: { tool_input: { file_path: fileA } }, rootDir: project, undoDir: turnUndoDir }).allow, true);
    writeFileSync(fileA, 'edited-during-run', 'utf8');

    // Undo while turn is running must fail with chat_busy
    assert.throws(() => service.undo(conv.id, turn.id), (err) => err.code === 'chat_busy');

    // Simulate abrupt restart: fresh store + fresh service
    const idleRunner = { available: true, list: () => [], subscribe: () => {}, stop: () => {}, async start() { throw new Error('unused'); } };
    const recoveredService = createChatService({
      store: createChatStore({ dir: chatsDir }),
      runner: idleRunner,
      undoRoot,
    });
    const recovered = recoveredService.get(conv.id);
    assert.equal(recovered.turns[0].status, 'stopped');
    assert.deepEqual(recovered.turns[0].changes, [{ path: 'a.txt', kind: 'modified' }]);

    const manifest = JSON.parse(readFileSync(join(turnUndoDir, 'manifest.json'), 'utf8'));
    assert.ok(typeof manifest.entries[0].afterHash === 'string' && manifest.entries[0].afterHash.length === 64);

    // Undo now succeeds and restores the original content
    const undone = recoveredService.undo(conv.id, turn.id);
    assert.equal(undone.ok, true);
    assert.equal(readFileSync(fileA, 'utf8'), 'original');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 7: Parallel backup-hook calls do not lose entries or overwrite backup files
test('parallel backup-hook processes preserve every entry and unique backup file', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix7-'));
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(join(project, 'dir1'), { recursive: true });
    mkdirSync(join(project, 'dir2'), { recursive: true });

    const files = [
      { path: join(project, 'dir1', 'same.txt'), content: 'content-dir1' },
      { path: join(project, 'dir2', 'same.txt'), content: 'content-dir2' },
      { path: join(project, 'f1.txt'), content: 'one' },
      { path: join(project, 'f2.txt'), content: 'two' },
      { path: join(project, 'f3.txt'), content: 'three' },
      { path: join(project, 'f4.txt'), content: 'four' },
    ];
    for (const file of files) writeFileSync(file.path, file.content, 'utf8');

    const results = await Promise.all(files.map((file) => runHookProcess(BACKUP_HOOK, {
      stdin: JSON.stringify({ tool_input: { file_path: file.path } }),
      rootDir: project,
      undoDir,
    })));
    for (const res of results) assert.equal(res.code, 0, res.stderr);

    const manifest = JSON.parse(readFileSync(join(undoDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.entries.length, files.length);
    const backupNames = new Set(manifest.entries.map((entry) => entry.backupFile));
    assert.equal(backupNames.size, files.length);

    for (const file of files) {
      const rel = file.path.slice(project.length + 1).replace(/\\/g, '/');
      const entry = manifest.entries.find((item) => item.relativePath === rel);
      assert.ok(entry, `missing manifest entry for ${rel}`);
      assert.equal(readFileSync(join(undoDir, 'files', entry.backupFile), 'utf8'), file.content);
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 8: undoTurn handles a file replaced by a directory without throwing EISDIR
test('undoTurn reports conflict instead of EISDIR when a turn file is replaced by a directory', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix8-'));
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(project, { recursive: true });
    const target = join(project, 'note.txt');

    assert.equal(runBackupHook({ input: { tool_input: { file_path: target } }, rootDir: project, undoDir }).allow, true);
    writeFileSync(target, 'created-by-turn', 'utf8');
    finalizeTurnChanges(undoDir);

    // Replace file with a directory of the same name
    unlinkSync(target);
    mkdirSync(target);

    const conflict = undoTurn(undoDir, { force: false });
    assert.equal(conflict.undone, false);
    assert.deepEqual(conflict.conflicts, ['note.txt']);

    assert.throws(() => undoTurn(undoDir, { force: true }), (err) => err.code === 'chat_undo_non_file' && err.status === 409);
    assert.equal(existsSync(target), true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

// Item 12: Hook command built by runner.js fails closed with exit 2 on missing script or node
test('backup hook shell command fails closed with exit 2 when script does not exist', (t) => {
  const shCheck = spawnSync('sh', ['-c', 'exit 0'], { windowsHide: true });
  if (shCheck.error) {
    t.skip('sh is not available');
    return;
  }

  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix12-'));
  try {
    const missingScript = join(sandbox, 'pasta com espaço e ação', 'inexistente.js');
    const cmd = buildBackupHookCommand(missingScript);
    assert.equal(cmd.includes('\\'), false, 'hook command must use forward slashes');
    assert.match(cmd, /\|\|\s*exit 2$/);

    const res = spawnSync('sh', ['-c', cmd], { input: '{}', encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 2);

    const missingNodeCmd = buildBackupHookCommand(BACKUP_HOOK, join(sandbox, 'no-such-node'));
    const resNode = spawnSync('sh', ['-c', missingNodeCmd], { input: '{}', encoding: 'utf8', windowsHide: true });
    assert.equal(resNode.status, 2);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
