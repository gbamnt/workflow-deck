import { h, icon } from './dom.js';
import {
  t, setLanguage, getLanguage, nextLanguage, relativeTime, absoluteTime, elapsed, describeSchedule,
} from './i18n.js';
import { createDrawer } from './drawer.js';
import { createAgentsView } from './agents-view.js';
import { createAgentPanel } from './agent-panel.js';
import { createRunPanel } from './run-panel.js';
import { createAgentTerminal } from './agent-terminal.js';
import { createFlowsView } from './flows.js';
import { createFlowPanel } from './flow-editor.js';
import { createPicker } from './setup-editor.js';
import { boardItems } from './scheduled.js';
import { createUsageMeters } from './usage.js';

const DAY_MS = 86_400_000;
const FILTERS = ['all', 'running', 'scheduled', 'attention', 'disabled'];
const MAX_TIMELINE_ROWS = 14;
const DENSE_INTERVAL_MINUTES = 10;
const ORIGINS = ['all', 'ai', 'script', 'app', 'windows'];

const $ = (selector) => document.querySelector(selector);
const stored = (key, fallback) => {
  try { return localStorage.getItem(`wd.${key}`) ?? fallback; } catch { return fallback; }
};
const store = (key, value) => {
  try { localStorage.setItem(`wd.${key}`, value); } catch { /* storage may be blocked */ }
};

const state = {
  workflows: [],
  source: null,
  token: '',
  error: null,
  loaded: false,
  connected: false,
  filter: stored('filter', 'all'),
  origin: stored('origin', 'all'),
  folder: stored('folder', ''),
  query: '',
  busy: new Set(),
};

setLanguage(stored('lang', navigator.language.startsWith('pt') ? 'pt' : 'en'));
let theme = stored('theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');

/* ---------- API ---------- */

async function loadSession() {
  const response = await fetch('/api/session');
  const session = await response.json();
  state.token = session.token;
  state.source = session.source;
  // With no task scheduler the agents board is the whole product, so open there.
  if (session.source.id === 'none' && !location.hash) location.hash = '#agents';
}

