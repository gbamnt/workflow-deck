// PC schedule view (Windows Task Scheduler workflows, stats, 24h timeline and filterable list).
import { h, icon } from './dom.js';
import { t, relativeTime, absoluteTime, elapsed, describeSchedule } from './i18n.js';
import { visibleOrigins, normalizeOrigin, filterWorkflowsByOrigin } from './nav.js';

const DAY_MS = 86_400_000;
const FILTERS = ['all', 'running', 'scheduled', 'attention', 'disabled'];
const MAX_TIMELINE_ROWS = 14;
const DENSE_INTERVAL_MINUTES = 10;
const STATUS_RANK = { running: 0, scheduled: 1, ready: 2, disabled: 3 };

const matchesFilter = (workflow, filter) => {
  if (filter === 'all') return true;
  if (filter === 'attention') return workflow.lastRun?.ok === false;
  return workflow.status === filter;
};

function occurrences(workflow, from, to) {
  if (!workflow.nextRun) return [];
  const first = Date.parse(workflow.nextRun);
  const repeating = workflow.triggers.find((trigger) => trigger.enabled && trigger.everyMinutes);
  const step = repeating ? repeating.everyMinutes * 60_000 : null;
  const list = [];
  for (let at = first; at <= to && list.length < 160; at += step) {
    if (at >= from) list.push(at);
    if (!step) break;
  }
  return list;
}

function originChip(origin) {
  const name = t(`origin_${origin.type}`);
  const detail = origin.label && origin.label !== 'Windows' ? origin.label : '';
  return h('span', { class: `origin ${origin.type}`, title: [name, detail].filter(Boolean).join(' · ') },
    origin.type === 'app' ? detail || name : [name, detail].filter(Boolean).join(' · '));
}

function whenCell(iso) {
  return iso
    ? [h('strong', {}, absoluteTime(iso)), h('small', { dataset: { rel: iso } }, relativeTime(iso))]
    : [h('span', { class: 'muted' }, '—')];
}

