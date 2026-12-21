import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAntigravitySource, describeAntigravityTool, inferProject, parseArg } from '../server/agents/antigravity.js';
import { combineAdapters, createAntigravityAdapter, parseCronTrigger } from '../server/adapters/antigravity.js';
import { createRunner } from '../server/agents/runner.js';
import { createCatalog } from '../server/agents/catalog.js';
import { createEmptyAdapter } from '../server/adapters/none.js';

function makeTemp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('parseArg decodes JSON-encoded Antigravity tool arguments and falls back cleanly', () => {
  assert.equal(parseArg('"E:\\\\Claude\\\\app.js"'), 'E:\\Claude\\app.js');
  assert.deepEqual(parseArg('[{"status":"done","title":"Step 1"}]'), [{ status: 'done', title: 'Step 1' }]);
  assert.equal(parseArg('plain text'), 'plain text');
});

test('describeAntigravityTool classifies tools, MCP calls and hides raw shell commands', () => {
  const cmd = describeAntigravityTool('run_command', {
    CommandLine: '"curl -H Authorization: Bearer sk-1234567890abcd http://example.com"',
    toolSummary: '"Check API health"',
  });
  assert.equal(cmd.kind, 'running');
  assert.equal(cmd.target, 'Check API health');
  assert.ok(!cmd.target.includes('sk-1234567890'));

  const mcp = describeAntigravityTool('call_mcp_tool', {
    ServerName: '"claude-workspace_solidcraft"',
    ToolName: '"inspect_design"',
  });
  assert.equal(mcp.kind, 'mcp');
  assert.equal(mcp.group, 'mcp');
  assert.equal(mcp.name, 'claude-workspace_solidcraft');
  assert.equal(mcp.target, 'inspect_design');
});

test('createAntigravitySource reads sessions, links subagents, infers project and serves agent terminal logs', async () => {
  const dir = makeTemp('wd-agy-src-');
  try {
    const projectDir = join(dir, 'projects', 'demo-app');
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, 'package.json'), '{}');
    writeFileSync(join(projectDir, 'README.md'), '# Demo\n\nA local demo project.\n');

    const root = join(dir, 'antigravity');
    const mainId = '11111111-1111-4111-8111-111111111111';
    const subId = '22222222-2222-4222-8222-222222222222';
    const mainLogs = join(root, 'brain', mainId, '.system_generated', 'logs');
    const subLogs = join(root, 'brain', subId, '.system_generated', 'logs');
    mkdirSync(mainLogs, { recursive: true });
    mkdirSync(subLogs, { recursive: true });

    const nowIso = new Date().toISOString();
    const filePath = join(projectDir, 'index.js');
    const mainRecords = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: nowIso, content: '<USER_REQUEST>\nFix login token sk-1234567890abcdef\n</USER_REQUEST>' },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: nowIso,
        model: 'gemini-4-neon-medium',
        input_tokens: 1200,
        output_tokens: 300,
        tool_calls: [
          { name: 'update_steps', args: { steps: JSON.stringify([{ status: 'in_progress', title: 'Read code' }, { status: 'pending', title: 'Run tests' }]) } },
          { name: 'read_file', args: { Path: JSON.stringify(filePath) } },
          { name: 'invoke_subagent', args: { TypeName: '"revisor"', Role: '"Code Reviewer"', Prompt: '"Check diff"' } },
        ],
      },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso, content: 'OK' },
      { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso, content: 'file contents' },
      { step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso, content: `Started subagent conversationId: ${subId}` },
    ];
    writeFileSync(join(mainLogs, 'transcript.jsonl'), `${mainRecords.map((r) => JSON.stringify(r)).join('\n')}\n`);

    const subRecords = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: nowIso, content: 'Check diff' },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: nowIso,
        model: 'gemini-4-neon-medium',
        input_tokens: 400,
        output_tokens: 100,
        content: 'Looks good!',
      },
    ];
    writeFileSync(join(subLogs, 'transcript.jsonl'), `${subRecords.map((r) => JSON.stringify(r)).join('\n')}\n`);

    const source = createAntigravitySource({ root });
    const { agents } = await source.snapshot();
    assert.equal(agents.length, 2);

    const main = agents.find((a) => a.id === `g:${mainId}`);
    const sub = agents.find((a) => a.id === `g:${subId}`);
    assert.ok(main);
    assert.ok(sub);
    assert.equal(main.provider, 'gemini');
    assert.equal(main.type, 'Antigravity');
    assert.equal(main.project, 'demo-app');
    assert.equal(main.projectDir, projectDir);
    assert.equal(main.tokens.input, 1200);
    assert.equal(main.tokens.output, 300);
    assert.ok(!main.task.includes('sk-1234567890abcdef'));
    assert.ok(main.task.includes('•••'));

    assert.equal(sub.kind, 'subagent');
    assert.equal(sub.parentId, `g:${mainId}`);
    assert.equal(sub.type, 'revisor');
    assert.equal(sub.activity, 'done');

    const log = await source.log(`g:${mainId}`);
    assert.ok(log.lines.some((line) => line.kind === 'prompt' && line.text.includes('Fix login token')));
    assert.ok(log.lines.some((line) => line.kind === 'step' && line.tool === 'read_file' && line.ok === true));
    assert.deepEqual(log.tasks, [
      { id: '1', subject: 'Read code', status: 'in_progress' },
      { id: '2', subject: 'Run tests', status: 'pending' },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createAntigravitySource returns empty when Antigravity is not installed', async () => {
  const source = createAntigravitySource({ root: join(tmpdir(), 'nonexistent-agy-root-xyz') });
  assert.deepEqual(await source.snapshot(), { agents: [] });
});

