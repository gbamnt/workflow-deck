import { h } from './dom.js';
import { createApiError, formatError } from './errors.js';
import { t, setLanguage, getLanguage, nextLanguage, relativeTime, elapsed } from './i18n.js';
import { createDrawer } from './drawer.js';
import { createTasksView } from './tasks-view.js';
import { createAgentsView } from './agents-view.js';
import { createAgentPanel } from './agent-panel.js';
import { createRunPanel } from './run-panel.js';
import { createAgentTerminal } from './agent-terminal.js';
import { createFlowsView } from './flows.js';
import { createFlowPanel } from './flow-editor.js';
import { createPicker } from './setup-editor.js';
import { character } from './character.js';
import { createCompaniesView } from './companies.js';
import { createLookEditor, setLooks } from './looks.js';
import { boardItems } from './scheduled.js';
import { createUsageMeters } from './usage.js';
import { createTeamView } from './team.js';
import { createTeamPanel } from './team-panel.js';
import { createNetworkView } from './network.js';
import { createProjects } from './projects.js';
import { createSettingsMenu } from './settings-menu.js';
import { createAgentsList } from './agents-list.js';
import { createChat } from './chat.js';
import { createFolderPicker } from './folder-picker.js';
import { createAssistantPicker } from './assistant-picker.js';
import { parseRoute, shortcutHash, parseShowOthers, normalizeOrigin, normalizeNowMode } from './nav.js';

const $ = (selector) => document.querySelector(selector);
const stored = (key, fallback) => {
  try { return localStorage.getItem(`wd.${key}`) ?? fallback; } catch { return fallback; }
};
const store = (key, value) => {
  try { localStorage.setItem(`wd.${key}`, value); } catch { /* storage may be blocked */ }
};

const initialShowOthers = parseShowOthers(stored('showOtherTasks', 'false'));

const state = {
  workflows: [],
  source: null,
  token: '',
  error: null,
  loaded: false,
  connected: false,
  filter: stored('filter', 'all'),
  showOtherTasks: initialShowOthers,
  origin: normalizeOrigin(stored('originFilter', 'all'), initialShowOthers),
  folder: stored('folder', ''),
  query: '',
  busy: new Set(),
};

