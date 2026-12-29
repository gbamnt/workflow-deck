// The agent terminal: one agent's tasks and steps as they happen, and a line to send it more work.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t, absoluteTime } from './i18n.js';

const POLL_MS = 1500;
const NEAR_BOTTOM_PX = 40;
const TASK_MARK = { completed: '✔', in_progress: '▶', pending: '○' };

export function createAgentTerminal({ element, scrim, api }) {
  let openId = null;
  let agents = [];
  let data = { version: '', lines: [], tasks: [], run: null };
  let shown = '';
  let timer = null;
  let parts = null;

  const agentNow = () => agents.find((item) => item.id === openId) ?? null;

  function close() {
    openId = null;
    clearTimeout(timer);
    element.hidden = true;
    scrim.hidden = true;
  }

  function fail(message) {
    parts.error.textContent = message;
  }

  function line(entry) {
    if (entry.kind === 'step') {
      return h('div', { class: `term-line step ${entry.ok === false ? 'bad' : ''}`, title: absoluteTime(entry.at) },
        h('span', {}, entry.ok === false ? '✖' : entry.ok ? '✔' : '…'),
        h('p', {}, h('b', {}, entry.tool), entry.text ? ` ${entry.text}` : ''));
    }
    return h('div', { class: `term-line ${entry.kind}`, title: entry.at ? absoluteTime(entry.at) : '' },
      h('span', {}, entry.kind === 'prompt' ? '>' : entry.kind === 'error' ? '✖' : '●'),
      h('p', {}, entry.text));
  }

  /** What the dashboard's own run says, until the transcript shows it. */
  function pendingLines() {
    const { run, lines } = data;
    if (!run) return [];
    const extra = [];
    if (run.status === 'running' && !lines.length) extra.push({ kind: 'prompt', text: run.prompt }, { kind: 'text', text: t('termStarting') });
    if (run.status === 'failed') extra.push({ kind: 'error', text: formatError(run) });
    if (run.status === 'done' && !lines.some((entry) => entry.kind === 'text')) extra.push({ kind: 'text', text: run.result });
    return extra;
  }

  function draw() {
    const agent = agentNow();
    const running = data.run?.status === 'running';
    parts.title.textContent = agent?.title || agent?.type || data.run?.agent || '';
    parts.state.textContent = agent
      ? [t(`a_${agent.activity}`), agent.target].filter(Boolean).join(' · ')
      : running ? t('termStarting') : '';

    const next = JSON.stringify([data.lines, data.tasks, data.run, t('termTasks')]);
    if (next !== shown) {
      shown = next;
      const log = parts.log;
      const follow = log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_BOTTOM_PX;
      const entries = [...data.lines, ...pendingLines()];
      log.replaceChildren(...(entries.length ? entries.map(line) : [h('p', { class: 'muted' }, t('termEmpty'))]));
      if (follow) log.scrollTop = log.scrollHeight;
      parts.tasks.hidden = !data.tasks.length;
      parts.tasks.replaceChildren(h('h3', {}, t('termTasks')), h('ul', {}, data.tasks.map((task) => h('li', { dataset: { status: task.status } },
        h('b', {}, TASK_MARK[task.status] ?? TASK_MARK.pending), task.subject))));
    }
    if (parts.send) parts.send.disabled = running;
    parts.stop.hidden = !running;
  }

  async function poll() {
    const id = openId;
    if (!id) return;
    try {
      const found = await api.log(id, data.version);
      if (id !== openId) return;
      // An unchanged transcript answers with its version and the run only.
      data = found.lines ? found : { ...data, run: found.run };
      fail('');
      draw();
    } catch (error) {
      if (id !== openId) return;
      fail(formatError(error));
    }
    timer = setTimeout(poll, POLL_MS);
  }

  async function send(input) {
    const prompt = input.value.trim();
    if (!prompt || parts.send.disabled) return;
    parts.send.disabled = true;
    try {
      const { run } = await api.command(openId, prompt);
      input.value = '';
      // A copied conversation gets a new id, so the terminal moves to follow it.
      const id = `s:${run.sessionId}`;
      if (id !== openId) show(id);
    } catch (error) {
      fail(formatError(error));
      parts.send.disabled = false;
    }
  }

  function mainOf(id) {
    let agent = agents.find((item) => item.id === id);
    while (agent?.parentId) agent = agents.find((item) => item.id === agent.parentId);
    return agent?.id ?? id;
  }

  function inputArea(agent) {
    const id = openId;
    if (agent && agent.kind !== 'session') {
      return [
        h('p', { class: 'muted' }, t('termSubagent')),
        h('div', { class: 'term-actions' }, h('button', { type: 'button', class: 'btn', onClick: () => show(mainOf(id)) }, t('termMain'))),
      ];
    }
    if (agent && agent.provider !== 'claude') return [h('p', { class: 'muted' }, t('termOnlyClaude'))];
    const input = h('textarea', {
      rows: '2', 'aria-label': t('termInput'), placeholder: t('termInput'),
      onKeydown: (event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        send(input);
      },
    });
    parts.input = input;
    parts.send = h('button', { type: 'button', class: 'btn primary', onClick: () => send(input) }, icon('play'), t('termSend'));
    return [
      input,
      h('div', { class: 'term-actions' }, h('small', {}, t('termHint')), parts.stop, parts.send),
      h('p', { class: 'note' }, t('termReadOnly')),
    ];
  }

  function build() {
    parts = {
      title: h('h2', { id: 'terminal-title' }),
      state: h('small', { class: 'muted' }),
      tasks: h('section', { class: 'term-tasks', hidden: true }),
      log: h('div', { class: 'term-log', role: 'log', 'aria-live': 'polite' }),
      error: h('p', { class: 'bad' }),
      stop: h('button', { type: 'button', class: 'btn danger', hidden: true, onClick: () => api.stop(data.run.id).catch((error) => fail(formatError(error))) }, icon('stop'), t('stop')),
      send: null,
      input: null,
    };
    element.replaceChildren(
      h('div', { class: 'drawer-head' },
        h('div', {}, parts.title, parts.state),
        h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close'))),
      parts.tasks,
      parts.log,
      h('div', { class: 'term-input' }, inputArea(agentNow()), parts.error));
    shown = '';
    draw();
  }

  function show(id) {
    openId = id;
    clearTimeout(timer);
    data = { version: '', lines: [], tasks: [], run: null };
    element.hidden = false;
    scrim.hidden = false;
    build();
    parts.input?.focus();
    poll();
  }

  scrim.addEventListener('click', close);

  return {
    open: show,
    close,
    isOpen: () => openId !== null,
    update(next) {
      agents = next;
      if (openId) draw();
    },
    // A language change rebuilds the frame and keeps what was being typed.
    render() {
      if (!openId) return;
      const typed = parts.input?.value ?? '';
      build();
      if (parts.input) parts.input.value = typed;
    },
  };
}
