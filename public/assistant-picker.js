// Card-based picker dialog for choosing a Team or an individual Assistant in Chat.
import { h, icon } from './dom.js';
import { t } from './i18n.js';

export function createAssistantPicker({ dialog }) {
  let state = null;

  function close() {
    if (dialog.open) dialog.close();
    state = null;
  }

  function choose(selection) {
    if (!state) return;
    const cb = state.onPick;
    close();
    cb(selection);
  }

  function render() {
    if (!state) return;
    const activeEl = document.activeElement;
    const focusId = activeEl?.id || '';
    const selStart = activeEl?.selectionStart ?? null;
    const selEnd = activeEl?.selectionEnd ?? null;

    const query = state.query.trim().toLowerCase();
    const matches = (text) => !query || String(text ?? '').toLowerCase().includes(query);

    const teams = state.teams.filter((item) => matches(`${item.label} ${item.chief} ${item.description}`));
    const agents = state.agents.filter((item) => matches(`${item.name} ${item.description}`));

    const searchInput = h('input', {
      id: 'ap-search',
      type: 'search',
      placeholder: t('assistantSearchPlaceholder'),
      'aria-label': t('assistantSearchPlaceholder'),
      autocomplete: 'off',
      value: state.query,
      onInput: (event) => {
        state.query = event.target.value;
        render();
      },
    });

    const teamsSection = teams.length
      ? h('section', { class: 'fp-section' },
          h('h3', { class: 'fp-section-title' }, t('chatGroupTeamsAll')),
          h('div', { class: 'picker-cards' }, teams.map((team) => {
            const selected = state.selectedTeam === team.id;
            return h('button', {
              type: 'button',
              class: `picker-card ${selected ? 'active' : ''}`,
              'aria-pressed': String(selected),
              onClick: () => choose({ team: team.id, agent: team.chief || 'assistant' }),
            },
            h('div', { class: 'picker-card-head' },
              h('span', { class: 'picker-card-title' }, icon('users'), h('strong', {}, team.label || team.id)),
              h('span', { class: 'picker-card-badge' }, t('teamSize', { n: team.memberCount }))),
            h('p', { class: 'picker-card-desc muted' }, team.description || t('teamChiefLabel', { chief: team.chief })));
          })))
      : null;

    const agentsSection = agents.length
      ? h('section', { class: 'fp-section' },
          h('h3', { class: 'fp-section-title' }, t('chatGroupAgents')),
          h('div', { class: 'picker-cards' }, agents.map((agent) => {
            const selected = !state.selectedTeam && state.selectedAgent === agent.name;
            return h('button', {
              type: 'button',
              class: `picker-card ${selected ? 'active' : ''}`,
              'aria-pressed': String(selected),
              onClick: () => choose({ team: '', agent: agent.name }),
            },
            h('div', { class: 'picker-card-head' },
              h('span', { class: 'picker-card-title' }, icon('user'), h('strong', {}, agent.name)),
              agent.model && agent.model !== 'inherit'
                ? h('span', { class: 'picker-card-badge' }, agent.model)
                : null),
            h('p', { class: 'picker-card-desc muted' }, agent.description || t('noDescription')));
          })))
      : null;

    const empty = !teams.length && !agents.length
      ? h('p', { class: 'fp-state muted' }, t('assistantEmptySearch'))
      : null;

    dialog.replaceChildren(
      h('div', { class: 'picker-shell' },
        h('header', { class: 'picker-head' },
          h('h2', {}, t('assistantPickerTitle')),
          h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close'))),
        h('div', { class: 'picker-search-bar' }, searchInput),
        h('div', { class: 'picker-body' }, teamsSection, agentsSection, empty),
        h('footer', { class: 'picker-foot' },
          h('button', { type: 'button', class: 'btn ghost', onClick: close }, t('cancel')))));

    if (focusId) {
      const next = dialog.querySelector(`#${focusId}`);
      if (next) {
        next.focus();
        if (selStart !== null && selEnd !== null && typeof next.setSelectionRange === 'function') {
          next.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }

  return {
    open({ teams = [], agents = [], selectedTeam = '', selectedAgent = 'assistant', onPick }) {
      state = {
        teams: Array.isArray(teams) ? teams : [],
        agents: Array.isArray(agents) ? agents : [],
        selectedTeam: selectedTeam || '',
        selectedAgent: selectedAgent || 'assistant',
        onPick,
        query: '',
      };
      dialog.oncancel = () => { state = null; };
      render();
      dialog.showModal();
      dialog.querySelector('#ap-search')?.focus();
    },
    close,
    isOpen: () => Boolean(dialog.open),
  };
}
