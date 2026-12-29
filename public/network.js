// "Live team": boxes for the agents, lines for who wrote to whom, and a chat with each one.
import { character } from './character.js';
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t } from './i18n.js';
import { lookOf } from './looks.js';
import { renderMarkdown } from './markdown.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PERSON = 'user';
const MAX_NODES = 8;
const PENDING = new Set(['queued', 'working']);
const ENGINE_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', open: 'Open source' };

const svg = (tag, attrs) => {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  return element;
};

/** The person sits on the left; the agents spread over an ellipse to their right. Positions are percentages. */
export function layoutNodes(names) {
  const spots = new Map([[PERSON, { x: 10, y: 50 }]]);
  if (names.length === 1) return spots.set(names[0], { x: 60, y: 50 });
  names.forEach((name, index) => {
    const angle = Math.PI + (2 * Math.PI * index) / names.length;
    spots.set(name, { x: 60 + 29 * Math.cos(angle), y: 50 + 37 * Math.sin(angle) });
  });
  return spots;
}

/** One line per pair that exchanged messages, with how many and whether one is on its way right now. */
export function linksOf(messages) {
  const links = new Map();
  for (const message of messages) {
    const [a, b] = [message.from, message.to].sort();
    const id = `${a}\n${b}`;
    const link = links.get(id) ?? { a, b, count: 0, active: null };
    link.count += 1;
    if (PENDING.has(message.status)) link.active = { from: message.from, to: message.to };
    links.set(id, link);
  }
  return [...links.values()];
}