setLanguage(stored('lang', navigator.language.startsWith('pt') ? 'pt' : 'en'));
let theme = stored('theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
let nowMode = normalizeNowMode(stored('nowMode', 'list'));

/* ---------- API ---------- */

async function loadSession() {
  const response = await fetch('/api/session');
  const session = await response.json();
  state.token = session.token;
  state.source = session.source;
}

async function request(method, path, body, extraHeaders = {}, retried = false) {
  const response = await fetch(path, {
    method,
    headers: { 'x-wd-token': state.token, ...(body ? { 'content-type': 'application/json' } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  // A restarted server issues a new token.
  if (response.status === 403 && payload.code === 'invalid_token' && !retried) {
    await loadSession();
    return request(method, path, body, extraHeaders, true);
  }
  if (!response.ok) throw createApiError(payload, response.statusText);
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
  tasksView.renderList();
  try {
    const { snapshot } = await request(method, workflowUrl(workflow, suffix), body);
    apply(snapshot);
    toast(`${workflow.name}: ${t(successKey)}`);
  } finally {
    state.busy.delete(workflow.id);
    tasksView.renderList();
  }
}

const report = (error) => toast(formatError(error), 'bad');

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
    report(error);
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
const tasksView = createTasksView({ root: $('#view-tasks'), state, store, drawer, actions });

/* ---------- chrome ---------- */

function renderChrome() {
  document.documentElement.lang = getLanguage() === 'pt' ? 'pt-BR' : 'en';
  document.documentElement.dataset.theme = theme;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  $('#search').placeholder = t('search');
  $('#search').setAttribute('aria-label', t('search'));
  settingsMenu.render();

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
  tasksView.render();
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

/* ---------- agents & chat ---------- */

let agents = [];

const picker = createPicker({ dialog: $('#setup') });
const folderPicker = createFolderPicker({
  dialog: $('#folder-picker'),
  api: { list: (path) => request('GET', `/api/folders?path=${encodeURIComponent(path ?? '')}`) },
});
const assistantPicker = createAssistantPicker({ dialog: $('#assistant-picker') });
const chooseFolder = (current, knownFolders, onPick) => folderPicker.open({ current, knownFolders, onPick });
const chooseAssistant = (opts) => assistantPicker.open(opts);
const loadCatalog = (folder) => request('GET', `/api/catalog?folder=${encodeURIComponent(folder ?? '')}`);

/** Changes which tools and skills an agent definition file gives its agent. */
async function editSetup(name, folder = '') {
  try {
    const [catalog, { definition }] = await Promise.all([
      loadCatalog(folder),
      request('GET', `/api/agents/definitions/${encodeURIComponent(name)}?folder=${encodeURIComponent(folder)}`),
    ]);
    const restricted = definition.tools.length > 0;
    const allowedTools = new Set(definition.tools);
    const toolGroup = restricted
      ? { key: 'tools', title: t('tools'), items: catalog.tools.filter((item) => allowedTools.has(item.name)), selected: definition.tools }
      : { key: 'tools', title: t('tools'), items: catalog.tools, selected: definition.tools, allLabel: t('allToolsDefault') };
    picker.open({
      title: t('setupTitle', { name }),
      note: t('setupNote'),
      saveLabel: t('save'),
      groups: [
        toolGroup,
        { key: 'skills', title: t('skills'), items: catalog.skills, selected: definition.skills ?? [] },
      ],
      async onSave(chosen) {
        const payload = await request('PUT', `/api/agents/definitions/${encodeURIComponent(name)}/setup`, { folder, ...chosen });
        toast(`${name}: ${t('setupSaved')}`);
        applyAgents(payload.snapshot);
        agentPanel.update(agents, { force: true });
        return true;
      },
    });
  } catch (error) {
    report(error);
  }
}

async function chooseSkills(folder, selected, done) {
  try {
    const catalog = await loadCatalog(folder);
    picker.open({
      title: t('chooseSkills'),
      note: t('runSkillsNote'),
      saveLabel: t('confirm'),
      groups: [{ key: 'skills', title: t('skills'), items: catalog.skills, selected, max: 4 }],
      onSave: (chosen) => done(chosen.skills),
    });
  } catch (error) {
    report(error);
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
      report(error);
    }
  },
});

function openBoardItem(id) {
  const workflow = state.workflows.find((item) => `w:${item.id}` === id);
  if (workflow) drawer.open(workflow);
  else agentPanel.open(id);
}

const agentsView = createAgentsView({
  viewport: $('#viewport'), board: $('#board'), tools: $('#camera-tools'), empty: $('#agents-empty'),
  onOpen: openBoardItem,
});

const agentsList = createAgentsList({ root: $('#agents-list'), onOpen: openBoardItem });
const projects = createProjects({
  select: $('#project-select'),
  button: $('#project-manage'),
  dialog: $('#project-dialog'),
  chooseFolder,
  confirm: (message) => ask(message, true),
  onError: report,
  onChange() {
    chat.reset();
    networkView.reload();
    companiesView.render();
  },
  api: {
    list: () => request('GET', '/api/projects'),
    create: (body) => request('POST', '/api/projects', body),
    update: (id, body) => request('PUT', `/api/projects/${encodeURIComponent(id)}`, body),
    remove: (id) => request('DELETE', `/api/projects/${encodeURIComponent(id)}`),
  },
});
const chat = createChat({
  async onCreateTeam(turn, projectId) {
    const body = { ...turn.teamProposal, folder: turn.folder, projectId, allowCommands: true };
    try {
      let created;
      try {
        created = await request('POST', '/api/network', { ...body, allowEdit: true });
      } catch (error) {
        if (error.code !== 'chat_edit_folder_refused') throw error;
        created = await request('POST', '/api/network', { ...body, allowEdit: false });
      }
      projects.select(projectId);
      networkView.show(created.network.id);
      location.hash = '#network';
    } catch (error) {
      report(error);
    }
  },
  root: $('#chat-root'),
  projects,
  chooseSkills,
  chooseFolder,
  chooseAssistant,
  confirm: (message) => ask(message, true),
  toast,
  onError: report,
  api: {
    options: (folder) => request('GET', `/api/runs/options?folder=${encodeURIComponent(folder)}`),
    list: () => request('GET', '/api/chat'),
    get: (id) => request('GET', `/api/chat/${encodeURIComponent(id)}`),
    create: (body) => request('POST', '/api/chat', body),
    update: (id, body) => request('PUT', `/api/chat/${encodeURIComponent(id)}`, body),
    remove: (id) => request('DELETE', `/api/chat/${encodeURIComponent(id)}`),
    send: (id, body) => request('POST', `/api/chat/${encodeURIComponent(id)}/messages`, body),
    stop: (id) => request('POST', `/api/chat/${encodeURIComponent(id)}/stop`),
    undo: (id, turnId, force) => request('POST', `/api/chat/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/undo`, { force }),
  },
});

function renderNowMode() {
  const modes = [['list', 'viewList'], ['map', 'viewMap']];
  const box = $('#now-mode');
  box.setAttribute('aria-label', t('nowViewLabel'));
  box.replaceChildren(...modes.map(([mode, label]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(nowMode === mode), onClick: () => setNowMode(mode),
  }, t(label))));
  $('#agents-list').hidden = nowMode !== 'list';
  $('#agents-map-wrap').hidden = nowMode !== 'map';
  $('#agents-hint').hidden = nowMode !== 'map';
}

function setNowMode(mode) {
  nowMode = normalizeNowMode(mode);
  store('nowMode', nowMode);
  renderNowMode();
  if (nowMode === 'map') agentsView.render();
  else agentsList.render();
}

function renderBoard() {
  const items = boardItems(agents, state.workflows);
  agentsList.update(items);
  agentsView.update(items);
}

const runPanel = createRunPanel({
  element: $('#run-panel'),
  scrim: $('#run-scrim'),
  onError: report,
  chooseSkills,
  chooseFolder,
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
  chooseFolder,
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

let teamView = null;

const lookEditor = createLookEditor({
  dialog: $('#look-dialog'),
  preview: (name, look) => character('writing', { id: name, type: name, look }),
  async save(name, look) {
    setLooks((await request('PUT', `/api/looks/${encodeURIComponent(name)}`, look)).looks);
    renderBoard();
    networkView.render();
    companiesView.render();
  },
  onError: report,
});

/** A team member's look, with a way to its tools and skills when it has its own agent file. */
const editAgent = (member) => lookEditor.open(member.name, {
  onSkills: member.agent && member.agent !== 'assistant' ? () => editSetup(member.agent) : null,
});

async function loadLooks() {
  try {
    setLooks((await request('GET', '/api/looks')).looks);
    renderBoard();
    companiesView.nudge();
  } catch (error) {
    report(error);
  }
}

const teamPanel = createTeamPanel({
  element: $('#team-panel'),
  scrim: $('#team-scrim'),
  confirm: (message) => ask(message, true),
  async onSaveMember(name, payload) {
    const ok = await teamView.change(() => request('PUT', `/api/team/members/${encodeURIComponent(name)}`, payload));
    if (ok) toast(t('teamSaved'));
    return ok;
  },
  async onRemoveMember(name) {
    const ok = await teamView.change(() => request('DELETE', `/api/team/members/${encodeURIComponent(name)}`));
    if (ok) toast(t('teamRemoved'));
    return ok;
  },
  async onAddMember(payload) {
    const ok = await teamView.change(() => request('POST', '/api/team/members', payload));
    if (ok) toast(t('teamMemberAdded'));
    return ok;
  },
  async onCreateTeam(payload) {
    const ok = await teamView.change(() => request('POST', '/api/team/teams', payload));
    if (ok) toast(t('teamCreated'));
    return ok;
  },
});

teamView = createTeamView({
  root: $('#view-team'),
  panel: teamPanel,
  confirm: (message) => ask(message, true),
  toast,
  onError: report,
  onEditLook: (name) => lookEditor.open(name, { onSkills: () => editSetup(name) }),
  onChatWithTeam(teamId) {
    location.hash = '#chat';
    chat.openWithTeam(teamId);
  },
  api: {
    load: () => request('GET', '/api/team'),
    getMember: (name) => request('GET', `/api/team/members/${encodeURIComponent(name)}`),
    setBoss: (name, boss) => request('PUT', '/api/team/boss', { name, boss }),
    setChief: (teamId, chief) => request('PUT', `/api/team/teams/${encodeURIComponent(teamId)}/chief`, { chief }),
    removeTeam: (teamId) => request('DELETE', `/api/team/teams/${encodeURIComponent(teamId)}`),
    undo: () => request('POST', '/api/team/undo'),
  },
});
const networkView = createNetworkView({
  root: $('#view-network'),
  projects,
  confirm: (message) => ask(message, true),
  onError: report,
  onEditAgent: editAgent,
  chooseSkills,
  api: {
    options: (folder) => request('GET', `/api/runs/options?folder=${encodeURIComponent(folder)}`),
    list: () => request('GET', '/api/network'),
    get: (id) => request('GET', `/api/network/${encodeURIComponent(id)}`),
    create: (body) => request('POST', '/api/network', body),
    update: (id, body) => request('PUT', `/api/network/${encodeURIComponent(id)}`, body),
    remove: (id) => request('DELETE', `/api/network/${encodeURIComponent(id)}`),
    send: (id, body) => request('POST', `/api/network/${encodeURIComponent(id)}/messages`, body),
    stop: (id) => request('POST', `/api/network/${encodeURIComponent(id)}/stop`),
    decide: (id, messageId, run, always) => request('POST', `/api/network/${encodeURIComponent(id)}/commands/${encodeURIComponent(messageId)}`, { run, always }),
    restore: (id, messageId) => request('POST', `/api/network/${encodeURIComponent(id)}/restore/${encodeURIComponent(messageId)}`),
    undo: (id, turnId, force) => request('POST', `/api/network/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/undo`, { force }),
  },
});
const companiesView = createCompaniesView({
  root: $('#view-companies'),
  api: { projects: () => request('GET', '/api/projects'), teams: () => request('GET', '/api/network') },
  onEditAgent: editAgent,
  selected: () => projects.id(),
  onOpenTeam(team) {
    projects.select(team.projectId ?? '');
    networkView.show(team.id);
    location.hash = '#network';
  },
  onNewProject: () => $('#project-manage').click(),
  onNewTeam(projectId) {
    projects.select(projectId);
    location.hash = '#network';
    networkView.create();
  },
  onChat(projectId) {
    projects.select(projectId);
    location.hash = '#chat';
  },
  onError: report,
});
let shownView = '';

function applyRuns({ available, runs }) {
  $('#open-run').hidden = !available;
  runPanel.update(runs);
}

$('#open-run').addEventListener('click', () => runPanel.open());

const NAV_LABELS = { companies: 'tabCompanies', chat: 'tabChat', now: 'tabNow', team: 'tabTeam', routines: 'tabRoutines' };

function renderTabs() {
  $('#open-run').textContent = t('runAgent');
  const route = parseRoute(location.hash);
  $('#view-chat').hidden = route.view !== 'chat';
  $('#view-tasks').hidden = route.view !== 'tasks';
  $('#view-agents').hidden = route.view !== 'agents';
  $('#view-flows').hidden = route.view !== 'flows';
  $('#view-team').hidden = route.view !== 'team';
  $('#view-network').hidden = route.view !== 'network';
  $('#view-companies').hidden = route.view !== 'companies';
  $('#routines-nav').hidden = route.screen !== 'routines';
  document.body.classList.toggle('view-chat-active', route.view === 'chat');

  if (route.screen === 'routines') {
    $('#routines-note').textContent = t(`routineNote_${route.routineTab}`);
    for (const link of document.querySelectorAll('[data-routine-tab]')) {
      const tab = link.dataset.routineTab;
      link.textContent = t({ flows: 'subtabFlows', tasks: 'subtabTasks' }[tab]);
      if (tab === route.routineTab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  // Every screen but the chat says what it is for; a team also offers the way back.
  const inTeam = route.view === 'network';
  $('#page-head').hidden = route.view === 'chat';
  $('#page-title').textContent = t(`head_${inTeam ? 'network' : route.screen}`);
  $('#page-desc').textContent = t(`desc_${inTeam ? 'network' : route.screen}`);
  $('#page-back').hidden = !inTeam;
  $('#page-back').textContent = `← ${t('head_companies')}`;

  // Read again each time the tab is opened, so new or edited agents show up.
  if (route.view === 'team' && shownView !== 'team' && state.token) teamView.load();
  if (route.view === 'network' && shownView !== 'network' && state.token) networkView.load();
  if (route.view === 'companies' && shownView !== 'companies' && state.token) companiesView.load();
  shownView = state.token ? route.view : '';
  $('#search').hidden = route.view !== 'tasks';
  const busy = agents.filter((agent) => !['done', 'idle', 'waiting'].includes(agent.activity)).length;
  for (const link of document.querySelectorAll('[data-nav]')) {
    const screen = link.dataset.nav;
    link.replaceChildren(h('span', {}, t(NAV_LABELS[screen])), h('small', { class: 'nav-hint' }, t(`hint_${screen}`)));
    if (screen === 'now' && busy) link.append(h('b', {}, String(busy)));
    if (screen === route.screen) link.setAttribute('aria-current', 'page');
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
$('#active-only').addEventListener('change', (event) => {
  agentsView.setActiveOnly(event.target.checked);
  agentsList.setActiveOnly(event.target.checked);
});

/* ---------- live connection ---------- */

const usageMeters = createUsageMeters($('#usage'));
// Also refreshes the "renews in" wording while no number changes.
setInterval(() => usageMeters.render(), 60_000);

function connect() {
  const events = new EventSource('/api/events');
  events.addEventListener('usage', (event) => usageMeters.update(JSON.parse(event.data)));
  events.addEventListener('open', async () => {
    await loadSession().catch(() => {});
    if (state.token) await loadLooks();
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
  events.addEventListener('chats', () => chat.refresh());
  events.addEventListener('network', () => { networkView.nudge(); companiesView.nudge(); });
  events.addEventListener('error', () => {
    state.connected = false;
    renderChrome();
  });
}

/* ---------- controls ---------- */

$('#search').addEventListener('input', (event) => {
  state.query = event.target.value;
  tasksView.renderList();
});
$('#folder').addEventListener('change', (event) => {
  state.folder = event.target.value;
  store('folder', state.folder);
  tasksView.renderList();
});
$('#show-other-tasks').addEventListener('change', (event) => {
  state.showOtherTasks = event.target.checked;
  store('showOtherTasks', String(state.showOtherTasks));
  state.origin = normalizeOrigin(state.origin, state.showOtherTasks);
  store('originFilter', state.origin);
  renderAll();
});

const settingsMenu = createSettingsMenu({
  root: $('#settings-wrap'),
  button: $('#settings-btn'),
  menu: $('#settings-menu'),
  getLanguage,
  getTheme: () => theme,
  async onLogin(provider) {
    try {
      const { demo } = await request('POST', `/api/accounts/${provider}/login`);
      toast(t(demo ? 'demoNothingOpened' : 'accountOpened'));
    } catch (error) {
      report(error);
    }
  },
  onLanguage() {
    setLanguage(nextLanguage());
    store('lang', getLanguage());
    renderAll();
    usageMeters.render();
    drawer.update(state.workflows, { force: true });
    renderTabs();
    renderNowMode();
    agentsList.render();
    agentsView.render();
    agentPanel.update(agents, { force: true });
    agentTerminal.render();
    flowsView.render();
    flowPanel.render();
    runPanel.render();
    teamView.render();
    teamPanel.render();
    projects.render();
    networkView.render();
    chat.render();
  },
  onTheme() {
    theme = theme === 'dark' ? 'light' : 'dark';
    store('theme', theme);
    renderChrome();
  },
});

document.addEventListener('keydown', (event) => {
  if ($('#confirm').open || $('#setup').open || $('#folder-picker').open || $('#assistant-picker').open || $('#project-dialog').open || document.querySelector('.net-dialog')?.open) return;
  if (event.key === 'Escape' && usageMeters.isOpen()) {
    event.preventDefault();
    usageMeters.close({ returnFocus: true });
    return;
  }
  if (event.key === 'Escape' && settingsMenu.isOpen()) {
    event.preventDefault();
    settingsMenu.close({ returnFocus: true });
    return;
  }
  if (event.key === 'Escape' && chat.isDrawerOpen()) {
    event.preventDefault();
    chat.closeDrawer();
    return;
  }
  // Escape closes a panel first; with none open it zooms back out to every project.
  if (event.key === 'Escape' && !drawer.isOpen() && !agentPanel.isOpen() && !runPanel.isOpen() && !agentTerminal.isOpen() && !flowPanel.isOpen() && !teamPanel.isOpen() && !$('#view-agents').hidden && nowMode === 'map') agentsView.overview();
  if (event.key === 'Escape' && drawer.isOpen()) drawer.close();
  if (event.key === 'Escape' && agentPanel.isOpen()) agentPanel.close();
  if (event.key === 'Escape' && runPanel.isOpen()) runPanel.close();
  if (event.key === 'Escape' && agentTerminal.isOpen()) agentTerminal.close();
  if (event.key === 'Escape' && flowPanel.isOpen()) flowPanel.close();
  if (event.key === 'Escape' && teamPanel.isOpen()) teamPanel.close();
  const nextHash = shortcutHash(event.key, {
    activeTag: document.activeElement?.tagName ?? '',
    isContentEditable: Boolean(document.activeElement?.isContentEditable),
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
  });
  if (nextHash) {
    event.preventDefault();
    if (settingsMenu.isOpen()) settingsMenu.close();
    if (usageMeters.isOpen()) usageMeters.close();
    location.hash = nextHash;
    return;
  }
  if (event.key === '/' && !$('#search').hidden && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')) {
    event.preventDefault();
    $('#search').focus();
  }
});

setInterval(() => {
  for (const node of document.querySelectorAll('[data-elapsed]')) node.textContent = elapsed(node.dataset.elapsed);
  for (const node of document.querySelectorAll('[data-rel]')) node.textContent = relativeTime(node.dataset.rel);
}, 1000);
setInterval(() => tasksView.renderTimeline(), 30_000);

renderAll();
renderTabs();
renderNowMode();
agentsList.render();
agentsView.render();
loadSession().catch(() => {}).finally(async () => {
  // Opening straight on the team tab needs the session first.
  await projects.load();
  renderTabs();
  chat.load();
  connect();
});
