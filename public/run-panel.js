// The side panel that starts a read-only agent and shows what came back.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t, elapsed } from './i18n.js';

const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob'];

export function createRunPanel({ element, scrim, api, onError, chooseSkills, chooseFolder, editSetup }) {
  let runs = [];
  let options = { folders: [], agents: [], providers: [] };
  let isOpen = false;
  const draft = { folder: '', agent: 'assistant', provider: 'claude', model: '', prompt: '', tools: [...READ_ONLY_TOOLS], skills: [] };
  const history = h('section', { class: 'run-list' });

  function close() {
    isOpen = false;
    element.hidden = true;
    scrim.hidden = true;
  }

  const providerName = (id) => options.providers?.find((item) => item.id === id)?.label ?? id;

  function runCard(run) {
    const running = run.status === 'running';
    return h('article', { class: `run ${run.status}` },
      h('header', {},
        h('strong', {}, run.agent),
        h('small', { class: 'muted' }, [providerName(run.provider), run.model].filter(Boolean).join(' · ')),
        h('span', { class: 'run-status' }, t(`run_${run.status}`)),
        h('small', {}, running
          ? h('span', { dataset: { elapsed: run.startedAt } }, elapsed(run.startedAt))
          : elapsed(run.startedAt, run.endedAt)),
        running ? h('button', { type: 'button', class: 'btn danger', onClick: () => api.stop(run.id).catch(onError) }, icon('stop'), t('stop')) : null),
      h('p', { class: 'muted' }, run.prompt),
      run.result ? h('pre', {}, run.result) : null,
      run.error ? h('p', { class: 'bad' }, formatError(run)) : null,
      run.costUsd ? h('small', { class: 'muted' }, `${t('estimatedUse')}: US$ ${run.costUsd.toFixed(3)}`) : null);
  }

  const renderHistory = () => history.replaceChildren(
    h('h3', {}, t('runsTitle')),
    ...(runs.length ? runs.map(runCard) : [h('p', { class: 'muted' }, t('none'))]));

  async function loadAgents() {
    try {
      options = await api.options(draft.folder);
      if (!options.agents.some((agent) => agent.name === draft.agent)) draft.agent = 'assistant';
      const usable = options.providers.filter((provider) => provider.available);
      if (!usable.some((provider) => provider.id === draft.provider)) Object.assign(draft, { provider: usable[0]?.id ?? 'claude', model: '' });
      if (isOpen) render();
    } catch (error) {
      onError(error);
    }
  }

  function form() {
    const folder = h('input', {
      id: 'run-folder', list: 'run-folders', value: draft.folder, placeholder: 'E:\\projects\\my-app', autocomplete: 'off',
      onInput: (event) => { draft.folder = event.target.value; },
      onChange: loadAgents,
    });
    const folderRow = h('div', { class: 'folder-field-row' },
      folder,
      chooseFolder ? h('button', {
        type: 'button',
        class: 'btn sm',
        onClick: () => chooseFolder(draft.folder, options.folders, (picked) => {
          draft.folder = picked;
          render();
          loadAgents();
        }),
      }, icon('folder'), t('folderChoose')) : null);
    const agent = h('select', {
      id: 'run-agent',
      onChange: (event) => {
        draft.agent = event.target.value;
        render();
        element.querySelector('#run-agent').focus();
      },
    },
      options.agents.map((item) => h('option', { value: item.name, title: item.description }, item.name)));
    agent.value = draft.agent;
    const current = options.providers?.find((item) => item.id === draft.provider);
    const providerSelect = h('select', {
      id: 'run-provider',
      onChange: (event) => {
        Object.assign(draft, { provider: event.target.value, model: '' });
        render();
        element.querySelector('#run-provider').focus();
      },
    }, (options.providers ?? []).map((item) => h('option', { value: item.id, disabled: !item.available }, item.label)));
    providerSelect.value = draft.provider;
    const model = h('select', { id: 'run-model', onChange: (event) => { draft.model = event.target.value; } },
      h('option', { value: '' }, t('agentDefault')),
      (current?.models ?? []).map((name) => h('option', { value: name }, name)));
    model.value = draft.model;
    const unavailable = (options.providers ?? []).filter((item) => !item.available)
      .map((item) => h('p', { class: 'run-unavailable' }, `${item.label}: ${t(`reason_${item.reason}`)}`));
    const tools = current?.id === 'claude'
      ? h('fieldset', { class: 'run-tools' }, h('legend', {}, t('tools')), READ_ONLY_TOOLS.map((name) => h('label', {}, h('input', {
        type: 'checkbox',
        checked: draft.tools.includes(name),
        onChange: (event) => { draft.tools = READ_ONLY_TOOLS.filter((tool) => (tool === name ? event.target.checked : draft.tools.includes(tool))); },
      }), t(`tool_${name}`))))
      : null;
    const skills = h('div', { class: 'run-skills' },
      h('span', {}, t('skills')),
      draft.skills.length ? h('ul', { class: 'tags' }, draft.skills.map((name) => h('li', {}, name))) : h('span', { class: 'muted' }, t('none')),
      h('button', {
        type: 'button', class: 'btn',
        onClick: () => chooseSkills(draft.folder, draft.skills, (chosen) => { draft.skills = chosen; render(); }),
      }, t('chooseSkills')));
    const edit = draft.agent === 'assistant' ? null
      : h('button', { type: 'button', class: 'btn', onClick: () => editSetup(draft.agent, draft.folder) }, icon('edit'), t('changeSetup'));
    const prompt = h('textarea', { id: 'run-prompt', rows: '5', placeholder: t('promptHint'), onInput: (event) => { draft.prompt = event.target.value; } });
    prompt.value = draft.prompt;

    return h('form', {
      class: 'run-form',
      async onSubmit(event) {
        event.preventDefault();
        const button = event.submitter;
        button.disabled = true;
        try {
          await api.start({ ...draft });
          draft.prompt = '';
          prompt.value = '';
        } catch (error) {
          onError(error);
        } finally {
          button.disabled = false;
        }
      },
    },
    h('label', { for: 'run-folder' }, t('folderLabel')),
    folderRow,
    h('datalist', { id: 'run-folders' }, options.folders.map((path) => h('option', { value: path }))),
    h('label', { for: 'run-agent' }, t('agentType')),
    agent,
    edit,
    h('div', { class: 'run-pair' },
      h('div', {}, h('label', { for: 'run-provider' }, t('providerLabel')), providerSelect),
      h('div', {}, h('label', { for: 'run-model' }, t('model')), model)),
    unavailable,
    tools,
    skills,
    h('label', { for: 'run-prompt' }, t('task')),
    prompt,
    h('p', { class: 'note' }, t('runNote'), ' ', current ? t(current.confined ? 'note_confined' : 'note_open') : ''),
    h('button', { type: 'submit', class: 'btn primary' }, icon('play'), t('run')));
  }

  function render() {
    element.replaceChildren(
      h('div', { class: 'drawer-head' },
        h('h2', { id: 'run-title' }, t('runAgent')),
        h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close'))),
      h('div', { class: 'drawer-body' }, form(), history));
    renderHistory();
  }

  scrim.addEventListener('click', close);

  return {
    async open() {
      isOpen = true;
      element.hidden = false;
      scrim.hidden = false;
      render();
      await loadAgents();
      if (!draft.folder && options.folders.length) {
        draft.folder = options.folders[0];
        await loadAgents();
      }
    },
    close,
    isOpen: () => isOpen,
    // Only the history is redrawn, so typing in the form is never interrupted.
    update(next) {
      runs = next;
      if (isOpen) renderHistory();
    },
    render: () => { if (isOpen) render(); },
  };
}
