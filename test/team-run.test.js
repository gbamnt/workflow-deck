import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProviders, TEAM_BUDGET_USD } from '../server/agents/providers.js';
import { createRunner } from '../server/agents/runner.js';
import { createTeamService } from '../server/agents/team.js';
import { createChatStore } from '../server/chat/store.js';
import { createChatService } from '../server/chat/service.js';

const tick = () => new Promise((resolveFn) => setTimeout(resolveFn, 25));
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

function makeTeamSandbox() {
  const sandbox = mkdtempSync(join(tmpdir(), 'wd-team-run-'));
  const home = join(sandbox, 'claude-home');
  const project = join(sandbox, 'proj');
  mkdirSync(join(home, 'agents'), { recursive: true });
  mkdirSync(project, { recursive: true });

  // Member intentionally lists dangerous tools in its .md file; runner MUST strip them!
  writeFileSync(
    join(home, 'agents', 'vid-chief.md'),
    '---\nname: vid-chief\ndescription: Chefe da produção de vídeo\nmodel: opus\ntools: Read, Bash\n---\nCoordene o vídeo.\n',
    'utf8',
  );
  writeFileSync(
    join(home, 'agents', 'vid-writer.md'),
    '---\nname: vid-writer\ndescription: Roteirista\nmodel: sonnet\ntools: Read, Bash, PowerShell, WebFetch, Agent\n---\nEscreva o roteiro.\n',
    'utf8',
  );
  writeFileSync(
    join(home, 'agents', 'vid-critic.md'),
    '---\nname: vid-critic\ndescription: Crítico de qualidade\nmodel: haiku\ntools: Read, Grep\n---\nRevise tudo.\n',
    'utf8',
  );

  return { sandbox, home, project };
}