export function createTasksView({ root, state, store, drawer, actions }) {
  const $ = (selector) => root.querySelector(selector);

  const scoped = () => filterWorkflowsByOrigin(state.workflows, { origin: state.origin, showOthers: state.showOtherTasks });

  function visibleWorkflows() {
    const query = state.query.trim().toLowerCase();
    return scoped()
      .filter((w) => matchesFilter(w, state.filter))
      .filter((w) => !state.folder || w.folder === state.folder)
      .filter((w) => !query || [w.name, w.folder, w.description, ...w.actions.map((a) => `${a.command} ${a.args}`)]
        .join(' ').toLowerCase().includes(query))
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]
        || (a.nextRun ? Date.parse(a.nextRun) : Infinity) - (b.nextRun ? Date.parse(b.nextRun) : Infinity)
        || a.name.localeCompare(b.name));
  }

  function setOriginFilter(origin) {
    state.origin = normalizeOrigin(origin, state.showOtherTasks);
    store('originFilter', state.origin);
    render();
  }

  function setFilter(filter) {
    state.filter = filter;
    store('filter', filter);
    renderStats();
    renderFilters();
    renderList();
  }

  function renderOrigins() {
    const pool = filterWorkflowsByOrigin(state.workflows, { origin: 'all', showOthers: state.showOtherTasks });
    const allowed = visibleOrigins(state.showOtherTasks);
    $('#origins').replaceChildren(...allowed.map((origin) => {
      const count = origin === 'all' ? pool.length : pool.filter((w) => w.origin.type === origin).length;
      return h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(state.origin === origin), onClick: () => setOriginFilter(origin),
      }, t(`originFilter_${origin}`), h('b', {}, String(count)));
    }));
    $('#show-other-tasks').checked = state.showOtherTasks;
  }

  function renderStats() {
    const cards = [
      ['running', 'statRunning'], ['scheduled', 'statScheduled'], ['attention', 'statAttention'], ['disabled', 'statDisabled'],
    ];
    $('#stats').replaceChildren(...cards.map(([filter, label]) => {
      const count = scoped().filter((w) => matchesFilter(w, filter)).length;
      return h('button', {
        type: 'button',
        class: `stat ${filter} ${count ? '' : 'zero'}`,
        'aria-pressed': String(state.filter === filter),
        onClick: () => setFilter(state.filter === filter ? 'all' : filter),
      }, h('span', { class: 'stat-value' }, String(count)), h('span', { class: 'stat-label' }, t(label)));
    }));
  }

  function renderFilters() {
    $('#filters').replaceChildren(...FILTERS.map((filter) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(state.filter === filter), onClick: () => setFilter(filter),
    }, t(filter))));

    const pool = filterWorkflowsByOrigin(state.workflows, { origin: 'all', showOthers: state.showOtherTasks });
    const folders = [...new Set(pool.map((w) => w.folder))].sort();
    if (state.folder && state.loaded && !folders.includes(state.folder)) state.folder = '';
    const select = $('#folder');
    select.hidden = folders.length < 2;
    select.replaceChildren(
      h('option', { value: '' }, t('allFolders')),
      ...folders.map((folder) => h('option', { value: folder, selected: folder === state.folder }, folder === '\\' ? t('rootFolder') : folder)),
    );
  }

  function renderTimeline() {
    const now = Date.now();
    const end = now + DAY_MS;
    const position = (at) => `${Math.min(100, Math.max(0, ((at - now) / DAY_MS) * 100))}%`;
    const placed = (node, left) => {
      node.style.left = left;
      return node;
    };

    const rows = scoped()
      .filter((w) => w.status === 'running' || (w.nextRun && Date.parse(w.nextRun) <= end))
      .sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1)
        || Date.parse(a.nextRun ?? 0) - Date.parse(b.nextRun ?? 0))
      .slice(0, MAX_TIMELINE_ROWS);

    const upcoming = scoped()
      .filter((w) => w.nextRun && Date.parse(w.nextRun) > now)
      .sort((a, b) => Date.parse(a.nextRun) - Date.parse(b.nextRun))[0];
    $('#next-up').textContent = upcoming ? t('nextUp', { name: upcoming.name, when: relativeTime(upcoming.nextRun) }) : '';

    if (!rows.length) {
      $('#timeline').replaceChildren(h('p', { class: 'empty' }, state.loaded ? t('nothingUpcoming') : t('loading')));
      return;
    }

    const firstTick = new Date(now);
    firstTick.setMinutes(0, 0, 0);
    firstTick.setHours(firstTick.getHours() + (3 - (firstTick.getHours() % 3)));
    const ticks = [];
    for (let at = firstTick.getTime(); at < end; at += 3 * 3_600_000) ticks.push(at);

    const axis = h('div', { class: 'tl-row tl-axis' }, h('span'), h('div', { class: 'tl-track' },
      ticks.map((at) => placed(h('span', { class: 'tl-label' }, `${String(new Date(at).getHours()).padStart(2, '0')}:00`), position(at)))));

    const body = rows.map((workflow) => {
      const track = h('div', { class: 'tl-track' }, ticks.map((at) => placed(h('i', { class: 'tl-grid' }), position(at))));
      if (workflow.status === 'running') track.append(h('i', { class: 'tl-now-run', title: t('running') }));
      const dense = workflow.triggers.some((trigger) => trigger.enabled && trigger.everyMinutes && trigger.everyMinutes < DENSE_INTERVAL_MINUTES);
      if (dense && workflow.nextRun) {
        track.append(placed(h('i', { class: 'tl-band', title: describeSchedule(workflow.triggers) }), position(Date.parse(workflow.nextRun))));
      } else {
        for (const at of occurrences(workflow, now, end)) {
          track.append(placed(h('i', { class: 'tl-mark', title: `${workflow.name} · ${absoluteTime(new Date(at).toISOString())}` }), position(at)));
        }
      }
      return h('div', { class: 'tl-row' },
        h('button', { type: 'button', class: 'tl-name', onClick: () => drawer.open(workflow) }, workflow.name),
        track);
    });

    $('#timeline').replaceChildren(axis, ...body);
  }

  function row(workflow) {
    const running = workflow.status === 'running';
    const busy = state.busy.has(workflow.id);
    const locked = workflow.readOnly || busy;
    const stopPropagation = (handler) => (event) => {
      event.stopPropagation();
      handler();
    };
    const actionButton = (name, label, handler, extra = '') => h('button', {
      type: 'button', class: `btn ghost square ${extra}`, title: label, 'aria-label': `${label}: ${workflow.name}`,
      disabled: locked, onClick: stopPropagation(handler),
    }, icon(name));

    const last = workflow.lastRun;
    return h('div', { class: `row ${workflow.status} ${busy ? 'busy' : ''}`, onClick: () => drawer.open(workflow) },
      h('div', { class: 'c-status' },
        h('span', { class: `pill ${workflow.status}` }, t(`pill_${workflow.status}`))),
      h('div', { class: 'c-name' },
        h('div', { class: 'name-line' },
          h('button', { type: 'button', class: 'name', onClick: stopPropagation(() => drawer.open(workflow)) }, workflow.name),
          originChip(workflow.origin)),
        h('small', {}, running && workflow.startedAt
          ? [`${t('runningFor')} `, h('span', { dataset: { elapsed: workflow.startedAt } }, elapsed(workflow.startedAt))]
          : workflow.description || (workflow.folder === '\\' ? t('rootFolder') : workflow.folder))),
      h('div', { class: 'c-schedule' }, describeSchedule(workflow.triggers)),
      h('div', { class: 'c-next', dataset: { label: t('colNext') } }, whenCell(workflow.nextRun)),
      h('div', { class: `c-last ${last?.ok === false ? 'bad' : last?.ok ? 'good' : ''}`, dataset: { label: t('colLast') } },
        last ? [
          h('strong', {}, last.ok === true ? t('ok') : last.ok === false ? t('failed') : t('unknownResult')),
          h('small', { dataset: { rel: last.at } }, relativeTime(last.at)),
        ] : h('span', { class: 'muted' }, t('never'))),
      h('div', { class: 'c-actions' },
        running
          ? actionButton('stop', t('stop'), () => actions.stop(workflow), 'danger-text')
          : actionButton('play', t('run'), () => actions.run(workflow)),
        actionButton('edit', t('edit'), () => drawer.open(workflow)),
        h('button', {
          type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(workflow.enabled),
          'aria-label': `${t(workflow.enabled ? 'disable' : 'enable')}: ${workflow.name}`,
          title: t(workflow.enabled ? 'disable' : 'enable'), disabled: locked,
          onClick: stopPropagation(() => actions.toggle(workflow)),
        })),
    );
  }

  function renderList() {
    const items = visibleWorkflows();
    const list = $('#list');
    if (!items.length) {
      list.replaceChildren(h('p', { class: 'empty' }, state.loaded ? t(state.source?.id === 'none' ? 'noScheduler' : 'empty') : t('loading')));
      return;
    }
    const head = h('div', { class: 'row head', 'aria-hidden': 'true' },
      ['colStatus', 'colName', 'colSchedule', 'colNext', 'colLast'].map((key) => h('div', {}, t(key))), h('div'));
    list.replaceChildren(head, ...items.map(row));
  }

  function render() {
    renderOrigins();
    renderStats();
    renderTimeline();
    renderFilters();
    renderList();
  }

  return { render, renderList, renderTimeline };
}
