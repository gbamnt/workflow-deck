// The side panel of the workflows tab: build or change a workflow (steps, agents, who feeds whom,
// schedules) and read what each step of a run answered.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t, absoluteTime, elapsed } from './i18n.js';
import { pipeline } from './flows.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const KINDS = ['daily', 'weekly', 'once', 'interval'];
const TOOLS = ['Read', 'Grep', 'Glob'];
const MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
const MAX_STEPS = 12;
const MAX_SCHEDULES = 4;

const pad = (n) => String(n).padStart(2, '0');
const dateString = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const blankStep = (flow) => {
  const next = Math.max(0, ...flow.steps.map((step) => Number(step.id.slice(1)))) + 1;
  // Most workflows are chains, so a new step receives the one before it unless told otherwise.
  const previous = flow.steps.at(-1);
  return { id: `s${next}`, label: '', agent: 'assistant', prompt: '', after: previous ? [previous.id] : [], tools: [...TOOLS], skills: [], provider: 'claude', model: '' };
};

const blankFlow = (folder = '') => ({ id: null, name: '', folder, enabled: true, triggers: [], steps: [] });

export function createFlowPanel({ element, scrim, api, onError, chooseSkills, chooseFolder }) {
  let mode = null;
  let draft = blankFlow();
  let options = { folders: [], agents: [] };
  let detail = null;
  let detailKey = '';
  let error = null;

  function close() {
    mode = null;
    element.hidden = true;
    scrim.hidden = true;
  }

  function show() {
    element.hidden = false;
    scrim.hidden = false;
  }

  const head = (title, subtitle = '') => h('div', { class: 'drawer-head' },
    h('div', {}, h('h2', { id: 'flow-title' }, title), subtitle ? h('small', { class: 'muted' }, subtitle) : null),
    h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close')));

  /* ---------- editor ---------- */

  async function loadOptions() {
    try {
      options = await api.options(draft.folder);
      // Only the lists change in place: redrawing the form would take the focus from whatever is being typed.
      // The engine and model lists depend on the options too, so the form is redrawn unless a field is being typed in.
      const typing = element.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
      if (mode === 'edit') (typing ? refreshLists : renderEditor)();
    } catch (failure) {
      onError(failure);
    }
  }

  const agentOptions = (step) => {
    const names = options.agents.map((agent) => agent.name);
    const list = names.includes(step.agent) ? names : [step.agent, ...names];
    return list.map((name) => h('option', { value: name, title: options.agents.find((agent) => agent.name === name)?.description ?? '' }, name));
  };

  function agentSelect(step) {
    const select = h('select', { 'aria-label': t('flowAgent'), dataset: { step: step.id }, onChange: (event) => { step.agent = event.target.value; } }, agentOptions(step));
    select.value = step.agent;
    return select;
  }

  function refreshLists() {
    for (const select of element.querySelectorAll('select[data-step]')) {
      const step = draft.steps.find((item) => item.id === select.dataset.step);
      if (!step) continue;
      select.replaceChildren(...agentOptions(step));
      select.value = step.agent;
    }
    element.querySelector('#flow-folders')?.replaceChildren(...options.folders.map((path) => h('option', { value: path })));
  }

  function stepCard(step, index) {
    const earlier = draft.steps.slice(0, index);
    const feeds = earlier.length
      ? h('div', { class: 'feeds' }, earlier.map((from, position) => h('button', {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(step.after.includes(from.id)),
        title: from.label || from.agent,
        onClick: () => {
          step.after = step.after.includes(from.id) ? step.after.filter((id) => id !== from.id) : [...step.after, from.id];
          renderEditor();
        },
      }, `${position + 1} · ${from.label || from.agent}`)))
      : h('p', { class: 'muted' }, t('flowFirstStep'));
    const tools = h('div', { class: 'run-tools' }, TOOLS.map((name) => h('label', {}, h('input', {
      type: 'checkbox',
      checked: step.tools.includes(name),
      onChange: (event) => { step.tools = TOOLS.filter((tool) => (tool === name ? event.target.checked : step.tools.includes(tool))); },
    }), t(`tool_${name}`))));
    const providers = options.providers?.length ? options.providers : [{ id: 'claude', label: 'Claude', available: true, models: MODELS }];
    const chosen = providers.find((item) => item.id === (step.provider || 'claude'));
    const provider = h('select', {
      'aria-label': t('provider'),
      onChange: (event) => { step.provider = event.target.value; step.model = ''; renderEditor(); },
    }, providers.map((item) => h('option', { value: item.id, disabled: !item.available && item.id !== step.provider }, item.label)));
    provider.value = step.provider || 'claude';
    const modelNames = chosen?.id === 'claude' || !chosen ? MODELS : chosen.models;
    const model = h('select', { 'aria-label': t('model'), onChange: (event) => { step.model = event.target.value; } },
      h('option', { value: '' }, t('agentDefault')), modelNames.map((name) => h('option', { value: name }, name)));
    model.value = step.model;
    const prompt = h('textarea', {
      rows: '4', placeholder: t('flowInstructionHint'), 'aria-label': t('flowInstruction'),
      onInput: (event) => { step.prompt = event.target.value; },
    });
    prompt.value = step.prompt;

    return h('section', { class: 'step-card' },
      h('header', {},
        h('b', {}, String(index + 1)),
        h('input', { value: step.label, placeholder: t('flowStepName'), 'aria-label': t('flowStepName'), maxlength: '60', onInput: (event) => { step.label = event.target.value; } }),
        h('button', {
          type: 'button', class: 'btn ghost square', title: t('flowRemoveStep'), 'aria-label': t('flowRemoveStep'), disabled: draft.steps.length === 1,
          onClick: () => {
            draft.steps = draft.steps.filter((item) => item !== step).map((item) => ({ ...item, after: item.after.filter((id) => id !== step.id) }));
            renderEditor();
          },
        }, icon('trash'))),
      h('div', { class: 'run-pair' },
        h('div', {}, h('label', {}, t('flowAgent')), agentSelect(step)),
        h('div', {}, h('label', {}, t('provider')), provider)),
      h('div', {}, h('label', {}, t('model')), model),
      h('label', {}, t('flowInstruction')),
      prompt,
      h('label', {}, t('flowReceivesFrom')),
      feeds,
      h('div', { class: 'step-extra' },
        tools,
        h('button', {
          type: 'button', class: 'btn',
          onClick: () => chooseSkills(draft.folder, step.skills, (chosen) => { step.skills = chosen; renderEditor(); }),
        }, step.skills.length ? `Skills: ${step.skills.join(', ')}` : t('chooseSkills'))));
  }

  function scheduleRow(spec) {
    const days = new Set(spec.daysOfWeek ?? ['Mon']);
    const kind = h('select', {
      'aria-label': t('kind'),
      onChange: (event) => { spec.kind = event.target.value; renderEditor(); },
    }, KINDS.map((name) => h('option', { value: name }, t(name))));
    kind.value = spec.kind;
    const time = h('input', { type: 'time', value: spec.time, required: true, 'aria-label': t('time'), onInput: (event) => { spec.time = event.target.value; } });
    const extra = {
      daily: () => h('label', { class: 'inline' }, t('everyDays'), h('input', {
        type: 'number', min: 1, max: 365, value: spec.daysInterval ?? 1, onInput: (event) => { spec.daysInterval = Number(event.target.value); },
      })),
      weekly: () => h('div', { class: 'weekdays' }, DAYS.map((day) => h('button', {
        type: 'button', class: 'day', 'aria-pressed': String(days.has(day)),
        onClick: (event) => {
          if (days.has(day)) days.delete(day); else days.add(day);
          spec.daysOfWeek = DAYS.filter((name) => days.has(name));
          event.currentTarget.setAttribute('aria-pressed', String(days.has(day)));
        },
      }, t(day)))),
      once: () => h('input', { type: 'date', value: spec.date ?? dateString(1), 'aria-label': t('date'), onInput: (event) => { spec.date = event.target.value; } }),
      interval: () => h('label', { class: 'inline' }, t('everyMinutes'), h('input', {
        type: 'number', min: 1, max: 1440, value: spec.everyMinutes ?? 60, onInput: (event) => { spec.everyMinutes = Number(event.target.value); },
      })),
    }[spec.kind]();
    if (spec.kind === 'weekly') spec.daysOfWeek = DAYS.filter((name) => days.has(name));
    if (spec.kind === 'once') spec.date ??= dateString(1);
    return h('div', { class: 'schedule-row' }, kind, time, extra,
      h('button', {
        type: 'button', class: 'btn ghost square', title: t('remove'), 'aria-label': t('remove'),
        onClick: () => { draft.triggers = draft.triggers.filter((item) => item !== spec); renderEditor(); },
      }, icon('trash')));
  }

  async function submit(event) {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    try {
      await api.save(draft.id, draft);
      close();
    } catch (failure) {
      error = failure;
      renderEditor();
    } finally {
      button.disabled = false;
    }
  }

  function renderEditor() {
    const scroll = element.querySelector('.drawer-body')?.scrollTop ?? 0;
    const name = h('input', { value: draft.name, maxlength: '80', placeholder: t('flowNamePlaceholder'), 'aria-label': t('flowName'), required: true, onInput: (event) => { draft.name = event.target.value; } });
    const folder = h('input', {
      list: 'flow-folders', value: draft.folder, autocomplete: 'off', placeholder: 'E:\\projects\\my-app', 'aria-label': t('folderLabel'), required: true,
      onInput: (event) => { draft.folder = event.target.value; },
      onChange: loadOptions,
    });
    const folderRow = h('div', { class: 'folder-field-row' },
      folder,
      chooseFolder ? h('button', {
        type: 'button',
        class: 'btn sm',
        onClick: () => chooseFolder(draft.folder, options.folders, (picked) => {
          draft.folder = picked;
          renderEditor();
          loadOptions();
        }),
      }, icon('folder'), t('folderChoose')) : null);
    element.replaceChildren(
      head(draft.id ? t('flowEditTitle') : t('flowNewTitle')),
      h('form', { class: 'drawer-body flow-form', onSubmit: submit },
        h('label', {}, t('flowName')), name,
        h('label', {}, t('folderLabel')), folderRow,
        h('datalist', { id: 'flow-folders' }, options.folders.map((path) => h('option', { value: path }))),
        h('h3', {}, t('flowSteps')),
        h('p', { class: 'muted' }, t('flowStepsNote')),
        ...draft.steps.map(stepCard),
        h('button', { type: 'button', class: 'btn', disabled: draft.steps.length >= MAX_STEPS, onClick: () => { draft.steps.push(blankStep(draft)); renderEditor(); } }, icon('plus'), t('flowAddStep')),
        h('h3', {}, t('flowSchedules')),
        h('p', { class: 'muted' }, t('flowSchedulesNote')),
        ...draft.triggers.map(scheduleRow),
        h('button', {
          type: 'button', class: 'btn', disabled: draft.triggers.length >= MAX_SCHEDULES,
          onClick: () => { draft.triggers.push({ kind: 'daily', time: '09:00', daysInterval: 1 }); renderEditor(); },
        }, icon('plus'), t('addSchedule')),
        h('p', { class: 'note' }, t('flowReadOnlyNote')),
        error ? h('p', { class: 'form-error', role: 'alert' }, formatError(error)) : null,
        h('div', { class: 'editor-actions' },
          h('button', { type: 'button', class: 'btn ghost', onClick: close }, t('cancel')),
          h('button', { type: 'submit', class: 'btn primary' }, t('save')))));
    element.querySelector('.drawer-body').scrollTop = scroll;
  }

  /* ---------- run details ---------- */

  function stepResult(step) {
    const copy = h('button', {
      type: 'button',
      class: 'btn ghost',
      async onClick(event) {
        try {
          await navigator.clipboard.writeText(step.result);
          event.currentTarget.textContent = t('flowCopied');
        } catch (failure) {
          onError(failure);
        }
      },
    }, t('flowCopy'));
    return h('section', { class: 'result-card', id: `result-${step.id}`, dataset: { status: step.status } },
      h('header', {},
        h('strong', {}, step.label || step.agent),
        h('small', { class: 'muted' }, step.label ? step.agent : ''),
        h('span', { class: 'run-status' }, t(`stepState_${step.status}`)),
        step.startedAt ? h('small', {}, elapsed(step.startedAt, step.endedAt ?? undefined)) : null,
        step.costUsd ? h('small', { class: 'muted' }, `US$ ${step.costUsd.toFixed(3)}`) : null),
      step.error ? h('p', { class: 'bad' }, formatError(step)) : null,
      step.result ? [h('pre', {}, step.result), copy] : (step.status === 'done' ? h('p', { class: 'muted' }, t('flowNoAnswer')) : null));
  }

  function renderDetail() {
    const run = detail;
    element.replaceChildren(
      head(run.name, `${t(`run_${run.status}`)} · ${absoluteTime(run.startedAt)}`),
      h('div', { class: 'drawer-body' },
        pipeline({ steps: run.steps }, run, (step) => element.querySelector(`#result-${step.id}`)?.scrollIntoView({ block: 'nearest' })),
        h('dl', { class: 'flow-facts' },
          h('dt', {}, t('flowStarted')), h('dd', {}, `${absoluteTime(run.startedAt)} · ${t(run.trigger === 'schedule' ? 'flowBySchedule' : 'flowByHand')}`),
          h('dt', {}, t('duration')), h('dd', {}, elapsed(run.startedAt, run.endedAt ?? undefined)),
          h('dt', {}, t('flowCost')), h('dd', {}, run.costUsd ? `US$ ${run.costUsd.toFixed(3)}` : '—'),
          run.reportFile ? [h('dt', {}, t('flowReport')), h('dd', { class: 'path' }, run.reportFile)] : null),
        ...run.steps.map(stepResult)));
  }

  async function loadDetail(id) {
    try {
      const { run } = await api.getRun(id);
      detail = run;
      detailKey = JSON.stringify(run.steps.map((step) => [step.status, step.endedAt]));
      if (mode === 'detail') renderDetail();
    } catch (failure) {
      onError(failure);
    }
  }

  scrim.addEventListener('click', close);

  return {
    /** A new workflow starts with one empty step, so the first thing to do is write it. */
    openEditor(flow, folder) {
      mode = 'edit';
      error = null;
      draft = flow ? structuredClone({ ...flow, nextRun: undefined }) : blankFlow(folder);
      if (!draft.steps.length) draft.steps.push(blankStep(draft));
      show();
      renderEditor();
      loadOptions();
    },
    openDetail(runId) {
      mode = 'detail';
      detail = null;
      show();
      element.replaceChildren(head(t('flowRunDetails')), h('div', { class: 'drawer-body' }, h('p', { class: 'muted' }, t('loading'))));
      loadDetail(runId);
    },
    /** Called on every live update: a run being watched is read again when a step changes. */
    update(runs) {
      if (mode !== 'detail' || !detail) return;
      const live = runs.find((run) => run.id === detail.id);
      if (live && JSON.stringify(live.steps.map((step) => [step.status, step.endedAt])) !== detailKey) loadDetail(detail.id);
    },
    render() {
      if (mode === 'edit') renderEditor();
      else if (mode === 'detail' && detail) renderDetail();
    },
    close,
    isOpen: () => mode !== null,
  };
}
