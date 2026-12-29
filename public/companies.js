// "Companies": every project as a company, with its teams and the people (agents) in them.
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

export function createCompaniesView({ root, api, onOpenTeam, onEditAgent, onError }) {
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

  function company({ name, teams }) {
    const people = teams.reduce((sum, team) => sum + team.members.length, 0);
    return h(
      'section', { class: 'card company' },
      h('div', { class: 'card-head' }, h('h2', {}, name || t('companyNone')), h('span', { class: 'muted' }, t('companyCount', { teams: teams.length, people }))),
      teams.length
        ? teams.map((team) => h(
          'div', { class: 'company-team' },
          h('button', { type: 'button', class: 'btn ghost sm', onclick: () => onOpenTeam(team) }, `${team.title || team.folder} →`),
          h('div', { class: 'company-people' }, team.members.map(person)),
        ))
        : h('p', { class: 'muted company-empty' }, t('companyEmpty')),
    );
  }

  function render() {
    const companies = groupByProject(data.projects, data.teams);
    root.replaceChildren(...(companies.length ? companies.map(company) : [h('p', { class: 'empty' }, t('companiesEmpty'))]));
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
