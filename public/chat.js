// Full-height Chat screen: sidebar grouped by day, top context bar (folder, AI, team/assistant),
// centered message column, and fixed auto-growing composer.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t, elapsed, relativeTime, shortDate } from './i18n.js';
import { renderMarkdown } from './markdown.js';
import { CHAT_SUGGESTION_KEYS, groupConversationsByDay, shouldAutoScroll, shortFolderName } from './chat-helpers.js';
import { rememberFolder } from './folder-picker.js';

const PREFS_KEY = 'wd.chat.prefs';
const PROVIDER_ORDER = ['claude', 'gemini', 'codex', 'open'];

function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return {
      provider: typeof raw.provider === 'string' ? raw.provider : 'claude',
      model: typeof raw.model === 'string' ? raw.model : '',
      agent: typeof raw.agent === 'string' ? raw.agent : 'assistant',
      team: typeof raw.team === 'string' ? raw.team : '',
      folder: typeof raw.folder === 'string' ? raw.folder : '',
      skills: Array.isArray(raw.skills) ? raw.skills.map(String) : [],
    };
  } catch {
    return { provider: 'claude', model: '', agent: 'assistant', team: '', folder: '', skills: [] };
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      provider: prefs.provider,
      model: prefs.model,
      agent: prefs.agent,
      team: prefs.team || '',
      folder: prefs.folder,
      skills: prefs.skills,
    }));
  } catch { /* storage may be blocked */ }
}

function dayGroupLabel(group) {
  if (group.kind === 'today') return t('chatDayToday');
  if (group.kind === 'yesterday') return t('chatDayYesterday');
  if (group.kind === 'date' && group.date) return shortDate(group.date);
  return t('chatDayOlder');
}

