// The start page: every project with its teams and the agents in them, and what to do next.
import { character } from './character.js';
import { h } from './dom.js';
import { t } from './i18n.js';
import { lookOf } from './looks.js';

const ENGINE_NAMES = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', open: 'Open source' };

/** One company per project, plus one for the teams that belong to none. */
export function groupByProject(projects, teams) {
  const known = new Set(projects.map((project) => project.id));
  const companies = projects.map((project) => ({ id: project.id, name: project.name, teams: teams.filter((team) => team.projectId === project.id) }));
  const loose = teams.filter((team) => !known.has(team.projectId));
  return loose.length ? [...companies, { id: '', name: '', teams: loose }] : companies;
}

export function createCompaniesView({ root, api, selected = () => '', onOpenTeam, onNewProject, onNewTeam, onChat, onEditAgent, onError }) {
  let data = { projects: [], teams: [] };

  function person(member) {
    const figure = character(member.status === 'working' ? 'writing' : 'waiting', {
      id: member.name, type: member.name, look: lookOf(member.name) ?? lookOf(member.agent),
    });
    return h(
      'button', { type: 'button', class: `company-person ${member.status}`, onclick: () => onEditAgent(member) },
      figure,
      h('strong', {}, member.name),
      h('span', {}, ENGINE_NAMES[member.provider] ?? member.provider),
      h('small', {}, member.role || member.agent),
      h('em', {}, t(`netStatus_${member.status}`)),
    );
  }

  const button = (label, onclick, kind = '') => h('button', { type: 'button', class: `btn sm ${kind}`, onclick }, label);

  function company({ id, name, teams }) {
    const people = teams.reduce((sum, team) => sum + team.members.length, 0);
    return h(
      'section', { class: 'card company' },
      h('div', { class: 'card-head' },
        h('div', { class: 'company-title' }, h('h2', {}, name || t('companyNone')), h('span', { class: 'muted' }, t('companyCount', { teams: teams.length, people }))),
        id ? h('div', { class: 'company-actions' }, button(t('homeChat'), () => onChat(id), 'ghost'), button(t('homeNewTeam'), () => onNewTeam(id))) : null),
      teams.length
        ? teams.map((team) => h(
          'div', { class: 'company-team' },
          h('div', { class: 'company-team-head' }, h('h3', {}, team.title || team.folder), button(`${t('homeOpenTeam')} →`, () => onOpenTeam(team), 'primary')),
          h('div', { class: 'company-people' }, team.members.map(person)),
        ))
        : h('p', { class: 'muted company-empty' }, t('companyEmpty')),
    );
  }

  function render() {
    const chosen = selected();
    const companies = groupByProject(data.projects, data.teams).filter((item) => !chosen || item.id === chosen);
    root.replaceChildren(
      h('div', { class: 'home-bar' }, button(t('homeNewProject'), onNewProject, companies.length ? '' : 'primary')),
      ...(companies.length ? companies.map(company) : [h('p', { class: 'empty' }, t('companiesEmpty'))]),
    );
  }

  async function load() {
    try {
      const [projects, teams] = await Promise.all([api.projects(), api.teams()]);
      data = { projects: projects.projects, teams: teams.networks };
      render();
    } catch (error) {
      onError(error);
    }
  }

  return { load, render, nudge() { if (!root.hidden) load(); } };
}
