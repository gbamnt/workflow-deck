// Chat coordinator: manages conversations, delegates turns to the runner,
// orchestrates Gemini/Codex teams sequentially, and handles edit backups & undo for all providers.
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redact } from '../agents/activity.js';
import { ConflictError, NotFoundError } from '../errors.js';
import { ValidationError } from '../schedule.js';
import { applyFileEditBlocks, buildFileEditPrompt, createEditToken, summarizeFileEditBlocks } from './file-blocks.js';
import { assertEditableFolder } from './paths.js';
import { startOrchestratedTeam } from './team-orchestrator.js';
import { buildTeamPrompt, parseTeamProposal } from './team-proposal.js';
import { finalizeTurnChanges, undoTurn } from './undo.js';

const VALID_PROVIDERS = new Set(['claude', 'codex', 'gemini', 'open']);
const MAX_GEMINI_HISTORY_PROMPT = 18_000;
const MAX_TITLE = 60;
const MAX_DISPLAY_ANSWER = 20_000;

function composeGeminiHistoryPrompt(turns, prompt) {
  const finished = turns.filter((turn) => turn.status === 'done' && turn.answer);
  if (!finished.length) return prompt;
  const budget = Math.max(0, MAX_GEMINI_HISTORY_PROMPT - prompt.length - 120);
  if (budget < 200) return prompt;

  const blocks = [];
  let used = 0;
  for (let i = finished.length - 1; i >= 0; i -= 1) {
    const turn = finished[i];
    const snippet = `User: ${turn.prompt}\nAssistant: ${turn.answer}`;
    if (used + snippet.length + 2 > budget) {
      if (blocks.length === 0) {
        blocks.unshift(snippet.slice(0, budget));
      }
      break;
    }
    blocks.unshift(snippet);
    used += snippet.length + 2;
  }
  if (!blocks.length) return prompt;
  return `Recent conversation:\n${blocks.join('\n\n')}\n\nNew message:\n${prompt}`;
}

function summaryOf(conv) {
  const running = conv.turns.some((turn) => turn.status === 'running');
  return {
    id: conv.id,
    title: conv.title,
    provider: conv.provider,
    model: conv.model,
    agent: conv.agent,
    projectId: conv.projectId || '',
    team: conv.team || '',
    folder: conv.folder,
    allowEdit: conv.allowEdit,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    messageCount: conv.turns.length,
    running,
  };
}