export function createChat({ onCreateTeam, root, api, projects, chooseSkills, chooseAssistant, confirm, toast, onError }) {
  let conversations = [];
  let active = null;
  let options = { folders: [], agents: [], teams: [], providers: [], teamBudgetUsd: 5 };
  let sending = false;
  let draftText = '';
  let draft = { ...loadPrefs(), allowEdit: true };
  let textareaRef = null;
  let scrollRef = null;
  let stickToBottom = true;
  let drawerOpen = false;
  let copiedTurnId = '';
  let copyTimer = null;

  const providerLabel = (id) => options.providers.find((p) => p.id === id)?.label ?? id;
  const isRunning = () => Boolean(active?.turns?.some((turn) => turn.status === 'running'));

  function orderedProviders() {
    const byId = new Map((options.providers ?? []).map((item) => [item.id, item]));
    return PROVIDER_ORDER.map((id) => byId.get(id)).filter(Boolean);
  }

  function syncDraftFromActive() {
    if (!active) return;
    draft = {
      provider: active.provider || draft.provider,
      model: active.model ?? '',
      agent: active.agent || 'assistant',
      team: active.team || '',
      folder: active.folder ?? '',
      skills: Array.isArray(active.skills) ? [...active.skills] : [],
      allowEdit: Boolean(active.allowEdit),
    };
  }

  async function loadOptions(folder) {
    // A new chat starts inside the chosen project; an open one keeps its own folder.
    const wanted = active ? folder ?? '' : projects.folder(folder ?? '');
    if (!active) draft.folder = wanted;
    try {
      options = await api.options(wanted);
      if (!options.agents.some((item) => item.name === draft.agent)) draft.agent = 'assistant';
      if (draft.team && !(options.teams ?? []).some((item) => item.id === draft.team)) draft.team = '';
      const usable = options.providers.filter((item) => item.available);
      if (usable.length && !usable.some((item) => item.id === draft.provider)) {
        draft.provider = usable[0].id;
        draft.model = '';
      }
      if (!draft.folder && options.folders.length) {
        draft.folder = projects.folder(options.folders[0]);
        savePrefs(draft);
      }
    } catch (error) {
      onError(error);
    }
  }

  async function loadConversation(id) {
    drawerOpen = false;
    stickToBottom = true;
    if (!id) {
      active = null;
      render();
      return;
    }
    try {
      const { conversation } = await api.get(id);
      active = conversation;
      syncDraftFromActive();
      await loadOptions(draft.folder);
      render();
    } catch (error) {
      onError(error);
    }
  }

  async function refresh() {
    try {
      const data = await api.list();
      conversations = projects.filter(data.conversations ?? []);
      if (active) {
        if (conversations.some((item) => item.id === active.id)) {
          const { conversation } = await api.get(active.id);
          active = conversation;
          syncDraftFromActive();
        } else {
          active = null;
        }
      } else if (conversations.length) {
        const { conversation } = await api.get(conversations[0].id);
        active = conversation;
        syncDraftFromActive();
      }
      await loadOptions(draft.folder);
      render();
    } catch (error) {
      onError(error);
    }
  }

  /** What a conversation is created with: the current choices, inside the current project. */
  const newConversation = () => ({
    provider: draft.provider,
    model: draft.model,
    agent: draft.agent,
    team: draft.team,
    folder: draft.folder,
    skills: draft.skills,
    projectId: projects.id(),
  });

  async function persistSettings(patch) {
    Object.assign(draft, patch);
    savePrefs(draft);
    if (!active) {
      render();
      return true;
    }
    try {
      const { conversation } = await api.update(active.id, {
        provider: draft.provider,
        model: draft.model,
        agent: draft.agent,
        team: draft.team,
        folder: draft.folder,
        skills: draft.skills,
        allowEdit: draft.allowEdit,
      });
      active = conversation;
      syncDraftFromActive();
      render();
      return true;
    } catch (error) {
      draft.allowEdit = Boolean(active?.allowEdit);
      onError(error);
      render();
      return false;
    }
  }

  async function toggleEditMode() {
    if (draft.allowEdit) {
      await persistSettings({ allowEdit: false });
      return;
    }
    if (!active) {
      try {
        const { conversation } = await api.create(newConversation());
        active = conversation;
      } catch (error) {
        onError(error);
        return;
      }
    }
    await persistSettings({ allowEdit: true });
  }

  function openFolderDialog() {
    if (isRunning()) return;
    projects.chooseFolder(draft.folder, options.folders, async (picked) => {
      rememberFolder(picked);
      draft.folder = picked;
      await loadOptions(picked);
      await persistSettings({ folder: picked });
    }, active?.projectId);
  }

  function openAssistantDialog() {
    if (!chooseAssistant || isRunning()) return;
    chooseAssistant({
      teams: options.teams ?? [],
      agents: options.agents ?? [],
      selectedTeam: draft.team,
      selectedAgent: draft.agent,
      onPick: async ({ team, agent }) => {
        await persistSettings({ team: team || '', agent: agent || 'assistant' });
      },
    });
  }

  async function startNewChat() {
    drawerOpen = false;
    stickToBottom = true;
    draft = { ...loadPrefs(), allowEdit: true };
    active = null;
    await loadOptions(draft.folder);
    render();
    textareaRef?.focus();
  }

  async function deleteChat(conv) {
    const label = conv.title || t('chatUntitled');
    if (!(await confirm(t('chatConfirmDelete', { name: label })))) return;
    try {
      await api.remove(conv.id);
      if (active?.id === conv.id) active = null;
      await refresh();
    } catch (error) {
      onError(error);
    }
  }

  async function sendMessage(overridePrompt = null) {
    const prompt = (overridePrompt !== null ? overridePrompt : draftText).trim();
    if (!prompt || sending || isRunning()) return;
    sending = true;
    stickToBottom = true;
    render();
    try {
      if (!active) {
        const created = await api.create(newConversation());
        active = created.conversation;
      }
      const res = await api.send(active.id, {
        prompt,
        provider: draft.provider,
        model: draft.model,
        agent: draft.agent,
        team: draft.team,
        folder: draft.folder,
        skills: draft.skills,
        allowEdit: draft.allowEdit,
      });
      active = res.conversation;
      draftText = '';
      if (draft.folder) rememberFolder(draft.folder);
      savePrefs(draft);
      await refresh();
    } catch (error) {
      onError(error);
    } finally {
      sending = false;
      render();
    }
  }

  async function stopActive() {
    if (!active) return;
    try {
      const { conversation } = await api.stop(active.id);
      active = conversation;
      render();
    } catch (error) {
      onError(error);
    }
  }

  async function copyAnswer(turn) {
    if (!turn?.answer) return;
    try {
      await navigator.clipboard.writeText(turn.answer);
      copiedTurnId = turn.id;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copiedTurnId = '';
        render();
      }, 2000);
      toast(t('chatCopied'));
      render();
    } catch (error) {
      onError(error);
    }
  }

  async function undoTurn(turn) {
    if (!active) return;
    try {
      const res = await api.undo(active.id, turn.id, false);
      active = res.conversation;
      toast(t('chatUndoDone'));
      render();
    } catch (error) {
      if (error.code === 'chat_undo_conflict' && Array.isArray(error.conflicts)) {
        const list = error.conflicts.join(', ');
        if (!(await confirm(t('chatUndoConflictConfirm', { files: list })))) return;
        try {
          const forced = await api.undo(active.id, turn.id, true);
          active = forced.conversation;
          toast(t('chatUndoDone'));
          render();
        } catch (forceError) {
          onError(forceError);
        }
        return;
      }
      onError(error);
    }
  }

  function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    render();
  }

  function renderSidebar() {
    const groups = groupConversationsByDay(conversations);
    return h('aside', { class: 'chat-sidebar', 'aria-label': t('chatHistory') },
      h('div', { class: 'chat-sidebar-head' },
        h('button', { type: 'button', class: 'btn primary chat-new-btn', onClick: startNewChat }, icon('plus'), t('chatNew')),
        h('button', {
          type: 'button',
          class: 'btn ghost square chat-sidebar-close',
          'aria-label': t('chatCloseMenu'),
          title: t('close'),
          onClick: closeDrawer,
        }, icon('close'))),
      groups.length
        ? h('div', { class: 'chat-conv-list' }, groups.map((group) => h('section', { class: 'chat-day-group' },
            h('h3', { class: 'chat-day-label' }, dayGroupLabel(group)),
            h('ul', { class: 'chat-day-items' }, group.items.map((conv) => {
              const selected = active?.id === conv.id;
              return h('li', { class: `chat-conv-item ${selected ? 'active' : ''}` },
                h('button', {
                  type: 'button',
                  class: 'chat-conv-select',
                  'aria-current': selected ? 'true' : null,
                  onClick: () => loadConversation(conv.id),
                },
                h('span', { class: 'chat-conv-title' },
                  conv.running ? h('i', { class: 'chat-dot', 'aria-hidden': 'true' }) : null,
                  conv.title || t('chatUntitled')),
                h('small', { class: 'muted' }, providerLabel(conv.provider))),
                h('button', {
                  type: 'button',
                  class: 'btn ghost square chat-conv-del',
                  title: t('chatDelete'),
                  'aria-label': `${t('chatDelete')}: ${conv.title || t('chatUntitled')}`,
                  disabled: conv.running,
                  onClick: () => deleteChat(conv),
                }, icon('trash')));
            })))))
        : h('p', { class: 'muted chat-empty-list' }, t('chatNoHistory')));
  }

  function renderContextBar() {
    const running = isRunning();
    const providers = orderedProviders();
    const selectedTeamObj = (options.teams ?? []).find((item) => item.id === draft.team);
    const assistantLabel = selectedTeamObj
      ? `${selectedTeamObj.label || selectedTeamObj.id} (${selectedTeamObj.memberCount})`
      : (draft.team || draft.agent || 'assistant');
    const folderLabelText = shortFolderName(draft.folder) || t('folderNoneSelected');

    return h('div', { class: 'chat-context-bar' },
      h('div', { class: 'chat-context-left' },
        h('button', {
          type: 'button',
          class: 'btn ghost sm chat-menu-btn',
          'aria-expanded': String(drawerOpen),
          'aria-label': t('chatMenu'),
          onClick: () => {
            drawerOpen = true;
            render();
          },
        }, icon('menu')),
        h('button', {
          type: 'button',
          id: 'chat-folder-btn',
          class: 'btn sm chat-folder-btn',
          title: draft.folder || t('folderLabel'),
          disabled: running,
          onClick: openFolderDialog,
        }, icon('folder'), h('span', {}, folderLabelText), icon('chevronDown')),
        h('button', {
          type: 'button',
          id: 'chat-assistant-btn',
          class: 'btn sm chat-picker-btn',
          title: t('assistantPickerTitle'),
          disabled: running,
          onClick: openAssistantDialog,
        }, icon(draft.team ? 'users' : 'user'), h('span', {}, assistantLabel), icon('chevronDown'))),
      h('div', { class: 'chat-context-right' },
        h('div', { class: 'chat-ai-group', role: 'group', 'aria-label': t('providerLabel') },
          providers.map((item) => {
            const activeAi = draft.provider === item.id;
            const reasonText = !item.available && item.reason ? `${item.label}: ${t(`reason_${item.reason}`)}` : item.label;
            return h('button', {
              type: 'button',
              class: 'chat-ai-btn',
              'aria-pressed': String(activeAi),
              disabled: running || !item.available,
              title: reasonText,
              onClick: () => persistSettings({ provider: item.id, model: '' }),
            }, t(`aiShort_${item.id}`));
          }))));
  }

  function renderTurn(turn) {
    const running = turn.status === 'running';
    const changes = Array.isArray(turn.changes) ? turn.changes : [];
    const called = Array.isArray(turn.membersCalled) ? turn.membersCalled : [];
    const copied = copiedTurnId === turn.id;
    const providerInfo = [providerLabel(turn.provider), turn.model].filter(Boolean).join(' · ');

    return h('div', { class: 'chat-turn' },
      h('article', { class: 'chat-msg-user' },
        h('p', { class: 'chat-user-text' }, turn.prompt),
        turn.startedAt ? h('small', { class: 'chat-user-time muted', dataset: { rel: turn.startedAt } }, relativeTime(turn.startedAt)) : null),
      h('article', { class: `chat-msg-assistant ${turn.status}` },
        h('header', { class: 'chat-assistant-head' },
          h('strong', { class: 'chat-assistant-name' }, turn.agent || 'assistant'),
          turn.team ? h('span', { class: 'chat-team-badge' }, t('chatTeamBadge', { name: turn.teamLabel || turn.team })) : null,
          providerInfo ? h('span', { class: 'chat-assistant-meta muted' }, providerInfo) : null,
          turn.allowEdit ? h('span', { class: 'chat-edit-badge' }, t('chatEditBadge')) : null,
          turn.status !== 'done' ? h('span', { class: `run-status ${turn.status}` }, t(`run_${turn.status}`)) : null,
          turn.startedAt ? h('small', { class: 'muted' }, running
            ? h('span', { dataset: { elapsed: turn.startedAt } }, elapsed(turn.startedAt))
            : elapsed(turn.startedAt, turn.endedAt)) : null,
          turn.answer ? h('button', {
            type: 'button',
            class: 'btn ghost sm chat-copy-btn',
            onClick: () => copyAnswer(turn),
          }, icon(copied ? 'check' : 'copy'), t(copied ? 'chatCopied' : 'chatCopy')) : null),
        called.length ? h('div', { class: 'chat-team-members' },
          h('span', { class: 'muted' }, `${t('chatTeamMembersCalled')}:`),
          called.map((name) => h('span', { class: 'chat-team-member-pill' }, name))) : null,
        running
          ? (turn.workingMember
              ? h('p', { class: 'chat-working-member' }, h('i', { class: 'chat-dot', 'aria-hidden': 'true' }), t('chatWorkingMember', { name: turn.workingMember }))
              : h('p', { class: 'chat-working muted' }, t('chatWorking')))
          : null,
        turn.answer ? renderMarkdown(turn.answer) : null,
        turn.teamProposal ? h('div', { class: 'chat-changes' },
          h('div', { class: 'chat-changes-head' },
            h('strong', {}, t('chatTeamProposal', { n: turn.teamProposal.nodes.length })),
            h('button', { type: 'button', class: 'btn sm primary', onClick: () => onCreateTeam(turn, active.projectId || '') }, t('chatCreateTeam'))),
          h('ul', { class: 'chat-changes-list' }, turn.teamProposal.nodes.map((node) => h('li', {},
            h('strong', {}, node.name),
            h('span', { class: 'muted' }, [providerLabel(node.provider), node.model].filter(Boolean).join(' · ')))))) : null,
        turn.error ? h('p', { class: 'bad' }, formatError(turn)) : null,
        (turn.editErrorCode || turn.editError)
          ? h('p', { class: 'chat-edit-error', role: 'alert' }, formatError({ code: turn.editErrorCode, error: turn.editError }))
          : null,
        changes.length ? h('div', { class: 'chat-changes' },
          h('div', { class: 'chat-changes-head' },
            h('strong', {}, t('chatChangedFiles', { n: changes.length })),
            turn.undoneAt
              ? h('span', { class: 'muted' }, t('chatUndone'))
              : h('button', { type: 'button', class: 'btn sm', onClick: () => undoTurn(turn) }, t('chatUndo'))),
          h('ul', { class: 'chat-changes-list' }, changes.map((file) => h('li', {},
            h('span', { class: `chat-file-kind ${file.kind}` }, t(`chatFile_${file.kind}`)),
            h('code', {}, file.path))))) : null,
        turn.costUsd ? h('small', { class: 'chat-cost muted' }, `${t('estimatedUse')}: US$ ${turn.costUsd.toFixed(3)}`) : null));
  }

  function renderEmptyState() {
    return h('div', { class: 'chat-empty' },
      h('h1', { class: 'chat-empty-title' }, t('chatEmptyTitle')),
      h('div', { class: 'chat-suggestions' }, CHAT_SUGGESTION_KEYS.map((key) => {
        const text = t(key);
        return h('button', {
          type: 'button',
          class: 'chat-suggestion',
          disabled: sending || isRunning(),
          onClick: () => sendMessage(text),
        }, text);
      })));
  }

  function renderThread() {
    const turns = active?.turns ?? [];
    const scroll = h('div', {
      class: 'chat-scroll',
      onScroll: (event) => {
        stickToBottom = shouldAutoScroll(event.currentTarget);
      },
    },
    h('section', { class: 'chat-thread', role: 'log', 'aria-live': 'polite' },
      turns.length ? turns.map(renderTurn) : renderEmptyState()));
    scrollRef = scroll;
    return scroll;
  }

  function renderComposer() {
    const running = isRunning();
    const providers = orderedProviders();
    const currentProvider = providers.find((item) => item.id === draft.provider);
    const unavailable = providers.filter((item) => !item.available);

    const modelSelect = h('select', {
      id: 'chat-model',
      class: 'chat-chip-select',
      'aria-label': t('model'),
      title: t('model'),
      disabled: running,
      onChange: async (event) => { await persistSettings({ model: event.target.value }); },
    },
    h('option', { value: '' }, t('agentDefault')),
    (currentProvider?.models ?? []).map((name) => h('option', { value: name }, name)));
    modelSelect.value = draft.model;

    const skillsBtn = h('button', {
      type: 'button',
      class: 'btn ghost sm chat-skills-btn',
      title: draft.skills.length ? draft.skills.join(', ') : t('skills'),
      disabled: running,
      onClick: () => chooseSkills(draft.folder, draft.skills, (chosen) => { persistSettings({ skills: chosen }); }),
    }, icon('spark'), t('skills'), draft.skills.length ? h('span', { class: 'chat-count' }, String(draft.skills.length)) : null);

    const editToggle = h('div', {
      class: `chat-edit-toggle ${draft.allowEdit ? 'on' : ''}`,
      title: t('chatAllowEdit'),
    },
    h('button', {
      type: 'button',
      class: 'switch',
      role: 'switch',
      id: 'chat-allow-edit',
      'aria-checked': String(Boolean(draft.allowEdit)),
      disabled: running,
      onClick: toggleEditMode,
    }),
    h('label', { for: 'chat-allow-edit' }, t('chatAllowEdit')));

    const growWrap = h('div', { class: 'chat-input-grow', dataset: { value: draftText } });
    const textarea = h('textarea', {
      id: 'chat-input',
      rows: '1',
      placeholder: t('chatPlaceholder'),
      'aria-label': t('chatPlaceholder'),
      onInput: (event) => {
        draftText = event.target.value;
        growWrap.dataset.value = draftText;
      },
      onKeydown: (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        sendMessage();
      },
    });
    textarea.value = draftText;
    textareaRef = textarea;
    growWrap.append(textarea);

    const teamBudget = options.teamBudgetUsd ?? 5;
    const baseNote = draft.allowEdit
      ? (draft.provider === 'claude' ? t('chatEditNote') : t('chatEditNoteAll'))
      : `${t('runNote')} ${currentProvider ? t(currentProvider.confined ? 'note_confined' : 'note_open') : ''}`;
    const noteText = draft.team
      ? (draft.provider === 'claude'
          ? `${t('chatTeamQuotaNote', { budget: teamBudget })} ${baseNote}`
          : `${t('chatTeamOrchNote')} ${baseNote}`)
      : baseNote;

    const actionBtn = running
      ? h('button', { type: 'button', class: 'btn danger sm', onClick: stopActive }, icon('stop'), t('stop'))
      : h('button', {
          type: 'button',
          class: 'btn primary sm',
          disabled: sending,
          onClick: () => sendMessage(),
        }, icon('send'), t('termSend'));

    return h('div', { class: 'chat-dock' },
      h('section', { class: 'chat-composer' },
        growWrap,
        h('div', { class: 'chat-toolbar' },
          h('div', { class: 'chat-toolbar-controls' },
            modelSelect,
            skillsBtn,
            editToggle),
          h('div', { class: 'chat-toolbar-actions' }, actionBtn))),
      unavailable.length
        ? h('div', { class: 'chat-ai-reasons' }, unavailable.map((item) => h('span', {},
            `${t(`aiShort_${item.id}`)}: ${t(`reason_${item.reason || 'missing'}`)}`)))
        : null,
      h('p', { class: `chat-note ${(draft.allowEdit || draft.team) ? 'warn' : 'muted'}` }, noteText));
  }

  function render() {
    const activeEl = document.activeElement;
    const keepFocus = activeEl && activeEl.id === 'chat-input';
    const selStart = keepFocus ? activeEl.selectionStart : null;
    const selEnd = keepFocus ? activeEl.selectionEnd : null;
    const prevScrollTop = scrollRef ? scrollRef.scrollTop : null;

    root.classList.toggle('drawer-open', drawerOpen);
    root.replaceChildren(
      h('div', { class: 'chat-drawer-scrim', hidden: !drawerOpen, onClick: closeDrawer }),
      renderSidebar(),
      h('div', { class: 'chat-main' },
        renderContextBar(),
        renderThread(),
        renderComposer()));

    if (scrollRef) {
      if (stickToBottom) {
        scrollRef.scrollTop = scrollRef.scrollHeight;
      } else if (prevScrollTop !== null) {
        scrollRef.scrollTop = prevScrollTop;
      }
    }

    if (keepFocus && textareaRef) {
      textareaRef.focus();
      if (selStart !== null && selEnd !== null) textareaRef.setSelectionRange(selStart, selEnd);
    }
  }

  async function openWithTeam(teamId) {
    drawerOpen = false;
    stickToBottom = true;
    active = null;
    draft = { ...loadPrefs(), team: teamId, allowEdit: true };
    savePrefs(draft);
    await loadOptions(draft.folder);
    render();
    textareaRef?.focus();
  }

  /** The person switched project: leave the open chat and show that project's list. */
  async function reset() {
    active = null;
    draft = { ...loadPrefs(), allowEdit: true };
    await refresh();
  }

  return {
    reset,
    load: refresh,
    refresh,
    render,
    isDrawerOpen: () => drawerOpen,
    closeDrawer,
    openWithTeam,
  };
}
