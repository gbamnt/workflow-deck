import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t, absoluteTime, relativeTime, elapsed, describeTrigger } from './i18n.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KINDS = ['daily', 'weekly', 'once', 'interval'];

const pad = (n) => String(n).padStart(2, '0');
const todayString = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function createDrawer({ element, scrim, actions }) {
  let openId = null;
  let workflow = null;
  let editing = null;
  let triggersKey = '';
  let editingCommand = false;
  let commandKey = '';
  let returnFocus = null;

  const title = h('h2', { id: 'drawer-title' });
  const summary = h('div', { class: 'drawer-summary' });
  const triggers = h('div', { class: 'drawer-triggers' });
  const command = h('div', { class: 'drawer-triggers' });
  const closeButton = h('button', { type: 'button', class: 'btn ghost square', onClick: () => close() }, icon('close'));
  element.append(h('header', { class: 'drawer-head' }, title, closeButton), h('div', { class: 'drawer-body' }, summary, triggers, command));

  function lastResult() {
    const last = workflow.lastRun;
    if (!last) return t('never');
    const label = last.ok === true ? t('ok') : last.ok === false ? t('failed') : t('unknownResult');
    const code = last.ok === false ? ` (${t('code', { code: `0x${(last.code >>> 0).toString(16)}` })})` : '';
    return `${label}${code} · ${absoluteTime(last.at)}`;
  }

  function renderSummary() {
    const running = workflow.status === 'running';
    title.textContent = workflow.name;
    closeButton.setAttribute('aria-label', t('close'));
    const locked = workflow.readOnly;

    const details = [
      h('dt', {}, t('colNext')),
      h('dd', {}, workflow.nextRun ? `${absoluteTime(workflow.nextRun)} · ${relativeTime(workflow.nextRun)}` : '—'),
      h('dt', {}, t('colLast')),
      h('dd', { class: workflow.lastRun?.ok === false ? 'bad' : '' }, lastResult()),
    ];
    const origin = h('select', { 'aria-label': t('origin'), onChange: (event) => actions.setOrigin(workflow, event.target.value || null) },
      h('option', { value: '' }, t('originAuto')),
      ['ai', 'script', 'app', 'windows'].map((type) => h('option', { value: type }, t(`origin_${type}`))));
    origin.value = workflow.origin.manual ? workflow.origin.type : '';
    details.push(h('dt', {}, t('origin')), h('dd', {},
      h('div', {}, [t(`origin_${workflow.origin.type}`), workflow.origin.label].filter(Boolean).join(' · ')), origin));
    if (workflow.description) details.push(h('dt', {}, t('description')), h('dd', {}, workflow.description));

    summary.replaceChildren(
      h('div', { class: 'drawer-status' },
        h('span', { class: `pill ${workflow.status}` }, t(`pill_${workflow.status}`)),
        running && workflow.startedAt
          ? h('span', { class: 'muted' }, `${t('runningFor')} `, h('span', { dataset: { elapsed: workflow.startedAt } }, elapsed(workflow.startedAt)))
          : null,
      ),
      locked ? h('p', { class: 'note' }, t('readOnly')) : h('div', { class: 'drawer-actions' },
        running
          ? h('button', { type: 'button', class: 'btn danger', onClick: () => actions.stop(workflow) }, icon('stop'), t('stop'))
          : h('button', { type: 'button', class: 'btn primary', onClick: () => actions.run(workflow) }, icon('play'), t('run')),
        h('button', { type: 'button', class: 'btn', onClick: () => actions.toggle(workflow) }, t(workflow.enabled ? 'disable' : 'enable')),
        h('button', { type: 'button', class: 'btn', onClick: () => actions.terminal(workflow) }, t('openTerminal')),
      ),
      h('dl', {}, details),
    );
  }

  function editorFor(index, trigger) {
    const kind = KINDS.includes(trigger?.kind) ? trigger.kind : 'daily';
    const selectedDays = new Set(trigger?.daysOfWeek ?? ['Mon']);
    const error = h('p', { class: 'form-error', role: 'alert' });

    const kindSelect = h('select', { name: 'kind' }, KINDS.map((k) => h('option', { value: k, selected: k === kind }, t(k))));
    const time = h('input', { type: 'time', name: 'time', required: true, value: trigger?.time ?? '09:00' });
    const date = h('input', { type: 'date', name: 'date', value: trigger?.date ?? todayString() });
    const daysInterval = h('input', { type: 'number', name: 'daysInterval', min: 1, max: 365, value: trigger?.daysInterval ?? 1 });
    const everyMinutes = h('input', { type: 'number', name: 'everyMinutes', min: 1, max: 1440, value: trigger?.everyMinutes ?? 30 });
    const weekdays = h('div', { class: 'weekdays' }, DAYS.map((day) => h('button', {
      type: 'button',
      class: 'day',
      'aria-pressed': String(selectedDays.has(day)),
      onClick: (event) => {
        if (selectedDays.has(day)) selectedDays.delete(day);
        else selectedDays.add(day);
        event.currentTarget.setAttribute('aria-pressed', String(selectedDays.has(day)));
      },
    }, t(day))));

    const field = (label, control, only) => h('label', { class: 'field', dataset: only ? { only } : {} }, h('span', {}, label), control);
    const weekdayField = h('div', { class: 'field', dataset: { only: 'weekly' } }, h('span', {}, t('weekdays')), weekdays);
    const fields = [
      field(t('kind'), kindSelect),
      field(t('date'), date, 'once'),
      field(t('time'), time),
      weekdayField,
      field(t('everyDays'), daysInterval, 'daily'),
      field(t('everyMinutes'), everyMinutes, 'interval'),
    ];
    const sync = () => {
      for (const node of fields) if (node.dataset.only) node.hidden = node.dataset.only !== kindSelect.value;
    };
    kindSelect.addEventListener('change', sync);
    sync();

    return h('form', {
      class: 'editor',
      onSubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        const spec = { kind: kindSelect.value, time: time.value };
        if (spec.kind === 'once') spec.date = date.value;
        if (spec.kind === 'daily') spec.daysInterval = Number(daysInterval.value);
        if (spec.kind === 'weekly') spec.daysOfWeek = [...selectedDays];
        if (spec.kind === 'interval') spec.everyMinutes = Number(everyMinutes.value);
        try {
          await actions.saveTrigger(workflow, index, spec);
          editing = null;
          renderTriggers();
        } catch (failure) {
          error.textContent = formatError(failure);
        }
      },
    },
    fields,
    error,
    h('div', { class: 'editor-actions' },
      h('button', { type: 'button', class: 'btn ghost', onClick: () => { editing = null; renderTriggers(); } }, t('cancel')),
      h('button', { type: 'submit', class: 'btn primary' }, t('save')),
    ));
  }

  function renderTriggers() {
    triggersKey = JSON.stringify(workflow.triggers) + workflow.readOnly;
    const cards = workflow.triggers.map((trigger, index) => {
      if (editing === index) return editorFor(index, trigger);
      return h('div', { class: 'trigger' },
        h('span', {}, describeTrigger(trigger), trigger.enabled ? null : h('em', { class: 'muted' }, ` (${t('paused')})`)),
        workflow.readOnly ? null : h('span', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn ghost square', title: t('edit'), 'aria-label': t('edit'), onClick: () => { editing = index; renderTriggers(); } }, icon('edit')),
          h('button', {
            type: 'button', class: 'btn ghost square', title: t('remove'), 'aria-label': t('remove'),
            onClick: () => actions.removeTrigger(workflow, index),
          }, icon('trash')),
        ),
      );
    });
    const next = workflow.triggers.length;
    const parts = [h('h3', {}, t('schedules'))];
    parts.push(...(cards.length ? cards : [h('p', { class: 'muted' }, t('noSchedules'))]));
    if (editing === next) parts.push(editorFor(next, null));
    if (!workflow.readOnly && editing === null) {
      parts.push(h('button', { type: 'button', class: 'btn', onClick: () => { editing = next; renderTriggers(); } }, icon('plus'), t('addSchedule')));
    }
    triggers.replaceChildren(...parts);
  }

  function commandEditor(action) {
    const error = h('p', { class: 'form-error', role: 'alert' });
    const input = (name, value) => h('input', { name, value, autocomplete: 'off', spellcheck: 'false' });
    const fields = {
      command: input('command', action.command),
      args: h('textarea', { name: 'args', rows: '4', spellcheck: 'false' }),
      workdir: input('workdir', action.workdir ?? ''),
    };
    fields.args.value = action.args;
    return h('form', {
      class: 'editor command-editor',
      onSubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        try {
          const saved = await actions.saveCommand(workflow, {
            command: fields.command.value, args: fields.args.value.replace(/\s*\n\s*/g, ' '), workdir: fields.workdir.value,
          });
          if (!saved) return;
          editingCommand = false;
          renderCommand();
        } catch (failure) {
          error.textContent = formatError(failure);
        }
      },
    },
    h('label', {}, t('program'), fields.command),
    h('label', {}, t('arguments'), fields.args),
    h('label', {}, t('startIn'), fields.workdir),
    error,
    h('div', { class: 'editor-actions' },
      h('button', { type: 'button', class: 'btn ghost', onClick: () => { editingCommand = false; renderCommand(); } }, t('cancel')),
      h('button', { type: 'submit', class: 'btn primary' }, t('save'))));
  }

  function renderCommand() {
    commandKey = JSON.stringify(workflow.actions) + workflow.readOnly;
    const [first, ...others] = workflow.actions;
    if (!first) {
      command.replaceChildren();
      return;
    }
    command.replaceChildren(
      h('h3', {}, t('whatRuns')),
      editingCommand ? commandEditor(first) : h('div', { class: 'trigger' },
        h('code', {}, `${first.command} ${first.args}`.trim()),
        workflow.readOnly ? null : h('button', {
          type: 'button', class: 'btn ghost square', title: t('edit'), 'aria-label': `${t('edit')}: ${t('whatRuns')}`,
          onClick: () => { editingCommand = true; renderCommand(); },
        }, icon('edit'))),
      ...others.map((action) => h('code', {}, `${action.command} ${action.args}`.trim())));
  }

  function open(next) {
    returnFocus = document.activeElement;
    openId = next.id;
    workflow = next;
    editing = null;
    editingCommand = false;
    element.hidden = false;
    scrim.hidden = false;
    renderSummary();
    renderTriggers();
    renderCommand();
    closeButton.focus();
  }

  function close() {
    openId = null;
    editing = null;
    element.hidden = true;
    scrim.hidden = true;
    returnFocus?.focus?.();
  }

  // Live updates refresh the summary, but never overwrite a form the user is typing in.
  function update(workflows, { force = false } = {}) {
    if (!openId) return;
    const next = workflows.find((w) => w.id === openId);
    if (!next) {
      close();
      return;
    }
    workflow = next;
    renderSummary();
    const changed = JSON.stringify(next.triggers) + next.readOnly !== triggersKey;
    if (force) editing = null;
    if (force || (changed && editing === null)) renderTriggers();
    if (force) editingCommand = false;
    if (force || (!editingCommand && JSON.stringify(next.actions) + next.readOnly !== commandKey)) renderCommand();
  }

  scrim.addEventListener('click', close);

  return { open, close, update, isOpen: () => openId !== null };
}