test('parseCronTrigger translates daily, weekly and interval cron schedules', () => {
  const now = new Date('2026-12-20T08:00:00');
  const daily = parseCronTrigger('CRON_TZ=America/Sao_Paulo 30 9 * * *', now);
  assert.equal(daily.trigger.kind, 'daily');
  assert.equal(daily.trigger.time, '09:30');
  assert.equal(daily.trigger.editable, false);
  assert.ok(daily.nextRun);

  const weekly = parseCronTrigger('0 14 * * 1-5', now);
  assert.equal(weekly.trigger.kind, 'weekly');
  assert.deepEqual(weekly.trigger.daysOfWeek, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);

  const interval = parseCronTrigger('*/15 * * * *', now);
  assert.equal(interval.trigger.kind, 'interval');
  assert.equal(interval.trigger.everyMinutes, 15);
});

test('createAntigravityAdapter lists scheduled sidecars and combineAdapters keeps them read-only', async () => {
  const dir = makeTemp('wd-agy-sidecars-');
  try {
    const projectDir = join(dir, 'my-proj');
    mkdirSync(projectDir, { recursive: true });
    const sidecarDir = join(dir, 'sidecars', 'daily-radar');
    mkdirSync(sidecarDir, { recursive: true });
    writeFileSync(join(sidecarDir, 'sidecar.json'), JSON.stringify({
      builtin: 'schedule',
      display_name: 'Daily AI Radar',
      description: 'Checks AI news every morning',
      args: ['CRON_TZ=America/Sao_Paulo 0 9 * * *', 'agentapi', 'new-conversation', '--', 'Summarize AI news'],
      agent_permissions: { workspace_uris: [pathToFileURL(projectDir).href] },
    }));
    // Non-schedule sidecar should be ignored.
    const daemonDir = join(dir, 'sidecars', 'ui-helper');
    mkdirSync(daemonDir, { recursive: true });
    writeFileSync(join(daemonDir, 'sidecar.json'), JSON.stringify({ builtin: 'daemon', args: ['node', 'app.js'] }));

    const agy = createAntigravityAdapter({ configDir: dir, now: () => new Date('2026-12-20T08:00:00') });
    const combined = combineAdapters(createEmptyAdapter(), [agy]);
    const list = await combined.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'antigravity:daily-radar');
    assert.equal(list[0].name, 'Daily AI Radar');
    assert.equal(list[0].readOnly, true);
    assert.equal(list[0].origin.type, 'ai');
    assert.equal(list[0].project, 'my-proj');
    assert.equal(list[0].triggers[0].kind, 'daily');
    assert.equal(list[0].triggers[0].time, '09:00');

    assert.throws(() => combined.run('antigravity:daily-radar'), /managed inside Antigravity/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runner and catalog discover Antigravity plugin agents and skills alongside Claude Code ones', async () => {
  const dir = makeTemp('wd-agy-defs-');
  try {
    const claudeHome = join(dir, '.claude');
    const geminiConfig = join(dir, '.gemini-config');
    const projectDir = join(dir, 'proj');
    mkdirSync(join(claudeHome, 'agents'), { recursive: true });
    mkdirSync(join(geminiConfig, 'plugins', 'my-plugin', 'agents'), { recursive: true });
    mkdirSync(join(geminiConfig, 'plugins', 'my-plugin', 'skills', 'agy-skill'), { recursive: true });
    mkdirSync(projectDir, { recursive: true });

    writeFileSync(join(geminiConfig, 'plugins', 'my-plugin', 'agents', 'agy-only.md'), '---\nname: agy-only\ndescription: From Antigravity plugin\n---\nHelp out.');
    writeFileSync(join(geminiConfig, 'plugins', 'my-plugin', 'agents', 'shared.md'), '---\nname: shared\ndescription: From Antigravity\n---\nAgy.');
    writeFileSync(join(claudeHome, 'agents', 'shared.md'), '---\nname: shared\ndescription: From Claude\n---\nClaude.');
    writeFileSync(join(geminiConfig, 'plugins', 'my-plugin', 'skills', 'agy-skill', 'SKILL.md'), '---\nname: agy-skill\ndescription: Antigravity skill description\n---\nBody.');

    const runner = createRunner({ home: claudeHome, geminiConfig, cli: null });
    const opts = await runner.options(projectDir);
    const agyOnly = opts.agents.find((a) => a.name === 'agy-only');
    const shared = opts.agents.find((a) => a.name === 'shared');
    assert.ok(agyOnly);
    assert.equal(agyOnly.description, 'From Antigravity plugin');
    assert.equal(shared.description, 'From Claude');

    const catalog = createCatalog({ home: claudeHome, config: join(dir, '.claude.json'), geminiConfig, antigravityRoot: join(dir, 'agy') });
    const listed = await catalog.list(projectDir);
    assert.ok(listed.skills.some((s) => s.name === 'agy-skill' && s.about === 'Antigravity skill description'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inferProject ignores internal .gemini paths', () => {
  const result = inferProject(['C:\\Users\\gabri\\.gemini\\antigravity\\brain\\abc\\notes.md'], () => false);
  assert.equal(result.name, 'Antigravity');
  assert.equal(result.dir, '');
});