test('team run gives Agent tool only to chief, confines member tools, raises budget, and records called members', async () => {
  const { sandbox, home, project } = makeTeamSandbox();
  try {
    const calls = [];
    const spawn = (file, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
      const agentsIdx = args.indexOf('--agents');
      const agentsJson = agentsIdx !== -1 ? JSON.parse(readFileSync(args[agentsIdx + 1], 'utf8')) : null;
      const settingsIdx = args.indexOf('--settings');
      const settingsJson = settingsIdx !== -1 ? JSON.parse(readFileSync(args[settingsIdx + 1], 'utf8')) : null;
      calls.push({ file, args, options, child, agentsJson, settingsJson });
      return child;
    };

    const team = createTeamService({ home, folders: async () => [project], file: join(sandbox, 'team.json') });
    const providers = createProviders({ claude: 'claude.exe', codex: 'codex.exe', gemini: null, budgetUsd: 1, teamBudgetUsd: TEAM_BUDGET_USD });
    const runner = createRunner({ home, spawn, providers, teamService: team, teamBudgetUsd: TEAM_BUDGET_USD });
    const chat = createChatService({
      store: createChatStore({ dir: null }),
      runner,
      team,
      undoRoot: join(sandbox, 'undo'),
    });

    // Native runner team mode remains Claude-only (Codex/Gemini use chat's sequential orchestrator)
    const resolvedVid = await team.resolveTeam('vid', project);
    await assert.rejects(
      () => runner.start({ provider: 'codex', agent: 'vid-chief', folder: project, prompt: 'Run native team' }, { internal: { team: resolvedVid } }),
      (err) => err.code === 'team_claude_only',
    );

    // Read-only team run on Claude
    const conv = chat.create({ provider: 'claude', folder: project, team: 'vid' });
    await chat.send(conv.id, { prompt: 'Planeje um vídeo curto' });
    const ro = calls[0];

    assert.equal(flag(ro, '--agent'), 'vid-chief');
    assert.equal(flag(ro, '--tools'), 'Read,Grep,Glob,Agent');
    assert.equal(flag(ro, '--output-format'), 'stream-json');
    assert.ok(ro.args.includes('--verbose'));
    assert.ok(ro.args.includes('--restricted'));
    assert.equal(Number(flag(ro, '--max-budget-usd')), TEAM_BUDGET_USD);
    assert.ok(TEAM_BUDGET_USD > 1);

    // Chief gets Agent restricted strictly to team members and delegation instructions
    assert.deepEqual(ro.agentsJson['vid-chief'].tools, ['Read', 'Grep', 'Glob', 'Agent(vid-critic, vid-writer)']);
    assert.ok(!ro.agentsJson['vid-chief'].tools.includes('Agent'));
    assert.match(ro.agentsJson['vid-chief'].prompt, /vid-writer/);
    assert.match(ro.agentsJson['vid-chief'].prompt, /vid-critic/);

    // Members NEVER get Agent, Bash, PowerShell, WebFetch, Edit, or Write in read-only mode
    for (const memberName of ['vid-writer', 'vid-critic']) {
      const m = ro.agentsJson[memberName];
      assert.ok(m, `member ${memberName} must be in --agents`);
      assert.deepEqual(m.tools, ['Read', 'Grep', 'Glob']);
      assert.ok(!m.tools.includes('Agent'));
      assert.ok(!m.tools.includes('Bash'));
      assert.ok(!m.tools.includes('PowerShell'));
      assert.ok(!m.tools.includes('WebFetch'));
    }
    assert.equal(ro.agentsJson['vid-writer'].model, 'sonnet');
    assert.equal(ro.agentsJson['vid-critic'].model, 'haiku');

    // Simulate stream-json output with Agent calls and final result
    ro.child.stdout.write(`${JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'vid-writer', prompt: 'Write script' } }] },
    })}\n`);
    ro.child.stdout.write(`${JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'vid-critic', prompt: 'Review script' } }] },
    })}\n`);
    ro.child.stdout.end(`${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Roteiro pronto e revisado.',
      total_cost_usd: 0.42,
      usage: { output_tokens: 300 },
    })}\n`);
    ro.child.emit('close', 0);
    await tick();

    const finished = chat.get(conv.id);
    assert.equal(finished.turns[0].status, 'done');
    assert.equal(finished.turns[0].answer, 'Roteiro pronto e revisado.');
    assert.deepEqual(finished.turns[0].membersCalled, ['vid-writer', 'vid-critic']);

    // Edit-mode team run: members get Edit,Write + backup hook applies, still never Agent/Bash/PowerShell/WebFetch
    chat.update(conv.id, { allowEdit: true });
    await chat.send(conv.id, { prompt: 'Salve o roteiro em script.md' });
    const ed = calls[1];
    assert.equal(flag(ed, '--tools'), 'Read,Grep,Glob,Edit,Write,Agent');
    assert.equal(flag(ed, '--permission-mode'), 'acceptEdits');
    assert.ok(ed.args.includes('--restricted'));
    assert.ok(ed.settingsJson?.hooks?.PreToolUse?.[0]?.matcher === 'Edit|Write');
    assert.deepEqual(ed.agentsJson['vid-chief'].tools, ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Agent(vid-critic, vid-writer)']);
    assert.ok(!ed.agentsJson['vid-chief'].tools.includes('Agent'));
    assert.deepEqual(ed.agentsJson['vid-writer'].tools, ['Read', 'Grep', 'Glob', 'Edit', 'Write']);
    assert.ok(!ed.agentsJson['vid-writer'].tools.includes('Agent'));
    ed.child.stdout.end(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Salvo.' })}\n`);
    ed.child.emit('close', 0);
    await tick();

    // Running a team on Codex via chat.send is now allowed and uses the read-only sequential orchestrator
    const codexConv = chat.create({ provider: 'codex', folder: project });
    await chat.send(codexConv.id, { prompt: 'Run team', team: 'vid' });
    await tick();
    const codexPlan = calls[2];
    assert.ok(codexPlan, 'Codex orchestrated team must spawn codex');
    assert.equal(codexPlan.file, 'codex.exe');
    assert.ok(codexPlan.args.includes('read-only'));
    codexPlan.child.stdout.write(`${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Resposta da equipe no Codex.' } })}\n`);
    codexPlan.child.stdout.end(`${JSON.stringify({ type: 'turn.completed', usage: { output_tokens: 40 } })}\n`);
    codexPlan.child.emit('close', 0);
    await tick();
    const codexDone = chat.get(codexConv.id);
    assert.equal(codexDone.turns[0].status, 'done');
    assert.equal(codexDone.turns[0].answer, 'Resposta da equipe no Codex.');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
