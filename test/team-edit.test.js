import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatFrontmatterScalar, formatNewAgent, parseBody, parseDefinition, withMemberDetails } from '../server/agents/definitions.js';
import { createClaudeSource } from '../server/agents/source.js';
import { createTeamService } from '../server/agents/team.js';
import { assertSafeAgentsDir, resolveAgentsDir, validateAgentName, validateTeamPrefix } from '../server/agents/team-store.js';
import { createApp } from '../server/app.js';
import { createDemoAdapter } from '../server/adapters/demo.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');

test('validates agent names and refuses Windows reserved names', () => {
  assert.doesNotThrow(() => validateAgentName('ops-chief'));
  assert.doesNotThrow(() => validateAgentName('a'));
  assert.doesNotThrow(() => validateAgentName('a'.repeat(64)));

  for (const bad of ['', 'Upper', '-start', 'has space', 'has_under', 'a/b', '../escape', 'a'.repeat(65)]) {
    assert.throws(() => validateAgentName(bad), (err) => err.code === 'agent_name_invalid', `should reject ${bad}`);
  }
  for (const reserved of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9']) {
    assert.throws(() => validateAgentName(reserved), (err) => err.code === 'agent_name_reserved', `should reject ${reserved}`);
  }
  assert.throws(() => validateTeamPrefix('nul'), (err) => err.code === 'agent_name_reserved');
  assert.throws(() => validateTeamPrefix('Bad!'), (err) => err.code === 'team_prefix_invalid');
  assert.throws(() => validateTeamPrefix('video-ia'), (err) => err.code === 'team_prefix_invalid');
  assert.doesNotThrow(() => validateTeamPrefix('video2'));
});

test('new agent starts with Read, Grep, Glob and rejects newlines in single-line frontmatter', () => {
  const md = formatNewAgent({
    name: 'ops-writer',
    description: 'Writes release notes',
    model: 'sonnet',
    body: 'Write clear release notes.',
  });
  const parsed = parseDefinition(md);
  assert.equal(parsed.name, 'ops-writer');
  assert.equal(parsed.description, 'Writes release notes');
  assert.equal(parsed.model, 'sonnet');
  assert.deepEqual(parsed.tools, ['Read', 'Grep', 'Glob']);

  assert.throws(
    () => formatNewAgent({ name: 'ops-bad', description: 'Line 1\ntools: Bash', model: 'sonnet', body: 'hi' }),
    (err) => err.code === 'agent_frontmatter_multiline',
  );
  assert.throws(
    () => formatNewAgent({ name: 'ops-bad', description: 'Line 1\rtools: Bash', model: 'sonnet', body: 'hi' }),
    (err) => err.code === 'agent_frontmatter_multiline',
  );
});

test('editing member preserves unknown frontmatter fields and tools as-is', () => {
  const original = [
    '---',
    'name: ops-dev',
    'description: Old desc',
    'tools: Read, Grep, Bash',
    'color: cyan',
    'customKey: keep-me',
    'skills:',
    '  - my-skill',
    'model: haiku',
    '---',
    '',
    'Old instructions.',
    '',
  ].join('\n');

  const updated = withMemberDetails(original, {
    description: 'New description',
    model: 'sonnet',
    body: 'New instructions here.',
  });

  assert.match(updated, /^tools: Read, Grep, Bash$/m);
  assert.match(updated, /^color: cyan$/m);
  assert.match(updated, /^customKey: keep-me$/m);
  assert.match(updated, /^skills:\n  - my-skill$/m);
  assert.match(updated, /^description: New description$/m);
  assert.match(updated, /^model: sonnet$/m);
  assert.match(updated, /---\n\nNew instructions here\.\n$/);
  assert.equal(parseBody(updated), 'New instructions here.');

  assert.throws(
    () => withMemberDetails(original, { description: 'Inject\ntools: Bash', model: 'sonnet', body: 'x' }),
    (err) => err.code === 'agent_frontmatter_multiline',
  );
  assert.throws(
    () => withMemberDetails(original, { description: 'Inject\u0085tools: Bash', model: 'sonnet', body: 'x' }),
    (err) => err.code === 'agent_frontmatter_multiline',
  );
});

