// Sequential team orchestrator for providers without native subagents (Gemini and Codex).
// The chief plans which members to call (capped per turn), each member runs one at a time
// with the normal read-only locks, and the chief synthesizes the final answer.
import { buildFileEditPrompt } from './file-blocks.js';

export const MAX_TEAM_MEMBERS_PER_TURN = 4;
const MAX_MEMBER_FINDING_CHARS = 3200;

function buildPlanPrompt(team, userPrompt, maxMembers) {
  const roster = team.members
    .map((m) => `- ${m.name}: ${m.description || m.name}`)
    .join('\n');
  return [
    `You are the chief of team "${team.label || team.id}".`,
    'Decide which team members should investigate or contribute to the user request below.',
    `Choose at most ${maxMembers} members. Respond ONLY with a JSON array of objects: [{"member":"<exact-name>","task":"<focused task>"}].`,
    'If no member is needed, respond with [].',
    '',
    'Available team members:',
    roster,
    '',
    'User request:',
    userPrompt,
  ].join('\n');
}

function buildMemberPrompt(team, member, userPrompt, task) {
  return [
    `You are "${member.name}" on team "${team.label || team.id}".`,
    `Your chief assigned you this specific task for the user request:`,
    `Task: ${task}`,
    '',
    'Original user request (for context):',
    userPrompt,
    '',
    'Provide a clear, focused answer for your chief.',
  ].join('\n');
}

function buildSynthesisPrompt(team, userPrompt, findings, editToken) {
  const sections = findings.map((item) => {
    const body = item.status === 'done'
      ? (item.result || '(no answer)').slice(0, MAX_MEMBER_FINDING_CHARS)
      : `(failed: ${item.error || item.status})`;
    return `### ${item.member}\n${body}`;
  });
  const parts = [
    `You are the chief of team "${team.label || team.id}".`,
    'Combine the findings from your team members into one clear, unified final answer for the user.',
    '',
    'Original user request:',
    userPrompt,
  ];
  if (sections.length) {
    parts.push('', 'Team member findings:', ...sections);
  }
  if (editToken) {
    parts.push('', buildFileEditPrompt(editToken));
  }
  return parts.join('\n');
}

/** Extracts a JSON delegation array from the chief's planning response. */
export function parseDelegationPlan(text, validMembers, maxMembers = MAX_TEAM_MEMBERS_PER_TURN) {
  const raw = String(text ?? '').trim();
  if (!raw) return { parsed: false, tasks: [] };

  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const bracketStart = raw.indexOf('[');
  const bracketEnd = raw.lastIndexOf(']');
  if (bracketStart !== -1 && bracketEnd > bracketStart) {
    candidates.push(raw.slice(bracketStart, bracketEnd + 1));
  }
  candidates.push(raw);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (!Array.isArray(parsed)) continue;
      const tasks = [];
      for (const item of parsed) {
        const name = typeof item?.member === 'string' ? item.member.trim() : '';
        const task = typeof item?.task === 'string' ? item.task.trim() : '';
        if (!name || !task || !validMembers.has(name)) continue;
        tasks.push({ member: name, task });
        if (tasks.length >= maxMembers) break;
      }
      return { parsed: true, tasks };
    } catch {
      // Try next candidate
    }
  }
  return { parsed: false, tasks: [] };
}

/**
 * Starts an asynchronous sequential team run on Gemini or Codex.
 * Returns a handle with `stop()` that interrupts the active step and prevents any further steps.
 */
