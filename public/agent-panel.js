// Side panel with everything known about one agent, including the model setting.
import { h, icon } from './dom.js';
import { t, elapsed, compactNumber, shortModel, absoluteTime } from './i18n.js';
import { describe } from './setup-editor.js';

const MODELS = ['inherit', 'opus', 'sonnet', 'haiku', 'fable'];

const section = (title, ...content) => h('section', { class: 'panel-section' }, h('h3', {}, title), ...content);

/** Name, how many times it was used and what it does. */
const described = (items, about) => (items.length
  ? h('ul', { class: 'described' }, items.map((item) => h('li', {},
    h('strong', {}, item.name, item.count ? h('b', {}, `×${item.count}`) : null),
    h('small', {}, about(item.name) || t('noDescription')))))
  : h('p', { class: 'muted' }, t('none')));

export function createAgentPanel({ element, scrim, saveModel, loadCatalog, editSetup, openTerminal, showTerminal }) {
  let openId = null;
  let agents = [];
  let signature = '';
  let catalog = { tools: [], skills: [] };

  function close() {
    openId = null;
    element.hidden = true;
    scrim.hidden = true;
  }

  function modelSettings(agent) {
    const { definition } = agent;
    if (!definition) return section(t('settings'), h('p', { class: 'muted' }, t('noDefinition')));
    const options = MODELS.includes(definition.model) ? MODELS : [definition.model, ...MODELS];
    const select = h('select', { id: 'agent-model' }, options.map((model) => h('option', { value: model }, model)));
    select.value = definition.model;
    return section(t('settings'),
      h('div', { class: 'model-row' },
        h('label', { for: 'agent-model' }, t('model')),
        select,
        h('button', { type: 'button', class: 'btn primary', onClick: () => saveModel(definition.name, select.value) }, t('save'))),
      h('p', { class: 'muted' }, t('modelNote')));
  }

  const aboutTool = (name) => describe(catalog.tools.find((item) => item.name === name || item.name === `mcp__${name}`));
  const aboutSkill = (name) => catalog.skills.find((item) => item.name === name || item.name.endsWith(`:${name}`))?.about ?? '';

  function setup(agent) {
    const { definition } = agent;
    if (!definition) return section(t('canUse'), h('p', { class: 'muted' }, t('mainSessionSetup')));
    return section(t('canUse'),
      h('p', {}, `${t('tools')}: ${definition.tools.length ? definition.tools.join(', ') : t('allTools')}`),
      h('p', {}, `Skills: ${definition.skills?.length ? definition.skills.join(', ') : t('noneFixed')}`),
      h('button', { type: 'button', class: 'btn', onClick: () => editSetup(definition.name, agent.cwd) }, icon('edit'), t('changeSetup')),
      h('p', { class: 'muted' }, t('modelNote')));
  }

  function terminal(agent) {
    if (agent.id.startsWith('r:')) return null;
    const resumable = agent.kind === 'session' && agent.provider === 'claude';
    return section(t('terminal'),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn primary', onClick: () => { close(); showTerminal(agent.id); } }, t('agentTerminal')),
        h('button', { type: 'button', class: 'btn', onClick: () => openTerminal(agent.id, resumable) }, t(resumable ? 'continueInTerminal' : 'openTerminal'))),
      h('p', { class: 'muted' }, t(resumable ? 'continueNote' : 'terminalNote')));
  }

  function render(agent) {
    element.replaceChildren(
      h('div', { class: 'drawer-head' },
        h('h2', { id: 'agent-title' }, agent.title || agent.type),
        h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close'))),
      h('div', { class: 'drawer-body' },
        section(t('task'), h('p', {}, agent.task || t('none'))),
        h('dl', { class: 'facts' },
          h('dt', {}, t('agentType')), h('dd', {}, agent.type),
          h('dt', {}, t('model')), h('dd', {}, [shortModel(agent.model), agent.effort].filter(Boolean).join(' · ')),
          h('dt', {}, t('doingNow')), h('dd', {}, [t(`a_${agent.activity}`), agent.target].filter(Boolean).join(' · ')),
          h('dt', {}, t('duration')), h('dd', {}, agent.startedAt ? elapsed(agent.startedAt, agent.lastAt) : '—'),
          h('dt', {}, t('tokens')), h('dd', {}, `${compactNumber(agent.tokens.input)} ${t('tokensIn')} · ${compactNumber(agent.tokens.output)} ${t('tokensOutShort')}`)),
        terminal(agent),
        modelSettings(agent),
        setup(agent),
        section(t('usedTools'), described(agent.tools, aboutTool)),
        section(t('usedSkills'), described(agent.skills, aboutSkill)),
        section(t('integrations'), described(agent.mcps, aboutTool)),
        section(t('lastActions'), h('ol', { class: 'timeline-list' }, agent.history.map((entry) => h('li', {},
          h('time', {}, absoluteTime(entry.at)),
          h('b', {}, entry.name || t(`a_${entry.kind}`)),
          h('span', { title: entry.target }, entry.target)))))),
    );
  }

  function refresh(force = false) {
    if (!openId) return;
    const agent = agents.find((item) => item.id === openId);
    if (!agent) return close();
    // Do not rebuild while the person is choosing a model.
    if (!force && element.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') return undefined;
    const next = JSON.stringify([agent, t('task'), catalog.skills.length]);
    if (!force && next === signature) return undefined;
    signature = next;
    const scroll = element.querySelector('.drawer-body')?.scrollTop ?? 0;
    render(agent);
    element.querySelector('.drawer-body').scrollTop = scroll;
    return undefined;
  }

  scrim.addEventListener('click', close);

  return {
    open(id) {
      openId = id;
      element.hidden = false;
      scrim.hidden = false;
      refresh(true);
      loadCatalog(agents.find((item) => item.id === id)?.cwd ?? '').then((found) => {
        catalog = found;
        refresh(true);
      }).catch(() => {});
    },
    update(next, options = {}) {
      agents = next;
      refresh(options.force);
    },
    close,
    isOpen: () => openId !== null,
  };
}