test('editing multiline description with blank lines and trailing colon keeps valid YAML', () => {
  const original = [
    '---',
    'name: ops-dev',
    'description: |',
    '  First line of old description',
    '',
    '  Second paragraph after blank line',
    'model: haiku',
    '---',
    '',
    'Body.',
    '',
  ].join('\n');

  const updated = withMemberDetails(original, { description: 'Summary:', model: 'sonnet' });
  assert.doesNotMatch(updated, /Second paragraph/);
  assert.match(updated, /^description: "Summary:"$/m);
  assert.match(updated, /^model: sonnet$/m);
  assert.equal(formatFrontmatterScalar('Label:'), '"Label:"');
  assert.equal(parseDefinition(updated).description, 'Summary:');
});

test('create, edit, remove, removeTeam, backup, undo, no-overwrite and symlink protection', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-team-edit-'));
  try {
    const home = join(sandbox, 'claude-home');
    const backupDir = join(sandbox, 'agent-backups');
    const teamFile = join(sandbox, 'team.json');
    const service = createTeamService({ home, folders: async () => [], file: teamFile, backupDir });

    // Create a team
    await service.createTeam({
      prefix: 'ops',
      scope: 'user',
      chief: { suffix: 'chefe', description: 'Chefe da equipe ops', model: 'opus', body: 'Coordene a equipe.' },
      members: [
        { suffix: 'dev', description: 'Desenvolvedor', model: 'sonnet', body: 'Escreva código.' },
        { suffix: 'qa', description: 'Testador', model: 'haiku', body: 'Revise testes.' },
      ],
    });

    const chiefFile = join(home, 'agents', 'ops-chefe.md');
    const devFile = join(home, 'agents', 'ops-dev.md');
    const qaFile = join(home, 'agents', 'ops-qa.md');
    assert.equal(existsSync(chiefFile), true);
    assert.equal(existsSync(devFile), true);
    assert.equal(existsSync(qaFile), true);
    assert.deepEqual(parseDefinition(readFileSync(devFile, 'utf8')).tools, ['Read', 'Grep', 'Glob']);

    // Refuses overwriting existing agent on add
    await assert.rejects(
      () => service.addMember({ teamId: 'ops', scope: 'user', name: 'ops-dev', description: 'Dup', model: 'sonnet', body: 'x' }),
      (err) => err.code === 'agent_already_exists',
    );

    // Edit member: backs up before writing and preserves tools
    await service.editMember('ops-dev', { description: 'Dev senior', model: 'opus', body: 'Nova instrução.' });
    assert.equal(parseDefinition(readFileSync(devFile, 'utf8')).description, 'Dev senior');
    assert.equal(parseDefinition(readFileSync(devFile, 'utf8')).model, 'opus');
    assert.deepEqual(parseDefinition(readFileSync(devFile, 'utf8')).tools, ['Read', 'Grep', 'Glob']);

    // Undo edit restores previous file content
    const snapBeforeUndo = await service.snapshot();
    assert.equal(snapBeforeUndo.canUndo, true);
    await service.undo();
    assert.equal(parseDefinition(readFileSync(devFile, 'utf8')).description, 'Desenvolvedor');
    assert.equal(parseDefinition(readFileSync(devFile, 'utf8')).model, 'sonnet');

    // Change chief
    await service.setChief('ops', 'ops-dev');
    const afterChief = await service.snapshot();
    const opsTeam = afterChief.teams.find((item) => item.id === 'ops');
    assert.equal(opsTeam.chief, 'ops-dev');

    // Remove member moves file to backupDir (never permanently deletes)
    await service.removeMember('ops-qa');
    assert.equal(existsSync(qaFile), false);
    // Undo remove restores the file
    await service.undo();
    assert.equal(existsSync(qaFile), true);

    // Remove whole team moves all files to backupDir, and undo restores them
    await service.removeTeam('ops');
    assert.equal(existsSync(chiefFile), false);
    assert.equal(existsSync(devFile), false);
    assert.equal(existsSync(qaFile), false);
    await service.undo();
    assert.equal(existsSync(chiefFile), true);
    assert.equal(existsSync(devFile), true);
    assert.equal(existsSync(qaFile), true);

    // Symlink escape refusal (best-effort on platforms that allow symlinks)
    const outside = join(sandbox, 'outside.md');
    writeFileSync(outside, '---\nname: ops-link\ndescription: Outside\nmodel: haiku\n---\nhi\n', 'utf8');
    const linkPath = join(home, 'agents', 'ops-link.md');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, linkPath);
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode may disallow symlinks
    }
    if (symlinkCreated) {
      await assert.rejects(
        () => service.editMember('ops-link', { description: 'Hack', model: 'haiku', body: 'x' }),
        (err) => err.code === 'agent_path_unsafe',
      );
      await assert.rejects(
        () => service.removeMember('ops-link'),
        (err) => err.code === 'agent_path_unsafe',
      );
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('plugin agents are read-only and demo mode writes nothing to disk', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-team-plugin-'));
  try {
    const home = join(sandbox, 'claude-home');
    const pluginInstall = join(home, 'plugins', 'cache', 'my-plugin');
    mkdirSync(join(pluginInstall, 'agents'), { recursive: true });
    writeFileSync(
      join(pluginInstall, 'agents', 'plug-helper.md'),
      '---\nname: plug-helper\ndescription: Plugin agent\nmodel: haiku\n---\nbody\n',
      'utf8',
    );
    mkdirSync(join(home, 'plugins'), { recursive: true });
    writeFileSync(
      join(home, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ plugins: { 'my-plugin@mkt': [{ installPath: pluginInstall }] } }),
      'utf8',
    );

    const service = createTeamService({
      home,
      folders: async () => [],
      file: join(sandbox, 'team.json'),
      backupDir: join(sandbox, 'backups'),
    });
    const member = await service.getMember('plug-helper');
    assert.equal(member.readOnly, true);
    assert.equal(member.scope, 'plugin');

    await assert.rejects(
      () => service.editMember('plug-helper', { description: 'Changed', model: 'sonnet', body: 'x' }),
      (err) => err.code === 'agent_read_only',
    );
    await assert.rejects(
      () => service.removeMember('plug-helper'),
      (err) => err.code === 'agent_read_only',
    );

    // Demo mode: writes nothing to disk
    const demoDir = join(sandbox, 'demo-should-not-exist');
    const demoService = createTeamService({
      home: demoDir,
      file: null,
      backupDir: null,
      demo: true,
      load: async () => [
        { name: 'demo-chief', description: 'Chefe demo', model: 'opus', body: 'Lead', scope: 'user', readOnly: false },
        { name: 'demo-dev', description: 'Dev demo', model: 'sonnet', body: 'Code', scope: 'user', readOnly: false },
      ],
    });
    await demoService.editMember('demo-dev', { description: 'Updated in memory', model: 'haiku', body: 'New' });
    assert.equal((await demoService.getMember('demo-dev')).description, 'Updated in memory');
    assert.equal(existsSync(demoDir), false, 'demo mode must never create files on disk');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('team write HTTP routes require the session token and the own page', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-team-http-'));
  try {
    const home = join(sandbox, 'claude-home');
    const team = createTeamService({
      home,
      folders: async () => [],
      file: join(sandbox, 'team.json'),
      backupDir: join(sandbox, 'agent-backups'),
    });
    const app = createApp({
      adapter: createDemoAdapter({ tickMs: 0 }),
      team,
      publicDir: PUBLIC_DIR,
      token: 'test-token',
    });
    await new Promise((resolveFn) => app.server.listen(0, '127.0.0.1', resolveFn));
    const base = `http://127.0.0.1:${app.server.address().port}/api`;
    try {
      const payload = {
        prefix: 'mkt',
        scope: 'user',
        chief: { suffix: 'chefe', description: 'Chefe de marketing', model: 'opus', body: 'Coordene.' },
        members: [{ suffix: 'copy', description: 'Redator', model: 'sonnet', body: 'Escreva.' }],
      };

      // Missing token -> 403
      const noToken = await fetch(`${base}/team/teams`, { method: 'POST', body: JSON.stringify(payload) });
      assert.equal(noToken.status, 403);

      // Token from somewhere that is not the dashboard page -> 403
      const foreign = await fetch(`${base}/team/teams`, {
        method: 'POST',
        headers: { 'x-wd-token': 'test-token', 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(foreign.status, 403);
      assert.equal((await foreign.json()).code, 'cross_origin_blocked');

      // Token from the dashboard page -> 200, with no code
      const ok = await fetch(`${base}/team/teams`, {
        method: 'POST',
        headers: { 'x-wd-token': 'test-token', origin: new URL(base).origin, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(ok.status, 200);
      assert.equal(existsSync(join(home, 'agents', 'mkt-chefe.md')), true);
      assert.equal(existsSync(join(home, 'agents', 'mkt-copy.md')), true);

      // Undo -> 200
      const undoOk = await fetch(`${base}/team/undo`, {
        method: 'POST',
        headers: { 'x-wd-token': 'test-token', origin: new URL(base).origin },
      });
      assert.equal(undoOk.status, 200);
      assert.equal(existsSync(join(home, 'agents', 'mkt-chefe.md')), false);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('source setSetup and setModel back up files, block plugins/symlinks, and forbid tool escalation', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-source-sec-'));
  try {
    const home = join(sandbox, 'claude-home');
    const backupDir = join(sandbox, 'agent-backups');
    const project = join(sandbox, 'proj');
    const pluginDir = join(home, 'plugins', 'cache', 'plug', 'agents');
    mkdirSync(join(home, 'agents'), { recursive: true });
    mkdirSync(join(project, '.claude', 'agents'), { recursive: true });
    mkdirSync(pluginDir, { recursive: true });

    const userAgent = join(home, 'agents', 'helper.md');
    writeFileSync(userAgent, '---\nname: helper\ndescription: Helper\ntools: Read, Grep\nmodel: haiku\n---\nBody\n', 'utf8');
    writeFileSync(join(pluginDir, 'plug-bot.md'), '---\nname: plug-bot\ndescription: Plug\ntools: Read\nmodel: haiku\n---\nBody\n', 'utf8');

    const source = createClaudeSource({ home, backupDir });

    // Refuses granting tools the agent did not already have or clearing to all tools
    await assert.rejects(
      () => source.setSetup('helper', project, { tools: ['Read', 'Bash'], skills: [] }),
      (err) => err.code === 'setup_tools_escalation',
    );
    await assert.rejects(
      () => source.setSetup('helper', project, { tools: [], skills: [] }),
      (err) => err.code === 'setup_tools_escalation',
    );

    // Narrowing tools is allowed and creates a backup in backupDir
    await source.setSetup('helper', project, { tools: ['Read'], skills: ['tdd'] });
    assert.deepEqual(parseDefinition(readFileSync(userAgent, 'utf8')).tools, ['Read']);
    assert.ok(readdirSync(backupDir).length >= 1);

    // Symlink in project .claude/agents is refused
    const outside = join(sandbox, 'outside.md');
    writeFileSync(outside, '---\nname: linked\ndescription: Out\ntools: Read\nmodel: haiku\n---\nBody\n', 'utf8');
    let symlinkCreated = false;
    try {
      symlinkSync(outside, join(project, '.claude', 'agents', 'linked.md'));
      symlinkCreated = true;
    } catch { /* platform without symlink privileges */ }
    if (symlinkCreated) {
      await assert.rejects(
        () => source.setSetup('linked', project, { tools: ['Read'], skills: [] }),
        (err) => err.code === 'agent_path_unsafe',
      );
    }

    // Plugin agent via project folder symlink or plugins dir is refused
    const fakeProjPlugin = join(sandbox, 'plugins', 'p1', '.claude', 'agents');
    mkdirSync(fakeProjPlugin, { recursive: true });
    writeFileSync(join(fakeProjPlugin, 'plug-a.md'), '---\nname: plug-a\ndescription: Plug\ntools: Read\nmodel: haiku\n---\nBody\n', 'utf8');
    await assert.rejects(
      () => source.setSetup('plug-a', join(sandbox, 'plugins', 'p1'), { tools: ['Read'], skills: [] }),
      (err) => err.code === 'agent_read_only',
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('refuses symlinked .claude or .claude/agents dirs and sensitive folders before mkdir', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-dir-sec-'));
  try {
    const home = join(sandbox, 'claude-home');
    const project = join(sandbox, 'proj');
    const outside = join(sandbox, 'outside');
    mkdirSync(home, { recursive: true });
    mkdirSync(project, { recursive: true });
    mkdirSync(outside, { recursive: true });

    // Sensitive folders are rejected for project scope
    assert.throws(() => resolveAgentsDir({ home, scope: 'project', folder: home }), (err) => err.code === 'chat_edit_folder_refused');
    assert.throws(() => resolveAgentsDir({ home, scope: 'project', folder: homedir() }), (err) => err.code === 'chat_edit_folder_refused');
    // Arbitrary directories outside authorized roots are rejected
    assert.throws(() => assertSafeAgentsDir(outside, { home }), (err) => err.code === 'agent_path_unsafe');

    // Symlinked .claude directory inside project is rejected
    let dirLinkCreated = false;
    try {
      symlinkSync(outside, join(project, '.claude'), 'dir');
      dirLinkCreated = true;
    } catch { /* platform without symlink privileges */ }
    if (dirLinkCreated) {
      assert.throws(
        () => resolveAgentsDir({ home, scope: 'project', folder: project }),
        (err) => err.code === 'agent_path_unsafe',
      );
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('undo protects manual edits, keeps history on partial conflict, restores original filename, preserves setChief, and avoids backup collisions', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-undo-hard-'));
  try {
    const home = join(sandbox, 'claude-home');
    const backupDir = join(sandbox, 'agent-backups');
    const teamFile = join(sandbox, 'team.json');
    const projA = join(sandbox, 'proj-a');
    const projB = join(sandbox, 'proj-b');
    mkdirSync(join(home, 'agents'), { recursive: true });
    mkdirSync(join(projA, '.claude', 'agents'), { recursive: true });
    mkdirSync(join(projB, '.claude', 'agents'), { recursive: true });

    // Agent whose filename differs from its frontmatter `name:`
    const customFile = join(home, 'agents', 'apelido.md');
    writeFileSync(customFile, '---\nname: ops-custom\ndescription: Chefe ops\nmodel: opus\n---\nOriginal\n', 'utf8');
    writeFileSync(join(home, 'agents', 'ops-dev.md'), '---\nname: ops-dev\ndescription: Dev\nmodel: sonnet\n---\nDev\n', 'utf8');

    const service = createTeamService({ home, folders: async () => [projA, projB], file: teamFile, backupDir });

    // Edit ops-custom (stored in apelido.md), then change chief via setChief
    await service.editMember('ops-custom', { description: 'Chefe editado', model: 'haiku', body: 'Alterado' });
    await service.setChief('ops', 'ops-dev');

    // Manual edit after editMember blocks undo with team_undo_conflict and preserves history
    const editedContent = readFileSync(customFile, 'utf8');
    writeFileSync(customFile, `${editedContent}\nManual note\n`, 'utf8');
    await assert.rejects(() => service.undo(), (err) => err.code === 'team_undo_conflict');
    assert.match(readFileSync(customFile, 'utf8'), /Manual note/);
    assert.equal((await service.snapshot()).canUndo, true);

    // Once manual edit matches again, undo restores into apelido.md (no ops-custom.md duplicate) AND keeps setChief
    writeFileSync(customFile, editedContent, 'utf8');
    await service.undo();
    assert.equal(existsSync(join(home, 'agents', 'ops-custom.md')), false);
    assert.equal(parseDefinition(readFileSync(customFile, 'utf8')).description, 'Chefe ops');
    assert.equal((await service.snapshot()).teams.find((t) => t.id === 'ops').chief, 'ops-dev');

    // Remove team with two agents in different projects sharing the same basename `bot.md`
    const botA = join(projA, '.claude', 'agents', 'bot.md');
    const botB = join(projB, '.claude', 'agents', 'bot.md');
    writeFileSync(botA, '---\nname: dup-chief\ndescription: Chefe dup\nmodel: opus\n---\nBody A\n', 'utf8');
    writeFileSync(botB, '---\nname: dup-worker\ndescription: Worker dup\nmodel: sonnet\n---\nBody B\n', 'utf8');
    await service.removeTeam('dup');
    assert.equal(existsSync(botA), false);
    assert.equal(existsSync(botB), false);

    // Partial conflict on undo (2nd member already exists) must NOT restore 1st member nor drop history
    writeFileSync(botB, '---\nname: dup-worker\ndescription: Conflict\nmodel: haiku\n---\nNew\n', 'utf8');
    await assert.rejects(() => service.undo(), (err) => err.code === 'agent_already_exists');
    assert.equal(existsSync(botA), false, 'first file must not be partially restored on conflict');
    assert.equal((await service.snapshot()).canUndo, true, 'history entry must be preserved on conflict');

    // After removing the conflicting file, undo restores both distinct files intact
    rmSync(botB);
    await service.undo();
    assert.match(readFileSync(botA, 'utf8'), /Body A/);
    assert.match(readFileSync(botB, 'utf8'), /Body B/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