export function createChatService({
  store,
  runner,
  team = null,
  projects = null,
  undoRoot = join(homedir(), '.workflow-deck', 'undo'),
  onChange = () => {},
  pathOptions = {},
  teamCatalog = null,
} = {}) {
  // Active direct turns indexed by runId -> { conversationId, turnId, undoDir, editToken, folder }
  const activeRuns = new Map();
  // Active orchestrated team turns indexed by conversationId -> { turnId, handle }
  const activeOrchestrations = new Map();

  // Mark any turns that were running before a restart as stopped, finalizing any edit backups.
  for (const conv of store.list()) {
    if (conv.turns.some((turn) => turn.status === 'running')) {
      const updated = {
        ...conv,
        updatedAt: new Date().toISOString(),
        turns: conv.turns.map((turn) => {
          if (turn.status !== 'running') return turn;
          const changes = turn.allowEdit
            ? finalizeTurnChanges(join(undoRoot, conv.id, turn.id))
            : (turn.changes ?? []);
          return {
            ...turn,
            status: 'stopped',
            workingMember: '',
            endedAt: new Date().toISOString(),
            error: 'Stopped because the dashboard was closed',
            errorCode: 'dashboard_closed',
            errorVars: null,
            changes,
          };
        }),
      };
      store.save(updated);
    }
  }

  function applyPromptEditsIfEnabled({ status, rawText, rawOverflow = false, editToken, folder, undoDir }) {
    if (!editToken || !undoDir || status !== 'done') {
      return { ok: true, applied: 0, changes: [], editError: '', editErrorCode: null };
    }
    if (rawOverflow) {
      return {
        ok: false,
        applied: 0,
        changes: [],
        editError: 'No files were changed because the AI reply exceeded the safety size limit',
        editErrorCode: 'chat_edit_block_too_large',
      };
    }
    const res = applyFileEditBlocks({
      text: rawText,
      token: editToken,
      rootDir: folder,
      undoDir,
      pathOptions,
    });
    if (!res.ok) {
      return {
        ok: false,
        applied: 0,
        changes: [],
        editError: res.error || '',
        editErrorCode: res.errorCode || 'chat_edit_write_failed',
      };
    }
    const changes = res.applied > 0 ? finalizeTurnChanges(undoDir) : [];
    return { ok: true, applied: res.applied, changes, editError: '', editErrorCode: null };
  }

  function formatDisplayAnswer({ raw, fallbackAnswer, editToken, applied }) {
    if (!editToken) return redact(fallbackAnswer || '').slice(0, MAX_DISPLAY_ANSWER);
    if (raw?.overflow) return redact(fallbackAnswer || '').slice(0, MAX_DISPLAY_ANSWER);
    const source = raw ? raw.text : (fallbackAnswer || '');
    const summarized = summarizeFileEditBlocks(source, editToken, { written: Boolean(applied?.ok && applied.applied > 0) });
    return redact(summarized).slice(0, MAX_DISPLAY_ANSWER);
  }

  function syncRuns() {
    if (!activeRuns.size) return;
    const byId = new Map(runner.list().map((run) => [run.id, run]));
    let anyChanged = false;
    for (const [runId, meta] of [...activeRuns.entries()]) {
      const run = byId.get(runId);
      if (!run) continue;
      if (run.status === 'running') {
        if (Array.isArray(run.membersCalled) && run.membersCalled.length) {
          let conv;
          try { conv = store.get(meta.conversationId); } catch { continue; }
          const existing = conv.turns.find((t) => t.id === meta.turnId);
          if (existing && JSON.stringify(existing.membersCalled ?? []) !== JSON.stringify(run.membersCalled)) {
            const updated = {
              ...conv,
              turns: conv.turns.map((turn) => (turn.id === meta.turnId
                ? { ...turn, membersCalled: [...run.membersCalled] }
                : turn)),
            };
            store.save(updated);
            anyChanged = true;
          }
        }
        continue;
      }
      activeRuns.delete(runId);
      let conv;
      try {
        conv = store.get(meta.conversationId);
      } catch {
        continue;
      }
      let changes = [];
      let editError = '';
      let editErrorCode = null;
      let displayAnswer = redact(run.result || '').slice(0, MAX_DISPLAY_ANSWER);
      if (meta.editToken) {
        const raw = runner.consumeRawResult?.(runId) ?? null;
        const applied = applyPromptEditsIfEnabled({
          status: run.status,
          rawText: raw ? raw.text : (run.result || ''),
          rawOverflow: Boolean(raw?.overflow),
          editToken: meta.editToken,
          folder: meta.folder,
          undoDir: meta.undoDir,
        });
        changes = applied.changes;
        editError = applied.editError;
        editErrorCode = applied.editErrorCode;
        displayAnswer = formatDisplayAnswer({
          raw,
          fallbackAnswer: run.result || '',
          editToken: meta.editToken,
          applied,
        });
      } else if (meta.undoDir) {
        changes = finalizeTurnChanges(meta.undoDir);
      }

      let teamProposal = null;
      if (meta.teamToken) {
        const parsed = parseTeamProposal(displayAnswer, meta.teamToken, meta.catalog);
        displayAnswer = parsed.text;
        teamProposal = parsed.team;
      }

      const nextSessionId = run.status === 'done'
        ? (conv.provider === 'claude'
            ? (run.sessionId || conv.providerSessionId)
            : (run.conversationId || conv.providerSessionId))
        : conv.providerSessionId;
      const updated = {
        ...conv,
        providerSessionId: nextSessionId,
        updatedAt: new Date().toISOString(),
        turns: conv.turns.map((turn) => (turn.id === meta.turnId
          ? {
              ...turn,
              status: run.status,
              workingMember: '',
              endedAt: run.endedAt || new Date().toISOString(),
              answer: displayAnswer,
              ...(teamProposal ? { teamProposal } : {}),
              error: run.error || '',
              errorCode: run.errorCode ?? null,
              errorVars: run.errorVars ? { ...run.errorVars } : null,
              editError,
              editErrorCode,
              costUsd: run.costUsd ?? null,
              tokens: run.tokens ?? 0,
              membersCalled: Array.isArray(run.membersCalled) ? [...run.membersCalled] : (turn.membersCalled ?? []),
              changes,
            }
          : turn)),
      };
      store.save(updated);
      anyChanged = true;
    }
    if (anyChanged) onChange();
  }

  runner?.subscribe(syncRuns);

  function normalizeSettings(current, patch = {}) {
    const provider = patch.provider !== undefined
      ? (VALID_PROVIDERS.has(patch.provider) ? patch.provider : current.provider)
      : current.provider;
    const model = patch.model !== undefined ? String(patch.model ?? '') : current.model;
    const agent = patch.agent !== undefined ? String(patch.agent || 'assistant') : current.agent;
    const asked = patch.folder !== undefined ? String(patch.folder ?? '') : current.folder;
    // A chat of a project never leaves its folders, whatever the request says.
    const folder = current.projectId ? projects.folderFor(current.projectId, asked) : asked;
    const skills = Array.isArray(patch.skills) ? patch.skills.map(String) : current.skills;
    const currentTeam = current.team || '';
    const nextTeam = patch.team !== undefined ? String(patch.team ?? '').trim() : currentTeam;
    const allowEdit = patch.allowEdit !== undefined ? Boolean(patch.allowEdit) : Boolean(current.allowEdit);

    if (allowEdit) {
      assertEditableFolder(folder, pathOptions);
    }

    const resetSession = provider !== current.provider || folder !== current.folder || nextTeam !== currentTeam;
    return {
      ...current,
      provider,
      model,
      agent,
      team: nextTeam,
      folder,
      skills,
      allowEdit,
      providerSessionId: resetSession ? '' : current.providerSessionId,
    };
  }

  return {
    list() {
      syncRuns();
      return { conversations: store.list().map(summaryOf) };
    },
    get(id) {
      syncRuns();
      return store.get(id);
    },
    create({ title = '', provider = 'claude', model = '', agent = 'assistant', team: teamId = '', folder = '', skills = [], projectId = '' } = {}) {
      const now = new Date().toISOString();
      const chosenProvider = VALID_PROVIDERS.has(provider) ? provider : 'claude';
      const cleanTeam = String(teamId ?? '').trim();
      const conversation = {
        id: randomUUID(),
        title: String(title ?? '').trim().slice(0, MAX_TITLE),
        provider: chosenProvider,
        model: String(model ?? ''),
        agent: String(agent || 'assistant'),
        team: cleanTeam,
        projectId: String(projectId ?? ''),
        folder: projectId ? projects.folderFor(String(projectId), folder) : String(folder ?? ''),
        skills: Array.isArray(skills) ? skills.map(String) : [],
        allowEdit: false,
        providerSessionId: '',
        createdAt: now,
        updatedAt: now,
        turns: [],
      };
      const saved = store.save(conversation);
      onChange();
      return saved;
    },
    update(id, patch = {}) {
      syncRuns();
      const current = store.get(id);
      if (current.turns.some((turn) => turn.status === 'running')) {
        throw new ConflictError('Wait for the active reply to finish before changing settings', 'chat_busy');
      }
      const updated = {
        ...normalizeSettings(current, patch),
        updatedAt: new Date().toISOString(),
      };
      const saved = store.save(updated);
      onChange();
      return saved;
    },
    remove(id) {
      syncRuns();
      const current = store.get(id);
      if (current.turns.some((turn) => turn.status === 'running')) {
        throw new ConflictError('Stop the active reply before deleting this conversation', 'chat_busy');
      }
      store.remove(id);
      onChange();
    },
    async send(id, payload = {}) {
      syncRuns();
      const current = store.get(id);
      if (current.turns.some((turn) => turn.status === 'running')) {
        throw new ConflictError('This conversation is still answering', 'chat_busy');
      }
      const prompt = String(payload.prompt ?? '').trim();
      if (!prompt) throw new ValidationError('Write a message before sending', 'prompt_required');

      const merged = normalizeSettings(current, payload);
      const scope = merged.projectId ? projects.scope(merged.projectId, merged.folder) : null;
      const turnId = randomUUID();
      const undoDir = merged.allowEdit ? join(undoRoot, merged.id, turnId) : null;
      let resolvedTeam = null;

      if (merged.team) {
        if (!team) throw new NotFoundError('Team not found', 'team_not_found');
        resolvedTeam = await team.resolveTeam(merged.team, merged.folder);
      }

      // Gemini and Codex teams run sequentially via the server orchestrator (read-only locks on every step).
      if (resolvedTeam && merged.provider !== 'claude') {
        const editToken = merged.allowEdit ? createEditToken() : '';
        const turnFolder = merged.folder;
        const now = new Date().toISOString();
        const turn = {
          id: turnId,
          runId: '',
          prompt,
          answer: '',
          status: 'running',
          provider: merged.provider,
          model: merged.model,
          agent: resolvedTeam.chief.name,
          team: merged.team,
          teamLabel: resolvedTeam.label || '',
          workingMember: resolvedTeam.chief.name,
          membersCalled: [],
          folder: merged.folder,
          allowEdit: merged.allowEdit,
          startedAt: now,
          endedAt: null,
          costUsd: null,
          tokens: 0,
          error: '',
          errorCode: null,
          errorVars: null,
          editError: '',
          editErrorCode: null,
          changes: [],
          undoneAt: null,
        };
        const title = merged.title || prompt.replace(/\s+/g, ' ').slice(0, MAX_TITLE);
        const saved = store.save({
          ...merged,
          title,
          updatedAt: now,
          turns: [...merged.turns, turn],
        });

        const handle = startOrchestratedTeam({
          runner,
          provider: merged.provider,
          model: merged.model,
          folder: merged.folder,
          skills: merged.skills,
          prompt,
          team: resolvedTeam,
          scope,
          editToken,
          onProgress: ({ workingMember, membersCalled }) => {
            let conv;
            try { conv = store.get(saved.id); } catch { return; }
            store.save({
              ...conv,
              updatedAt: new Date().toISOString(),
              turns: conv.turns.map((item) => (item.id === turnId
                ? { ...item, workingMember: workingMember || '', membersCalled: [...membersCalled] }
                : item)),
            });
            onChange();
          },
          onFinish: (result) => {
            activeOrchestrations.delete(saved.id);
            let conv;
            try { conv = store.get(saved.id); } catch { return; }
            const raw = result._raw ?? null;
            const applied = applyPromptEditsIfEnabled({
              status: result.status,
              rawText: raw ? raw.text : (result.answer || ''),
              rawOverflow: Boolean(raw?.overflow),
              editToken,
              folder: turnFolder,
              undoDir,
            });
            const displayAnswer = formatDisplayAnswer({
              raw,
              fallbackAnswer: result.answer || '',
              editToken,
              applied,
            });
            store.save({
              ...conv,
              updatedAt: new Date().toISOString(),
              turns: conv.turns.map((item) => (item.id === turnId
                ? {
                    ...item,
                    status: result.status,
                    workingMember: '',
                    endedAt: new Date().toISOString(),
                    answer: displayAnswer,
                    error: result.error || '',
                    errorCode: result.errorCode ?? null,
                    errorVars: result.errorVars ? { ...result.errorVars } : null,
                    editError: applied.editError,
                    editErrorCode: applied.editErrorCode,
                    costUsd: result.costUsd ?? null,
                    tokens: result.tokens ?? 0,
                    membersCalled: Array.isArray(result.membersCalled) ? [...result.membersCalled] : item.membersCalled,
                    changes: applied.changes,
                  }
                : item)),
            });
            onChange();
          },
        });

        if (!handle.isFinished?.()) {
          activeOrchestrations.set(saved.id, { turnId, handle });
        }
        onChange();
        return { conversation: store.get(saved.id), turn };
      }

      // Direct turn: Claude (solo or native team) or Gemini/Codex solo.
      let effectivePrompt = prompt;
      let editToken = '';
      const startRequest = {
        provider: merged.provider,
        model: merged.model,
        agent: merged.agent,
        folder: merged.folder,
        skills: merged.skills,
        prompt: effectivePrompt,
      };
      const internal = { chat: true, label: prompt.slice(0, 80), ...(scope ? { scope } : {}) };

      if (resolvedTeam) {
        startRequest.agent = resolvedTeam.chief.name;
        internal.team = resolvedTeam;
      }

      if (merged.provider === 'claude') {
        if (merged.providerSessionId) {
          startRequest.resume = { id: merged.providerSessionId, fork: false };
        }
        if (merged.allowEdit) {
          internal.edit = { undoDir };
        }
      } else if (merged.provider === 'codex') {
        if (merged.providerSessionId) {
          internal.conversationId = merged.providerSessionId;
        }
        if (merged.allowEdit) {
          editToken = createEditToken();
          internal.rawResult = true;
          internal.editToken = editToken;
          effectivePrompt = `${effectivePrompt}\n\n${buildFileEditPrompt(editToken)}`;
          startRequest.prompt = effectivePrompt;
        }
      } else if (merged.provider === 'gemini' || merged.provider === 'open') {
        if (merged.providerSessionId) {
          internal.conversationId = merged.providerSessionId;
        } else if (merged.turns.length > 0) {
          effectivePrompt = composeGeminiHistoryPrompt(merged.turns, prompt);
        }
        if (merged.allowEdit) {
          editToken = createEditToken();
          internal.rawResult = true;
          internal.editToken = editToken;
          effectivePrompt = `${effectivePrompt}\n\n${buildFileEditPrompt(editToken)}`;
        }
        startRequest.prompt = effectivePrompt;
      }

      // Any engine can propose a team; it is told what exists so it does not have to read outside the folder.
      let teamToken = '';
      let catalog = null;
      if (teamCatalog && !resolvedTeam) {
        catalog = await teamCatalog(merged.folder).catch(() => null);
        if (catalog) {
          teamToken = createEditToken();
          startRequest.prompt = `${startRequest.prompt}\n\n${buildTeamPrompt(teamToken, catalog)}`;
          internal.blocks = true;
        }
      }
      const run = await runner.start(startRequest, { internal });
      const now = new Date().toISOString();
      const turn = {
        id: turnId,
        runId: run.id,
        prompt,
        answer: '',
        status: 'running',
        provider: merged.provider,
        model: merged.model,
        agent: resolvedTeam ? resolvedTeam.chief.name : merged.agent,
        team: merged.team || '',
        teamLabel: resolvedTeam?.label || '',
        workingMember: '',
        membersCalled: Array.isArray(run.membersCalled) ? [...run.membersCalled] : [],
        folder: merged.folder,
        allowEdit: merged.allowEdit,
        startedAt: run.startedAt || now,
        endedAt: null,
        costUsd: null,
        tokens: 0,
        error: '',
        errorCode: null,
        errorVars: null,
        editError: '',
        editErrorCode: null,
        changes: [],
        undoneAt: null,
      };
      const title = merged.title || prompt.replace(/\s+/g, ' ').slice(0, MAX_TITLE);
      const updated = {
        ...merged,
        title,
        providerSessionId: merged.providerSessionId,
        updatedAt: now,
        turns: [...merged.turns, turn],
      };
      activeRuns.set(run.id, { conversationId: updated.id, turnId, undoDir, editToken, folder: merged.folder, teamToken, catalog });
      const saved = store.save(updated);
      onChange();
      return { conversation: saved, turn };
    },
    stop(id) {
      syncRuns();
      const current = store.get(id);
      const orch = activeOrchestrations.get(id);
      if (orch) {
        orch.handle.stop();
        return store.get(id);
      }
      const running = current.turns.find((turn) => turn.status === 'running');
      if (!running || !running.runId) {
        throw new ConflictError('Nothing is running in this conversation', 'chat_not_running');
      }
      runner.stop(running.runId);
      syncRuns();
      return store.get(id);
    },
    undo(id, turnId, { force = false } = {}) {
      syncRuns();
      const current = store.get(id);
      if (current.turns.some((item) => item.status === 'running')) {
        throw new ConflictError('Wait for the active reply to finish before undoing', 'chat_busy');
      }
      const turn = current.turns.find((item) => item.id === turnId);
      if (!turn) throw new NotFoundError('No undo backup found for this turn', 'chat_undo_not_found');
      const undoDir = join(undoRoot, current.id, turn.id);
      const result = undoTurn(undoDir, { force });
      if (!result.undone) {
        return { ok: false, conflicts: result.conflicts };
      }
      const undoneAt = new Date().toISOString();
      const updated = {
        ...current,
        updatedAt: undoneAt,
        turns: current.turns.map((item) => (item.id === turnId ? { ...item, undoneAt } : item)),
      };
      const saved = store.save(updated);
      onChange();
      return { ok: true, ...result, conversation: saved };
    },
    isChatSession(sessionId) {
      if (!sessionId) return false;
      for (const conv of store.list()) {
        if (conv.providerSessionId === sessionId) return true;
        if (conv.turns.some((turn) => turn.runId === sessionId)) return true;
      }
      return false;
    },
  };
}