export function startOrchestratedTeam({
  runner,
  provider,
  model,
  folder,
  skills,
  prompt,
  team,
  scope = null,
  editToken = '',
  maxMembers = MAX_TEAM_MEMBERS_PER_TURN,
  onProgress = () => {},
  onFinish = () => {},
}) {
  let aborted = false;
  let finished = false;
  let currentRunId = '';
  const membersCalled = [];
  let totalTokens = 0;
  let totalCostUsd = 0;
  let hasCost = false;

  function complete(payload) {
    if (finished) return;
    finished = true;
    currentRunId = '';
    onFinish({
      membersCalled: [...membersCalled],
      tokens: totalTokens,
      costUsd: hasCost ? totalCostUsd : null,
      ...payload,
    });
  }

  async function runStep({ agent, agentDefinition, stepPrompt, label, captureRaw = false, editToken: stepEditToken = '' }) {
    if (aborted) return { status: 'stopped', result: '', error: '', errorCode: null, errorVars: null, _raw: null };
    const started = await runner.start(
      { provider, model, agent, folder, skills, prompt: stepPrompt },
      {
        internal: {
          chat: true,
          label,
          agentDefinition,
          ...(scope ? { scope } : {}),
          ...(captureRaw ? { rawResult: true, editToken: stepEditToken } : {}),
        },
      },
    );
    if (aborted) {
      try { runner.stop(started.id); } catch { /* may already be stopped */ }
      return { status: 'stopped', result: '', error: '', errorCode: null, errorVars: null, _raw: null };
    }
    currentRunId = started.id;

    const done = await new Promise((resolveRun) => {
      let settled = false;
      let unsubscribe = null;
      const check = () => {
        if (settled) return;
        const found = runner.list().find((item) => item.id === started.id);
        if (!found || found.status === 'running') return;
        settled = true;
        if (typeof unsubscribe === 'function') unsubscribe();
        resolveRun(found);
      };
      unsubscribe = runner.subscribe(check);
      check();
    });

    if (currentRunId === started.id) currentRunId = '';
    totalTokens += done.tokens ?? 0;
    if (typeof done.costUsd === 'number') {
      totalCostUsd += done.costUsd;
      hasCost = true;
    }
    const raw = captureRaw ? (runner.consumeRawResult?.(started.id) ?? null) : null;
    return { ...done, _raw: raw };
  }

  async function execute() {
    try {
      // 1. Chief plans which members to call.
      onProgress({ workingMember: team.chief.name, membersCalled: [] });
      const planRun = await runStep({
        agent: team.chief.name,
        agentDefinition: team.chief,
        stepPrompt: buildPlanPrompt(team, prompt, maxMembers),
        label: `[plan] ${prompt.slice(0, 60)}`,
      });
      if (aborted || planRun.status === 'stopped') {
        return complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
      }
      if (planRun.status !== 'done') {
        return complete({
          status: 'failed',
          answer: planRun.result || '',
          error: planRun.error || 'Chief failed to plan team turn',
          errorCode: planRun.errorCode ?? null,
          errorVars: planRun.errorVars ? { ...planRun.errorVars } : null,
        });
      }

      const validMembers = new Map(team.members.map((m) => [m.name, m]));
      const { parsed, tasks } = parseDelegationPlan(planRun.result, validMembers, maxMembers);

      // If the chief answered directly without a JSON plan and edit mode is off, return it directly.
      if (!parsed && !editToken) {
        return complete({
          status: 'done',
          answer: planRun.result || '',
          error: '',
          errorCode: null,
          errorVars: null,
        });
      }

      // 2. Run each chosen member one at a time, read-only.
      const findings = [];
      for (const item of tasks) {
        if (aborted) {
          return complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
        }
        const memberDef = validMembers.get(item.member);
        if (!memberDef) continue;
        if (!membersCalled.includes(memberDef.name)) {
          membersCalled.push(memberDef.name);
        }
        onProgress({ workingMember: memberDef.name, membersCalled: [...membersCalled] });

        const memberRun = await runStep({
          agent: memberDef.name,
          agentDefinition: memberDef,
          stepPrompt: buildMemberPrompt(team, memberDef, prompt, item.task),
          label: `${memberDef.name}: ${item.task.slice(0, 50)}`,
        });
        if (aborted || memberRun.status === 'stopped') {
          return complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
        }
        findings.push({
          member: memberDef.name,
          status: memberRun.status,
          result: memberRun.result || '',
          error: memberRun.error || '',
        });
      }

      // 3. Chief synthesizes the final answer (with file-edit block instructions only here when edit mode is on).
      if (aborted) {
        return complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
      }
      onProgress({ workingMember: team.chief.name, membersCalled: [...membersCalled] });
      const synthRun = await runStep({
        agent: team.chief.name,
        agentDefinition: team.chief,
        stepPrompt: buildSynthesisPrompt(team, prompt, findings, editToken),
        label: prompt.slice(0, 80),
        captureRaw: Boolean(editToken),
        editToken,
      });
      if (aborted || synthRun.status === 'stopped') {
        return complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
      }
      return complete({
        status: synthRun.status,
        answer: synthRun.result || '',
        _raw: synthRun._raw ?? null,
        error: synthRun.error || '',
        errorCode: synthRun.errorCode ?? null,
        errorVars: synthRun.errorVars ? { ...synthRun.errorVars } : null,
      });
    } catch (error) {
      return complete({
        status: aborted ? 'stopped' : 'failed',
        answer: '',
        error: aborted ? '' : (error instanceof Error ? error.message : String(error)),
        errorCode: aborted ? null : (error?.code ?? null),
        errorVars: aborted ? null : (error?.vars ? { ...error.vars } : null),
      });
    }
  }

  // Kick off asynchronously on the next microtask so callers can register the handle first;
  // errors are caught inside execute().
  queueMicrotask(() => {
    if (!aborted && !finished) execute();
  });

  return {
    isFinished: () => finished,
    stop() {
      aborted = true;
      const runToStop = currentRunId;
      currentRunId = '';
      if (runToStop) {
        try { runner.stop(runToStop); } catch { /* ignore */ }
      }
      complete({ status: 'stopped', answer: '', error: '', errorCode: null, errorVars: null });
    },
  };
}