async function request(method, path, body, retried = false) {
  const response = await fetch(path, {
    method,
    headers: { 'x-wd-token': state.token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // A restarted server issues a new token.
  if (response.status === 403 && !retried) {
    await loadSession();
    return request(method, path, body, true);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? response.statusText);
  return payload;
}

const workflowUrl = (workflow, suffix) => `/api/workflows/${encodeURIComponent(workflow.id)}/${suffix}`;

/* ---------- actions ---------- */

function toast(message, kind = 'ok') {
  const node = h('div', { class: `toast ${kind}` }, message);
  $('#toasts').append(node);
  setTimeout(() => node.remove(), kind === 'bad' ? 7000 : 3000);
}

function ask(message, danger = false) {
  const dialog = $('#confirm');
  return new Promise((resolve) => {
    const finish = (answer) => {
      dialog.close();
      resolve(answer);
    };
    dialog.replaceChildren(
      h('p', {}, message),
      h('div', { class: 'editor-actions' },
        h('button', { type: 'button', class: 'btn ghost', onClick: () => finish(false) }, t('cancel')),
        h('button', { type: 'button', class: `btn ${danger ? 'danger' : 'primary'}`, onClick: () => finish(true) }, t('confirm')),
      ),
    );
    dialog.oncancel = () => resolve(false);
    dialog.showModal();
  });
}

async function perform(workflow, method, suffix, body, successKey = 'done') {
  state.busy.add(workflow.id);
  renderList();
  try {
    const { snapshot } = await request(method, workflowUrl(workflow, suffix), body);
    apply(snapshot);
    toast(`${workflow.name}: ${t(successKey)}`);
  } finally {
    state.busy.delete(workflow.id);
    renderList();
  }
}

const report = (error) => toast(error.message, 'bad');

const actions = {
  async run(workflow) {
    if (await ask(t('confirmRun', { name: workflow.name }))) await perform(workflow, 'POST', 'run').catch(report);
  },
  async stop(workflow) {
    if (await ask(t('confirmStop', { name: workflow.name }), true)) await perform(workflow, 'POST', 'stop').catch(report);
  },
  async toggle(workflow) {
    if (workflow.enabled && !(await ask(t('confirmDisable', { name: workflow.name }), true))) return;
    await perform(workflow, 'POST', workflow.enabled ? 'disable' : 'enable').catch(report);
  },
  setOrigin: (workflow, type) => perform(workflow, 'PUT', 'origin', { type }, 'saved').catch(report),
  saveTrigger: (workflow, index, spec) => perform(workflow, 'PUT', `triggers/${index}`, spec, 'saved'),
  async removeTrigger(workflow, index) {
    if (await ask(t('confirmRemove', { name: workflow.name }), true)) {
      await perform(workflow, 'DELETE', `triggers/${index}`, undefined, 'saved').catch(report);
    }
  },
};

async function openTerminal(target, id, resume = false) {
  try {
    const { demo } = await request('POST', '/api/terminal', { target, id, resume });
    toast(t(demo ? 'demoNothingOpened' : 'terminalOpened'));
  } catch (error) {
    toast(error.message, 'bad');
  }
}

actions.terminal = (workflow) => openTerminal('workflow', workflow.id);
actions.saveCommand = async (workflow, action) => {
  const command = `${action.command} ${action.args}`.trim();
  if (!(await ask(t('confirmCommand', { name: workflow.name, command }), true))) return false;
  await perform(workflow, 'PUT', 'actions/0', action, 'commandSaved');
  return true;
};

const drawer = createDrawer({ element: $('#drawer'), scrim: $('#scrim'), actions });

/* ---------- rendering ---------- */

const matchesFilter = (workflow, filter) => {
  if (filter === 'all') return true;
  if (filter === 'attention') return workflow.lastRun?.ok === false;
  return workflow.status === filter;
};

/** Everything on the page follows the origin choice, so "only my AI agents" cleans the whole view. */
const scoped = () => (state.origin === 'all' ? state.workflows : state.workflows.filter((w) => w.origin.type === state.origin));

function originChip(origin) {
  const name = t(`origin_${origin.type}`);
  const detail = origin.label && origin.label !== 'Windows' ? origin.label : '';
  return h('span', { class: `origin ${origin.type}`, title: [name, detail].filter(Boolean).join(' · ') },
    origin.type === 'app' ? detail || name : [name, detail].filter(Boolean).join(' · '));
}

function setOriginFilter(origin) {
  state.origin = origin;
  store('origin', origin);
  renderAll();
}

function renderOrigins() {
  $('#origins').replaceChildren(...ORIGINS.map((origin) => {
    const count = origin === 'all' ? state.workflows.length : state.workflows.filter((w) => w.origin.type === origin).length;
    return h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(state.origin === origin), onClick: () => setOriginFilter(origin),
    }, t(`originFilter_${origin}`), h('b', {}, String(count)));
  }));
}

const STATUS_RANK = { running: 0, scheduled: 1, ready: 2, disabled: 3 };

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

function setFilter(filter) {
  state.filter = filter;
  store('filter', filter);
  renderStats();
  renderFilters();
  renderList();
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

  const folders = [...new Set(state.workflows.map((w) => w.folder))].sort();
  if (state.folder && state.loaded && !folders.includes(state.folder)) state.folder = '';
  const select = $('#folder');
  select.hidden = folders.length < 2;
  select.replaceChildren(
    h('option', { value: '' }, t('allFolders')),
    ...folders.map((folder) => h('option', { value: folder, selected: folder === state.folder }, folder === '\\' ? t('rootFolder') : folder)),
  );
}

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

function whenCell(iso) {
  return iso
    ? [h('strong', {}, absoluteTime(iso)), h('small', { dataset: { rel: iso } }, relativeTime(iso))]
    : [h('span', { class: 'muted' }, '—')];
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

function renderChrome() {
  document.documentElement.lang = getLanguage() === 'pt' ? 'pt-BR' : 'en';
  document.documentElement.dataset.theme = theme;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  $('#search').placeholder = t('search');
  $('#search').setAttribute('aria-label', t('search'));
  $('#lang').textContent = nextLanguage().toUpperCase();
  $('#theme').replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon'));
  $('#theme').setAttribute('aria-label', 'Theme');

  $('#live').textContent = t(state.connected ? 'live' : 'reconnecting');
  $('#live').classList.toggle('on', state.connected);
  const source = $('#source');
  source.textContent = state.source ? (state.source.demo ? t('demo') : state.source.label) : '';
  source.classList.toggle('demo', Boolean(state.source?.demo));

  const banner = $('#banner');
  const message = !state.connected && state.loaded ? t('offline') : state.error ? t('sourceError', { error: state.error }) : '';
  banner.textContent = message;
  banner.hidden = !message;

  const running = state.workflows.filter((w) => w.status === 'running').length;
  document.title = running ? `(${running}) Workflow Deck` : 'Workflow Deck';
}

function renderAll() {
  renderChrome();
  renderOrigins();
  renderStats();
  renderTimeline();
  renderFilters();
  renderList();
}

function apply(snapshot) {
  state.workflows = snapshot.workflows;
  state.source = snapshot.source;
  state.error = snapshot.error;
  state.loaded = true;
  renderAll();
  drawer.update(state.workflows);
  renderBoard();
}

/* ---------- agents ---------- */

let agents = [];

const picker = createPicker({ dialog: $('#setup') });
const loadCatalog = (folder) => request('GET', `/api/catalog?folder=${encodeURIComponent(folder ?? '')}`);

/** Changes which tools and skills an agent definition file gives its agent. */
async function editSetup(name, folder = '') {
  try {
    const [catalog, { definition }] = await Promise.all([
      loadCatalog(folder),
      request('GET', `/api/agents/definitions/${encodeURIComponent(name)}?folder=${encodeURIComponent(folder)}`),
    ]);
    picker.open({
      title: t('setupTitle', { name }),
      note: t('setupNote'),
      saveLabel: t('save'),
      groups: [
        { key: 'tools', title: t('tools'), items: catalog.tools, selected: definition.tools, allLabel: t('allToolsDefault') },
        { key: 'skills', title: 'Skills', items: catalog.skills, selected: definition.skills ?? [] },
      ],
      async onSave(chosen) {
        const payload = await request('PUT', `/api/agents/definitions/${encodeURIComponent(name)}/setup`, { folder, ...chosen });
        toast(`${name}: ${t('setupSaved')}`);
        applyAgents(payload.snapshot);
        agentPanel.update(agents, { force: true });
      },
    });
  } catch (error) {
    toast(error.message, 'bad');
  }
}

async function chooseSkills(folder, selected, done) {
  try {
    const catalog = await loadCatalog(folder);
    picker.open({
      title: t('chooseSkills'),
      note: t('runSkillsNote'),
      saveLabel: t('confirm'),
      groups: [{ key: 'skills', title: 'Skills', items: catalog.skills, selected, max: 4 }],
      onSave: (chosen) => done(chosen.skills),
    });
  } catch (error) {
    toast(error.message, 'bad');
  }
}

const agentTerminal = createAgentTerminal({
  element: $('#terminal-panel'),
  scrim: $('#terminal-scrim'),
  api: {
    log: (id, version) => request('GET', `/api/agents/${encodeURIComponent(id)}/log?v=${encodeURIComponent(version)}`),
    command: (id, prompt) => request('POST', `/api/agents/${encodeURIComponent(id)}/command`, { prompt }),
    stop: (id) => request('DELETE', `/api/runs/${encodeURIComponent(id)}`),
  },
});

const agentPanel = createAgentPanel({
  showTerminal: (id) => agentTerminal.open(id),
  element: $('#agent-panel'),
  scrim: $('#agent-scrim'),
  loadCatalog,
  editSetup,
  openTerminal: (id, resume) => openTerminal('agent', id, resume),
  async saveModel(name, model) {
    try {
      const payload = await request('PUT', `/api/agents/definitions/${encodeURIComponent(name)}/model`, { model });
      toast(`${name}: ${t('modelSaved')}`);
      applyAgents(payload.snapshot);
      agentPanel.update(agents, { force: true });
    } catch (error) {
      toast(error.message, 'bad');
    }
  },
});

const agentsView = createAgentsView({
  viewport: $('#viewport'), board: $('#board'), tools: $('#camera-tools'), empty: $('#agents-empty'),
  onOpen(id) {
    const workflow = state.workflows.find((item) => `w:${item.id}` === id);
    if (workflow) drawer.open(workflow);
    else agentPanel.open(id);
  },
});

function renderBoard() {
  agentsView.update(boardItems(agents, state.workflows));
}

const runPanel = createRunPanel({
  element: $('#run-panel'),
  scrim: $('#run-scrim'),
  onError: (error) => toast(error.message, 'bad'),
  chooseSkills,
  editSetup,
  api: {
    options: (folder) => request('GET', `/api/runs/options?folder=${encodeURIComponent(folder)}`),
    start: (body) => request('POST', '/api/runs', body),
    stop: (id) => request('DELETE', `/api/runs/${encodeURIComponent(id)}`),
  },
});

const flowPanel = createFlowPanel({
  element: $('#flow-panel'),
  scrim: $('#flow-scrim'),
  onError: report,
  chooseSkills,
  api: {
    options: (folder) => request('GET', `/api/runs/options?folder=${encodeURIComponent(folder)}`),
    save: (id, flow) => (id ? request('PUT', `/api/flows/${encodeURIComponent(id)}`, flow) : request('POST', '/api/flows', flow)),
    getRun: (id) => request('GET', `/api/flows/runs/${encodeURIComponent(id)}`),
  },
});

const flowsView = createFlowsView({
  root: $('#view-flows'),
  onError: report,
  confirm: (message) => ask(message, true),
  onEdit: (flow) => flowPanel.openEditor(flow, ''),
  onDetail: (id) => flowPanel.openDetail(id),
  api: {
    save: (id, flow) => request('PUT', `/api/flows/${encodeURIComponent(id)}`, flow),
    run: (id) => request('POST', `/api/flows/${encodeURIComponent(id)}/run`),
    stop: (id) => request('POST', `/api/flows/${encodeURIComponent(id)}/stop`),
    remove: (id) => request('DELETE', `/api/flows/${encodeURIComponent(id)}`),
  },
});

function applyRuns({ available, runs }) {
  $('#open-run').hidden = !available;
  runPanel.update(runs);
}

$('#open-run').addEventListener('click', () => runPanel.open());

function renderTabs() {
  $('#open-run').textContent = t('runAgent');
  const view = location.hash === '#agents' ? 'agents' : location.hash === '#flows' ? 'flows' : 'tasks';
  $('#view-tasks').hidden = view !== 'tasks';
  $('#view-agents').hidden = view !== 'agents';
  $('#view-flows').hidden = view !== 'flows';
  $('#search').hidden = view !== 'tasks';
  const busy = agents.filter((agent) => !['done', 'idle', 'waiting'].includes(agent.activity)).length;
  for (const link of document.querySelectorAll('[data-view]')) {
    link.textContent = t({ agents: 'tabAgents', flows: 'tabFlows', tasks: 'tabTasks' }[link.dataset.view]);
    if (link.dataset.view === 'agents' && busy) link.append(h('b', {}, String(busy)));
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

function applyAgents(snapshot) {
  agents = snapshot.agents;
  renderTabs();
  renderBoard();
  agentPanel.update(agents);
  agentTerminal.update(agents);
}

window.addEventListener('hashchange', renderTabs);
$('#active-only').addEventListener('change', (event) => agentsView.setActiveOnly(event.target.checked));

/* ---------- live connection ---------- */

const usageMeters = createUsageMeters($('#usage'));
// Also refreshes the "renews in" wording while no number changes.
setInterval(() => usageMeters.render(), 60_000);

function connect() {
  const events = new EventSource('/api/events');
  events.addEventListener('usage', (event) => usageMeters.update(JSON.parse(event.data)));
  events.addEventListener('open', async () => {
    await loadSession().catch(() => {});
    state.connected = true;
    renderChrome();
  });
  events.addEventListener('snapshot', (event) => {
    state.connected = true;
    apply(JSON.parse(event.data));
  });
  events.addEventListener('agents', (event) => applyAgents(JSON.parse(event.data)));
  events.addEventListener('runs', (event) => applyRuns(JSON.parse(event.data)));
  events.addEventListener('flows', (event) => {
    const flows = JSON.parse(event.data);
    flowsView.update(flows);
    flowPanel.update(flows.runs);
  });
  events.addEventListener('error', () => {
    state.connected = false;
    renderChrome();
  });
}

/* ---------- controls ---------- */

$('#search').addEventListener('input', (event) => {
  state.query = event.target.value;
  renderList();
});
$('#folder').addEventListener('change', (event) => {
  state.folder = event.target.value;
  store('folder', state.folder);
  renderList();
});
$('#lang').addEventListener('click', () => {
  setLanguage(nextLanguage());
  store('lang', getLanguage());
  renderAll();
  usageMeters.render();
  drawer.update(state.workflows, { force: true });
  renderTabs();
  agentsView.render();
  agentPanel.update(agents, { force: true });
  agentTerminal.render();
  flowsView.render();
  flowPanel.render();
  runPanel.render();
});
$('#theme').addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  store('theme', theme);
  renderChrome();
});
document.addEventListener('keydown', (event) => {
  if ($('#confirm').open || $('#setup').open) return;
  // Escape closes a panel first; with none open it zooms back out to every project.
  if (event.key === 'Escape' && !drawer.isOpen() && !agentPanel.isOpen() && !runPanel.isOpen() && !agentTerminal.isOpen() && !flowPanel.isOpen() && !$('#view-agents').hidden) agentsView.overview();
  if (event.key === 'Escape' && drawer.isOpen()) drawer.close();
  if (event.key === 'Escape' && agentPanel.isOpen()) agentPanel.close();
  if (event.key === 'Escape' && runPanel.isOpen()) runPanel.close();
  if (event.key === 'Escape' && agentTerminal.isOpen()) agentTerminal.close();
  if (event.key === 'Escape' && flowPanel.isOpen()) flowPanel.close();
  if (event.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) {
    event.preventDefault();
    $('#search').focus();
  }
});

setInterval(() => {
  for (const node of document.querySelectorAll('[data-elapsed]')) node.textContent = elapsed(node.dataset.elapsed);
  for (const node of document.querySelectorAll('[data-rel]')) node.textContent = relativeTime(node.dataset.rel);
}, 1000);
setInterval(renderTimeline, 30_000);

renderAll();
renderTabs();
agentsView.render();
loadSession().catch(() => {}).finally(connect);