export function createNetworkView({ root, api, projects, confirm, onError, onEditAgent, chooseSkills }) {
  let networks = [];
  let current = null;
  let options = { providers: [], agents: [], folders: [] };
  let selected = '';

  const select = h('select', { class: 'net-select', onchange: () => open(select.value) });
  const newButton = h('button', { type: 'button', class: 'btn primary', onclick: () => edit(null) });
  const editButton = h('button', { type: 'button', class: 'btn', onclick: () => edit(current) });
  const removeButton = h('button', { type: 'button', class: 'btn ghost', onclick: remove });
  const stopButton = h('button', { type: 'button', class: 'btn danger', onclick: () => run(() => api.stop(current.id)) });
  const folderLine = h('span', { class: 'muted net-folder' });
  const empty = h('p', { class: 'empty' });
  const map = h('div', { class: 'net-map' });
  const chatTitle = h('h2', {});
  const chatLog = h('div', { class: 'net-log', 'aria-live': 'polite' });
  const input = h('textarea', { rows: 3, maxlength: 6000 });
  const sendButton = h('button', { type: 'submit', class: 'btn primary' });
  const note = h('p', { class: 'muted net-note' });
  const form = h('form', { class: 'net-form', onsubmit: send }, input, sendButton);
  const lookButton = h('button', { type: 'button', class: 'btn sm', onclick: () => onEditAgent(current.nodes.find((node) => node.name === selected)) });
  const chat = h('section', { class: 'net-chat card' }, h('div', { class: 'card-head' }, chatTitle, lookButton), chatLog, form, note);
  const body = h('div', { class: 'net-body' }, map, chat);
  const dialog = h('dialog', { class: 'confirm net-dialog' });
  root.append(h('div', { class: 'net-bar' }, select, folderLine, newButton, editButton, removeButton, stopButton), empty, body, dialog);

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    form.requestSubmit();
  });

  async function run(action) {
    try {
      const result = await action();
      if (result?.network) current = result.network;
      render();
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  async function send(event) {
    event.preventDefault();
    const text = input.value.trim();
    const to = selected || current?.nodes[0]?.name;
    if (!text || !current) return;
    input.value = '';
    if (!(await run(() => api.send(current.id, { to, text })))) input.value = text;
  }

  async function undo(message, force = false) {
    try {
      current = (await api.undo(current.id, message.turnId, force)).network;
      render();
    } catch (error) {
      if (!force && error.code === 'chat_undo_conflict' && Array.isArray(error.conflicts)) {
        if (await confirm(t('chatUndoConflictConfirm', { files: error.conflicts.join(', ') }))) await undo(message, true);
        return;
      }
      onError(error);
    }
  }

  function commandCard(message) {
    const { text, state, code, output, outside, snapshot, restored, noBackup } = message.command;
    const decide = (runIt, always = false) => run(() => api.decide(current.id, message.id, runIt, always));
    const restore = async () => { if (await confirm(t('netRestoreConfirm'))) await run(() => api.restore(current.id, message.id)); };
    return h(
      'div',
      { class: `net-command ${state}` },
      h('strong', {}, t(`netCommand_${state}`, { code })),
      h('span', { class: 'muted' }, ` · ${t(outside ? 'netOutside' : 'netInside')}`),
      noBackup ? h('p', { class: 'muted' }, t('netNoBackup')) : null,
      h('pre', {}, text),
      state === 'pending' ? h('div', { class: 'net-actions' },
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => decide(false) }, t('netCommandRefuse')),
        outside ? h('button', { type: 'button', class: 'btn sm', onclick: () => decide(true, true) }, t('netAllowAlways')) : null,
        h('button', { type: 'button', class: 'btn sm primary', onclick: () => decide(true) }, t(outside ? 'netAllowOnce' : 'netCommandRun'))) : null,
      snapshot && state === 'done' ? h('button', { type: 'button', class: 'btn sm ghost', disabled: restored, onclick: restore }, t(restored ? 'netRestored' : 'netRestore')) : null,
      output ? h('details', {}, h('summary', {}, t('netCommandOutput')), h('pre', {}, output)) : null,
    );
  }

  function changesList(message) {
    return h(
      'div',
      { class: 'net-changes' },
      h('strong', {}, t('chatChangedFiles', { n: message.changes.length })),
      message.undoneAt
        ? h('em', {}, t('chatUndone'))
        : h('button', { type: 'button', class: 'btn sm', onclick: () => undo(message) }, t('chatUndo')),
      h('ul', {}, message.changes.map((file) => h('li', {}, file.path))),
    );
  }

  async function open(id) {
    selected = '';
    await run(async () => (id ? api.get(id) : null));
  }

  async function remove() {
    if (!(await confirm(t('netConfirmRemove')))) return;
    await run(() => api.remove(current.id));
    current = null;
    await refresh();
  }

  async function refresh() {
    try {
      networks = projects.filter((await api.list()).networks);
      const id = networks.some((item) => item.id === current?.id) ? current.id : networks[0]?.id;
      current = id ? (await api.get(id)).network : null;
      render();
    } catch (error) {
      onError(error);
    }
  }

  async function load() {
    try {
      options = await api.options('');
    } catch (error) {
      onError(error);
    }
    await refresh();
  }

  function renderBar() {
    select.replaceChildren(...networks.map((item) => h('option', { value: item.id }, item.title || item.folder)));
    if (current) select.value = current.id;
    select.hidden = !current;
    folderLine.textContent = current?.folder ?? '';
    newButton.textContent = t('netNew');
    editButton.textContent = t('netEdit');
    removeButton.textContent = t('netRemove');
    stopButton.textContent = t('netStop');
    editButton.hidden = !current;
    removeButton.hidden = !current;
    stopButton.hidden = !current?.messages.some((message) => PENDING.has(message.status) || message.command?.state === 'running');
  }

  function box(name, spot, node) {
    const status = node?.status ?? 'idle';
    const element = h(
      'button',
      {
        type: 'button',
        class: `net-node ${status}${node ? '' : ' person'}`,
        'aria-pressed': String(selected === name),
        onclick: () => { selected = selected === name || !node ? '' : name; render(); },
      },
      node ? h('span', { class: 'net-figure' }, character(status === 'working' ? 'writing' : 'waiting', { id: name, type: name, look: lookOf(name) ?? lookOf(node.agent) })) : null,
      h('strong', {}, node ? name : t('you')),
      node ? h('span', { class: 'net-engine' }, `${ENGINE_NAMES[node.provider]}${node.model ? ` · ${node.model}` : ''}`) : null,
      node ? h('span', { class: 'net-status' }, t(`netStatus_${status}`)) : null,
    );
    element.style.left = `${spot.x}%`;
    element.style.top = `${spot.y}%`;
    return element;
  }

  function renderMap() {
    const spots = layoutNodes(current.nodes.map((node) => node.name));
    const lines = svg('svg', { class: 'net-lines', viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const counts = [];
    for (const link of linksOf(current.messages)) {
      const from = spots.get(link.active?.from ?? link.a);
      const to = spots.get(link.active?.to ?? link.b);
      if (!from || !to) continue;
      const related = !selected || link.a === selected || link.b === selected;
      lines.append(svg('line', {
        x1: from.x, y1: from.y, x2: to.x, y2: to.y,
        class: `net-line${link.active ? ' active' : ''}${related ? '' : ' faded'}`,
      }));
      const count = h('span', { class: 'net-count' }, String(link.count));
      count.style.left = `${(from.x + to.x) / 2}%`;
      count.style.top = `${(from.y + to.y) / 2}%`;
      counts.push(count);
    }
    const boxes = [box(PERSON, spots.get(PERSON), null), ...current.nodes.map((node) => box(node.name, spots.get(node.name), node))];
    map.replaceChildren(lines, ...counts, ...boxes);
  }

  /* Long messages and command results start folded; what was opened stays open while the list is redrawn. */
  const unfolded = new Set();
  const LONG = 420;

  const who = (name) => (name === PERSON ? t('you') : name);

  function outputBubble(message, title) {
    return h('article', { class: 'net-message output' },
      h('details', { open: unfolded.has(message.id), ontoggle: (event) => (event.currentTarget.open ? unfolded.add(message.id) : unfolded.delete(message.id)) },
        h('summary', {}, `${title} → ${who(message.to)}`),
        h('pre', {}, message.text)),
      message.error ? h('p', { class: 'net-error' }, formatError({ code: message.errorCode ?? '', message: message.error })) : null);
  }

  function bubble(message) {
    // What the dashboard writes back to an agent in your name is not something you typed.
    if (message.from === PERSON && /^Command:\n/.test(message.text)) return outputBubble(message, t('netOutputTitle'));
    if (message.from === PERSON && /^The person refused/.test(message.text)) return outputBubble(message, t('netRefusedTitle'));
    const text = message.text || (message.status === 'done' && !message.command && !message.changes ? t('netNoAnswer') : '');
    return h(
      'article',
      { class: `net-message ${message.status}${message.from === PERSON ? ' mine' : ''}` },
      h('header', {}, `${who(message.from)} → ${who(message.to)}`, message.status === 'done' ? null : h('em', {}, t(`netMessage_${message.status}`))),
      h('div', { class: `markdown${text.length > LONG && !unfolded.has(message.id) ? ' clip' : ''}` }, renderMarkdown(text)),
      text.length > LONG ? h('button', {
        type: 'button', class: 'btn ghost sm more',
        onclick: () => { if (!unfolded.delete(message.id)) unfolded.add(message.id); renderChat(); },
      }, t(unfolded.has(message.id) ? 'netLess' : 'netMore')) : null,
      message.command ? commandCard(message) : null,
      message.changes ? changesList(message) : null,
      message.editError ? h('p', { class: 'net-error' }, formatError({ code: message.editErrorCode ?? '', message: message.editError })) : null,
      message.error ? h('p', { class: 'net-error' }, formatError({ code: message.errorCode ?? '', message: message.error })) : null,
      message.unknown ? h('p', { class: 'net-error' }, t('netUnknown', { names: message.unknown.join(', ') })) : null,
    );
  }

  function renderChat() {
    const target = selected || current.nodes[0].name;
    const shown = selected ? current.messages.filter((message) => message.from === selected || message.to === selected) : current.messages;
    const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 80;
    chatTitle.textContent = selected ? t('netChatWith', { name: selected }) : t('netAllMessages');
    chatLog.replaceChildren(...(shown.length ? shown.map(bubble) : [h('p', { class: 'empty' }, t('netNoMessages'))]));
    if (atBottom) chatLog.scrollTop = chatLog.scrollHeight;
    lookButton.textContent = t('lookButton');
    lookButton.hidden = !selected;
    input.placeholder = t('netPrompt', { name: target });
    input.setAttribute('aria-label', input.placeholder);
    sendButton.textContent = t('netSend');
    note.textContent = t('netTurns', { used: current.used, limit: current.limit });
  }

  function render() {
    renderBar();
    empty.textContent = t('netEmpty');
    empty.hidden = Boolean(current);
    body.hidden = !current;
    if (!current) return;
    if (selected && !current.nodes.some((node) => node.name === selected)) selected = '';
    renderMap();
    renderChat();
  }

  /* ---------- editor ---------- */

  const field = (label, control) => h('label', { class: 'net-field' }, h('span', {}, label), control);
  const option = (value, label, chosen) => h('option', { value, selected: value === chosen }, label);

  function nodeRow(node, rows) {
    const usable = options.providers.filter((provider) => provider.available);
    const name = h('input', { type: 'text', value: node.name, maxlength: 40, required: true, 'aria-label': t('netAgentName') });
    const provider = h('select', { 'aria-label': t('provider') }, usable.map((item) => option(item.id, ENGINE_NAMES[item.id] ?? item.label, node.provider)));
    const model = h('select', { 'aria-label': t('model') });
    const agent = h('select', { 'aria-label': t('netAgentFile') }, options.agents.map((item) => option(item.name, item.name, node.agent)));
    const role = h('input', { type: 'text', value: node.role, maxlength: 1500, placeholder: t('netRoleHint'), 'aria-label': t('netRole') });
    const fillModels = () => {
      const found = usable.find((item) => item.id === provider.value)?.models ?? [];
      model.replaceChildren(option('', t('agentDefault'), node.model), ...found.map((id) => option(id, id, node.model)));
    };
    provider.addEventListener('change', fillModels);
    fillModels();
    let skills = [...(node.skills ?? [])];
    const skillsButton = h('button', { type: 'button', class: 'btn sm' });
    const showSkills = () => { skillsButton.textContent = t('netSkills', { n: skills.length }); };
    skillsButton.addEventListener('click', () => chooseSkills('', skills, (chosen) => { skills = chosen; showSkills(); return true; }));
    showSkills();
    const row = { read: () => ({ name: name.value.trim(), provider: provider.value, model: model.value, agent: agent.value, role: role.value.trim(), skills }) };
    row.element = h(
      'div',
      { class: 'net-row' },
      name, provider, model, agent, role, skillsButton,
      h('button', {
        type: 'button', class: 'btn ghost square', 'aria-label': t('netRemoveAgent'),
        onclick: () => { if (rows.length === 1) return; rows.splice(rows.indexOf(row), 1); row.element.remove(); },
      }, icon('trash')),
    );
    return row;
  }

  function edit(network) {
    const usable = options.providers.filter((provider) => provider.available).map((provider) => provider.id);
    const starters = [
      { name: t('netStarterLead'), provider: 'claude', role: t('netStarterLeadRole') },
      { name: t('netStarterMaker'), provider: 'codex', role: t('netStarterMakerRole') },
      { name: t('netStarterCritic'), provider: 'gemini', role: t('netStarterCriticRole') },
    ];
    const nodes = network?.nodes ?? starters.map((node) => ({
      ...node, provider: usable.includes(node.provider) ? node.provider : usable[0], model: '', agent: 'assistant',
    }));
    let folder = network?.folder ?? projects.folder('');

    const title = h('input', { type: 'text', value: network?.title ?? '', maxlength: 60 });
    const folderButton = h('button', { type: 'button', class: 'btn' }, folder || t('netChooseFolder'));
    folderButton.addEventListener('click', () => projects.chooseFolder(folder, options.folders, (picked) => {
      folder = picked;
      folderButton.textContent = picked;
    }, network?.projectId));
    // A new team starts able to work; each command still waits for a click.
    const allowEdit = h('input', { type: 'checkbox', checked: network ? Boolean(network.allowEdit) : true });
    const allowCommands = h('input', { type: 'checkbox', checked: network ? Boolean(network.allowCommands) : true });
    const forget = h('input', { type: 'checkbox' });
    const check = (control, label) => h('label', { class: 'net-check' }, control, h('span', {}, label));
    const limit = h('input', { type: 'number', min: 1, max: 40, value: network?.limit ?? 12 });
    const rows = [];
    const list = h('div', { class: 'net-rows' });
    const add = (node) => { const row = nodeRow(node, rows); rows.push(row); list.append(row.element); };
    nodes.forEach(add);
    const addButton = h('button', { type: 'button', class: 'btn sm' }, t('netAddAgent'));
    addButton.addEventListener('click', () => {
      if (rows.length < MAX_NODES) add({ name: `${t('netAgentName')}-${rows.length + 1}`, provider: usable[0], model: '', agent: 'assistant', role: '' });
    });

    const save = async (event) => {
      event.preventDefault();
      const payload = { title: title.value.trim(), folder, limit: Number(limit.value), allowEdit: allowEdit.checked, allowCommands: allowCommands.checked, forgetAllowed: forget.checked, nodes: rows.map((row) => row.read()) };
      const ok = await run(() => (network ? api.update(network.id, payload) : api.create({ ...payload, projectId: projects.id() })));
      if (!ok) return;
      dialog.close();
      await refresh();
    };

    dialog.replaceChildren(h(
      'form',
      { onsubmit: save },
      h('h2', {}, t(network ? 'netEdit' : 'netNew')),
      field(t('netName'), title),
      field(t('folderLabel'), folderButton),
      field(t('netLimit'), limit),
      h('p', { class: 'muted' }, t('netAgentsHint')),
      list,
      addButton,
      check(allowEdit, t('netAllowEdit')),
      check(allowCommands, t('netAllowCommands')),
      network?.allowed?.length ? check(forget, t('netForget', { list: network.allowed.join(' | ') })) : null,
      h('p', { class: 'muted' }, t('netPowers')),
      h('div', { class: 'net-actions' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dialog.close() }, t('cancel')),
        h('button', { type: 'submit', class: 'btn primary' }, t('save'))),
    ));
    dialog.showModal();
  }

  let queued = null;
  return {
    load,
    render,
    /** A new team for the chosen project, asked from the start page. */
    async create() {
      await load();
      edit(null);
    },
    /** Opens this team the next time the screen is shown. */
    show(id) {
      current = { id };
      selected = '';
    },
    /** The person switched project: show that project's teams. */
    reload() {
      current = null;
      selected = '';
      return root.hidden ? null : refresh();
    },
    /** Several changes can arrive at once; they are read back together. */
    nudge() {
      if (root.hidden || queued) return;
      queued = setTimeout(() => { queued = null; refresh(); }, 250);
    },
  };
}
