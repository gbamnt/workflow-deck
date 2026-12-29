// Simple list view for the Now (Agora) screen: project, assistant, what it is doing in plain words.
import { h } from './dom.js';
import { t, describeSchedule } from './i18n.js';
import { prepareNowList } from './nav.js';

const QUIET_ACTIVITIES = new Set(['done', 'idle', 'waiting', 'thinking']);

const kindOf = (row) => (row.kind === 'task' ? row.workflow?.origin?.type ?? 'script' : 'ai');

function describeDoing(row) {
  if (row.kind === 'task') {
    const status = row.activity === 'running'
      ? t('pill_running')
      : row.workflow?.enabled ? t('pill_scheduled') : t('pill_disabled');
    return [status, describeSchedule(row.workflow?.triggers ?? [])];
  }
  const status = t(`a_${row.activity}`);
  const detail = QUIET_ACTIVITIES.has(row.activity) ? '' : row.target;
  return [status, detail];
}

export function createAgentsList({ root, onOpen }) {
  let items = [];
  let activeOnly = false;

  function render() {
    const rows = prepareNowList(items, { activeOnly });
    if (!rows.length) {
      root.replaceChildren(h('p', { class: 'empty' }, t('agentsEmpty')));
      return;
    }

    const head = h('div', { class: 'now-row head', 'aria-hidden': 'true' },
      h('span', {}, t('nowColProject')),
      h('span', {}, t('nowColAssistant')),
      h('span', {}, t('nowColDoing')));

    const listRows = rows.map((row) => {
      const [status, detail] = describeDoing(row);
      return h('button', {
        type: 'button',
        class: `now-row ${row.kind === 'task' ? 'task' : ''}${row.kind === 'task' && row.workflow?.origin?.type !== 'ai' ? ' plain' : ''}`,
        dataset: { state: row.activity },
        onClick: () => onOpen(row.id),
      },
      h('span', { class: 'now-project' }, row.project),
      h('span', { class: 'now-assistant' },
        h('strong', {}, row.name),
        row.role ? h('small', { class: 'muted' }, row.role) : null,
        h('span', { class: `kind-badge ${kindOf(row)}` }, t(`kind_${kindOf(row)}`))),
      h('span', { class: 'now-doing' },
        h('span', { class: 'now-status' }, status),
        detail ? h('small', { class: 'now-target' }, detail) : null));
    });

    root.replaceChildren(h('section', { class: 'card now-list' }, head, ...listRows));
  }

  return {
    update(next) {
      items = [...next];
      render();
    },
    setActiveOnly(value) {
      activeOnly = Boolean(value);
      render();
    },
    render,
  };
}
