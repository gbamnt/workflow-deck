import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { createProviders, MAX_EDIT_OUTPUT } from '../server/agents/providers.js';
import { createRunner } from '../server/agents/runner.js';
import { createChatStore } from '../server/chat/store.js';
import { createChatService } from '../server/chat/service.js';
import { applyFileEditBlocks, summarizeFileEditBlocks } from '../server/chat/file-blocks.js';
import { isUncPath, resolveRealTarget } from '../server/chat/paths.js';
import { listFolders } from '../server/folders.js';

const tick = () => new Promise((resolveFn) => setTimeout(resolveFn, 30));

function makeSpawnRecorder() {
  const calls = [];
  const spawn = (file, args, options) => {
    const child = new EventEmitter();
    const stdin = new PassThrough();
    const call = { file, args, options, child, stdinText: '' };
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => { call.stdinText += chunk; });
    Object.assign(child, {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin,
      kill() {},
    });
    calls.push(call);
    return child;
  };
  return { calls, spawn };
}

test('item 1: chat.update rejects while running, active turn uses immutable folder, and applyFileEditBlocks checks assertEditableFolder', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix1-'));
  try {
    const fakeHome = join(sandbox, 'home');
    const fakeClaude = join(fakeHome, '.claude');
    const fakeDeck = join(fakeHome, '.workflow-deck');
    const fakeApp = join(sandbox, 'app');
    const safeProject = join(sandbox, 'proj');
    const undoRoot = join(sandbox, 'undo');
    mkdirSync(fakeClaude, { recursive: true });
    mkdirSync(fakeDeck, { recursive: true });
    mkdirSync(fakeApp, { recursive: true });
    mkdirSync(safeProject, { recursive: true });

    const pathOptions = { home: fakeHome, claudeDir: fakeClaude, deckDir: fakeDeck, appRoot: fakeApp };

    // Direct call to applyFileEditBlocks must refuse non-editable folders (home, .claude, drive root, app)
    const token = 'tok1234567890';
    const sampleBlock = `<<<WD_FILE:${token}:evil.txt\nhacked\nWD_FILE_END:${token}>>>`;
    for (const forbidden of [fakeHome, fakeClaude, fakeDeck, fakeApp, parse(sandbox).root]) {
      const res = applyFileEditBlocks({
        text: sampleBlock,
        token,
        rootDir: forbidden,
        undoDir: join(undoRoot, 'direct'),
        pathOptions,
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'chat_edit_folder_refused');
      assert.equal(existsSync(join(forbidden, 'evil.txt')), false);
    }

    // Active turn blocks chat.update() with chat_busy and ignores any mutated conv.folder
    const { calls, spawn } = makeSpawnRecorder();
    const providers = createProviders({ claude: null, codex: 'codex.exe', gemini: null });
    const runner = createRunner({ home: fakeClaude, spawn, providers });
    const store = createChatStore({ dir: null });
    const chat = createChatService({ store, runner, undoRoot, pathOptions });

    const conv = chat.create({ provider: 'codex', folder: safeProject });
    chat.update(conv.id, { allowEdit: true });
    await chat.send(conv.id, { prompt: 'Create ok.txt' });

    // Attempting to update settings while a turn is running must fail with chat_busy
    assert.throws(
      () => chat.update(conv.id, { folder: fakeHome, allowEdit: false }),
      (err) => err.code === 'chat_busy',
    );

    // Even if store.folder were mutated directly, the active turn must still write only to safeProject
    const stored = store.get(conv.id);
    store.save({ ...stored, folder: fakeHome });

    // Extract the random edit token from stdin prompt
    const codexCall = calls[0];
    await tick();
    const tokenMatch = codexCall.stdinText.match(/<<<WD_FILE:([0-9a-f]+):/);
    assert.ok(tokenMatch, 'expected edit token in codex prompt');
    const turnToken = tokenMatch[1];

    const reply = `Done.\n<<<WD_FILE:${turnToken}:ok.txt\nhello\nWD_FILE_END:${turnToken}>>>`;
    codexCall.child.stdout.write(`${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } })}\n`);
    codexCall.child.stdout.end(`${JSON.stringify({ type: 'turn.completed', usage: { output_tokens: 10 } })}\n`);
    codexCall.child.emit('close', 0);
    await tick();

    assert.equal(existsSync(join(fakeHome, 'ok.txt')), false, 'must never write to mutated forbidden folder');
    assert.equal(readFileSync(join(safeProject, 'ok.txt'), 'utf8'), 'hello');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('item 2: isUncPath covers NT UNC prefix, resolveRealTarget and listFolders reject UNC and UNC symlinks before touching SMB', async () => {
  assert.equal(isUncPath('\\\\server\\share'), true);
  assert.equal(isUncPath('//server/share'), true);
  assert.equal(isUncPath('\\\\?\\UNC\\server\\share'), true);
  assert.equal(isUncPath('\\??\\UNC\\server\\share'), true);
  assert.equal(isUncPath('\\??\\unc\\server\\share\\sub'), true);
  assert.equal(isUncPath('C:\\projects\\app'), false);

  assert.throws(() => resolveRealTarget('\\\\server\\share\\file.txt'), /UNC/);
  assert.throws(() => resolveRealTarget('\\??\\UNC\\server\\share\\file.txt'), /UNC/);

  await assert.rejects(
    () => listFolders('\\\\server\\share'),
    (err) => err.code === 'folder_unc_refused',
  );
  await assert.rejects(
    () => listFolders('\\??\\UNC\\server\\share'),
    (err) => err.code === 'folder_unc_refused',
  );

  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix2-'));
  try {
    const localChild = join(sandbox, 'safe-dir');
    mkdirSync(localChild, { recursive: true });

    // Best-effort symlink tests (Windows without Developer Mode may disallow creating symlinks)
    const uncLink = join(sandbox, 'to-unc');
    const chainA = join(sandbox, 'chain-a');
    let symlinksOk = false;
    try {
      symlinkSync('\\\\nonexistent-unc-host.invalid\\share', uncLink, 'dir');
      symlinkSync(uncLink, chainA, 'dir');
      symlinksOk = true;
    } catch {
      // OS disallowed symlink creation without elevated privileges
    }

    if (symlinksOk) {
      assert.throws(() => resolveRealTarget(uncLink), /UNC/);
      assert.throws(() => resolveRealTarget(chainA), /UNC/);
      assert.throws(() => resolveRealTarget(join(chainA, 'nested', 'file.txt')), /UNC/);

      await assert.rejects(() => listFolders(uncLink), (err) => err.code === 'folder_unc_refused');
      await assert.rejects(() => listFolders(chainA), (err) => err.code === 'folder_unc_refused');

      const listing = await listFolders(sandbox);
      const names = listing.folders.map((f) => f.name);
      assert.ok(names.includes('safe-dir'));
      assert.ok(!names.includes('to-unc'), 'UNC symlink must be excluded from listing');
      assert.ok(!names.includes('chain-a'), 'chained UNC symlink must be excluded from listing');
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('item 3: applyFileEditBlocks rejects conflicting paths in pre-validation and rolls back all writes on mid-loop failure', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix3-'));
  const lockedFile = join(sandbox, 'proj', 'locked.txt');
  try {
    const project = join(sandbox, 'proj');
    const undoDir = join(sandbox, 'undo');
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'existing-file'), 'i am a file', 'utf8');

    const token = 'abcdef123456';

    // Conflict 1: block 1 creates dir/a.txt and block 2 targets dir
    const conflict1 = applyFileEditBlocks({
      text: [
        `<<<WD_FILE:${token}:dir/a.txt`,
        'one',
        `WD_FILE_END:${token}>>>`,
        `<<<WD_FILE:${token}:dir`,
        'two',
        `WD_FILE_END:${token}>>>`,
      ].join('\n'),
      token,
      rootDir: project,
      undoDir: join(undoDir, 'c1'),
    });
    assert.equal(conflict1.ok, false);
    assert.equal(conflict1.errorCode, 'chat_edit_path_refused');
    assert.equal(existsSync(join(project, 'dir')), false);

    // Conflict 2: block 1 targets a and block 2 targets a/b.txt
    const conflict2 = applyFileEditBlocks({
      text: [
        `<<<WD_FILE:${token}:a`,
        'one',
        `WD_FILE_END:${token}>>>`,
        `<<<WD_FILE:${token}:a/b.txt`,
        'two',
        `WD_FILE_END:${token}>>>`,
      ].join('\n'),
      token,
      rootDir: project,
      undoDir: join(undoDir, 'c2'),
    });
    assert.equal(conflict2.ok, false);
    assert.equal(conflict2.errorCode, 'chat_edit_path_refused');
    assert.equal(existsSync(join(project, 'a')), false);

    // Conflict 3: existing ancestor is a regular file
    const conflict3 = applyFileEditBlocks({
      text: `<<<WD_FILE:${token}:existing-file/child.txt\nhello\nWD_FILE_END:${token}>>>`,
      token,
      rootDir: project,
      undoDir: join(undoDir, 'c3'),
    });
    assert.equal(conflict3.ok, false);
    assert.equal(conflict3.errorCode, 'chat_edit_path_refused');

    // Mid-loop write failure: block 1 modifies a.txt, block 2 creates new.txt, block 3 fails on read-only locked.txt -> full rollback
    const aFile = join(project, 'a.txt');
    const newFile = join(project, 'new.txt');
    writeFileSync(aFile, 'original-a', 'utf8');
    writeFileSync(lockedFile, 'original-locked', 'utf8');
    chmodSync(lockedFile, 0o444);

    const midFail = applyFileEditBlocks({
      text: [
        `<<<WD_FILE:${token}:a.txt`,
        'modified-a',
        `WD_FILE_END:${token}>>>`,
        `<<<WD_FILE:${token}:new.txt`,
        'brand-new',
        `WD_FILE_END:${token}>>>`,
        `<<<WD_FILE:${token}:locked.txt`,
        'cannot-write',
        `WD_FILE_END:${token}>>>`,
      ].join('\n'),
      token,
      rootDir: project,
      undoDir: join(undoDir, 'rollback'),
    });

    assert.equal(midFail.ok, false);
    assert.equal(midFail.applied, 0);
    assert.equal(midFail.errorCode, 'chat_edit_write_failed');
    assert.equal(readFileSync(aFile, 'utf8'), 'original-a', 'a.txt must be rolled back to original content');
    assert.equal(existsSync(newFile), false, 'new.txt must be removed on rollback');
    assert.equal(readFileSync(lockedFile, 'utf8'), 'original-locked');
  } finally {
    try { chmodSync(lockedFile, 0o666); } catch { /* ignore */ }
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('item 4: large Gemini edit (>80 KB) writes unredacted file content, summarizes blocks in chat, redacts prose, and refuses overflow', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-fix4-'));
  try {
    const project = join(sandbox, 'proj');
    const undoRoot = join(sandbox, 'undo');
    mkdirSync(project, { recursive: true });

    const { calls, spawn } = makeSpawnRecorder();
    const providers = createProviders({ claude: null, codex: null, gemini: 'agy.exe', geminiModels: () => [] });
    const runner = createRunner({ home: join(sandbox, 'claude-home'), spawn, providers });
    const store = createChatStore({ dir: null });
    const chat = createChatService({ store, runner, undoRoot });

    const conv = chat.create({ provider: 'gemini', folder: project });
    chat.update(conv.id, { allowEdit: true });
    await chat.send(conv.id, { prompt: 'Generate big config' });

    const call1 = calls[0];
    const promptArg = call1.args.find((arg) => arg.startsWith('-p='));
    assert.ok(promptArg, 'expected -p= arg for gemini');
    const tokenMatch = promptArg.match(/<<<WD_FILE:([0-9a-f]+):/);
    assert.ok(tokenMatch, 'expected edit token in gemini prompt');
    const turnToken = tokenMatch[1];

    // Build a > 90 KB file with code containing patterns that redact() would corrupt
    const secretLines = [
      'export const AUTH = "Bearer super_secret_bearer_token";',
      'export const QUERY = "api_key=real_api_key_123&token=real_token_456&password=real_pass&secret=real_sec";',
    ].join('\n');
    const bigBody = `${secretLines}\n${'// padding line for large file test\n'.repeat(2600)}`;
    assert.ok(bigBody.length > 85_000, 'file body must exceed old 80 KB geminiReader cap');

    const responseText = [
      'Updated config (note: Bearer prose_secret_should_be_redacted).',
      `<<<WD_FILE:${turnToken}:src/config.js`,
      bigBody,
      `WD_FILE_END:${turnToken}>>>`,
      'All done!',
    ].join('\n');

    call1.child.stdout.end(JSON.stringify({
      status: 'SUCCESS',
      response: responseText,
      usage: { output_tokens: 1200 },
    }));
    call1.child.emit('close', 0);
    await tick();

    // 1. File on disk has exact unredacted content (> 85 KB)
    const written = readFileSync(join(project, 'src', 'config.js'), 'utf8');
    assert.equal(written, bigBody);
    assert.ok(written.includes('Bearer super_secret_bearer_token'));
    assert.ok(written.includes('api_key=real_api_key_123'));
    assert.ok(!written.includes('•••'));

    // 2. Conversation history summarizes the file block and redacts prose secrets
    const updated = chat.get(conv.id);
    const turn1 = updated.turns[0];
    assert.equal(turn1.status, 'done');
    assert.equal(turn1.editError, '');
    assert.deepEqual(turn1.changes, [{ path: 'src/config.js', kind: 'created' }]);
    assert.ok(turn1.answer.includes('arquivo gravado: src/config.js'), 'chat answer must summarize written file');
    assert.ok(!turn1.answer.includes('padding line for large file test'), 'chat answer must not dump full file content');
    assert.ok(!turn1.answer.includes('prose_secret_should_be_redacted'), 'prose secrets must be redacted');
    assert.ok(!turn1.answer.includes('super_secret_bearer_token'), 'file secrets must never appear in chat');
    assert.ok(turn1.answer.includes('•••'));

    // 3. runner.list() never leaks rawResult or unredacted secrets
    const listedRun = runner.list()[0];
    assert.equal('rawResult' in listedRun, false);
    assert.ok(!listedRun.result.includes('super_secret_bearer_token'));
    assert.ok(!listedRun.result.includes('prose_secret_should_be_redacted'));
    assert.equal(runner.consumeRawResult(listedRun.id), null, 'rawResult must be cleared after consumption');

    // 4. Overflow (> MAX_EDIT_OUTPUT) refuses the whole round and writes nothing
    await chat.send(conv.id, { prompt: 'Generate oversized reply' });
    const call2 = calls[1];
    const promptArg2 = call2.args.find((arg) => arg.startsWith('-p='));
    const token2 = promptArg2.match(/<<<WD_FILE:([0-9a-f]+):/)[1];
    const validPrefix = `<<<WD_FILE:${token2}:should-not-exist.txt\nhello\nWD_FILE_END:${token2}>>>\n`;
    const hugeChunk = 'x'.repeat(MAX_EDIT_OUTPUT + 1024);
    call2.child.stdout.end(JSON.stringify({ status: 'SUCCESS', response: validPrefix + hugeChunk }));
    call2.child.emit('close', 0);
    await tick();

    const afterOverflow = chat.get(conv.id);
    const turn2 = afterOverflow.turns[1];
    assert.equal(turn2.status, 'failed');
    assert.equal(turn2.errorCode, 'chat_edit_block_too_large');
    assert.equal(existsSync(join(project, 'should-not-exist.txt')), false, 'must never write anything on overflow');

    // Sanity check on summarizeFileEditBlocks directly
    assert.equal(
      summarizeFileEditBlocks(`Hi\n<<<WD_FILE:${token2}:a/b.js\ncode\nWD_FILE_END:${token2}>>>\nBye`, token2),
      'Hi\narquivo gravado: a/b.js\nBye',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
