// The team tab: team cards, chief/member management, editing side panel, undo, and "Chat with team".
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t } from './i18n.js';

const TEAM_BUDGET_USD = 5;
const flatten = (nodes) => nodes.flatMap((node) => [node, ...flatten(node.reports)]);
const count = (nodes) => flatten(nodes).length;
const teamName = (team) => (team.id ? team.label : t('teamLoose'));

export function createTeamView({ root, api, panel, confirm, toast, onError, onChatWithTeam, onEditLook }) {
  let teams = null;
  let canUndo = false;
  let isDemo = false;
  let folders = [];
  let failure = null;
  /** Which teams the person opened or closed; teams with a chief start open. */
  const open = new Map();

  function applySnapshot(data) {
    teams = data.teams ?? [];
    canUndo = Boolean(data.canUndo);
    isDemo = Boolean(data.demo);
    folders = Array.isArray(data.folders) ? data.folders : [];
    failure = null;
  }

  async function change(action) {
    applySnapshot(await action());
    render();
    return true;
  }

  /** The list is only built when a select is used: with many agents, building them all is slow. */
  function fill(select, node) {
    if (select.dataset.full) return;
    select.dataset.full = 'yes';
    const below = new Set(flatten([node]).map((item) => item.name));
    select.replaceChildren(
      h('option', { value: '' }, t('teamNoBoss')),
      ...teams.map((team) => h('optgroup', { label: teamName(team) },
        flatten(team.roots).filter((item) => !below.has(item.name))
          .map((item) => h('option', { value: item.name }, item.name)))),
    );
    select.value = node.boss;
  }

  async function changeBoss(name, boss) {
    try {
      applySnapshot(await api.setBoss(name, boss));
    } catch (error) {
      onError(error);
    }
    render();
  }

  async function changeChief(teamId, chief) {
    if (!chief) return;
    try {
      applySnapshot(await api.setChief(teamId, chief));
      toast(t('teamSaved'));
    } catch (error) {
      onError(error);
    }
    render();
  }

  async function openEditMember(name) {
    try {
      const { member } = await api.getMember(name);
      panel.openEdit(member);
    } catch (error) {
      onError(error);
    }
  }

  async function removeTeam(team) {
    const total = count(team.roots);
    if (!(await confirm(t('teamConfirmRemoveTeam', { name: teamName(team), n: total })))) return;
    try {
      await change(() => api.removeTeam(team.id));
      toast(t('teamRemoved'));
    } catch (error) {
      onError(error);
    }
  }

  async function undoLast() {
    try {
      await change(() => api.undo());
      toast(t('teamUndone'));
    } catch (error) {
      onError(error);
    }
  }

  function card(node) {
    const select = h('select', {
      class: 'team-boss', 'aria-label': `${t('teamReportsTo')}: ${node.name}`,
      onPointerdown: (event) => fill(event.currentTarget, node),
      onFocus: (event) => fill(event.currentTarget, node),
      onChange: (event) => changeBoss(node.name, event.target.value),
    }, h('option', { value: node.boss }, node.boss || t('teamNoBoss')));

    return h('li', {},
      h('div', { class: `team-agent ${node.reports.length ? 'lead' : ''}` },
        h('div', { class: 'team-who' },
          h('strong', {}, node.name),
          h('span', { class: 'team-model' }, node.model),
          node.readOnly ? h('span', { class: 'team-badge readonly' }, t('teamPluginBadge')) : null,
          node.reports.length ? h('span', { class: 'team-count' }, t('teamUnder', { n: count(node.reports) })) : null,
          h('p', { title: node.description }, node.description)),
        h('div', { class: 'team-choice' },
          h('span', { class: 'muted' }, t('teamReportsTo')),
          select,
          node.custom ? h('button', { type: 'button', class: 'btn ghost sm', onClick: () => changeBoss(node.name, null) }, t('teamReset')) : null,
          h('button', { type: 'button', class: 'btn ghost sm', onClick: () => onEditLook(node.name) }, t('lookButton')),
          h('button', {
            type: 'button',
            class: 'btn ghost sm',
            title: t('edit'),
            onClick: () => openEditMember(node.name),
          }, icon('edit'), t('edit')))),
      node.reports.length ? h('ul', {}, node.reports.map(card)) : null);
  }

  function stopToggle(fn) {
    return (event) => {
      event.preventDefault();
      event.stopPropagation();
      fn(event);
    };
  }

  function section(team) {
    const shown = open.get(team.id) ?? team.hasChief;
    const flat = flatten(team.roots);
    const runnable = Boolean(team.id && team.chief && flat.length >= 2);
    const hasReadOnly = flat.some((item) => item.readOnly);

    const chiefSelect = team.id && flat.length >= 2
      ? h('select', {
          class: 'team-chief-select',
          'aria-label': `${t('teamChangeChief')}: ${teamName(team)}`,
          title: t('teamChangeChief'),
          onClick: (event) => event.stopPropagation(),
          onChange: (event) => {
            event.stopPropagation();
            changeChief(team.id, event.target.value);
          },
        },
        !team.chief ? h('option', { value: '' }, t('teamNoChief')) : null,
        flat.map((item) => h('option', { value: item.name }, `${t('teamChangeChief')}: ${item.name}`)))
      : null;
    if (chiefSelect) chiefSelect.value = team.chief || '';

    return h('details', {
      class: 'card team', open: shown,
      onToggle: (event) => {
        const next = event.currentTarget.open;
        if (next === (open.get(team.id) ?? team.hasChief)) return;
        open.set(team.id, next);
        render();
      },
    },
    h('summary', { class: 'card-head team-card-head' },
      h('div', { class: 'team-head-info' },
        h('h2', {}, teamName(team)),
        h('span', { class: 'muted' }, [t('teamSize', { n: flat.length }), team.id && !team.chief ? t('teamNoChief') : ''].filter(Boolean).join(' · '))),
      team.id ? h('div', { class: 'team-head-actions' },
        h('button', {
          type: 'button',
          class: 'btn primary sm',
          disabled: !runnable,
          title: runnable ? t('teamChatWith') : t('err_team_no_chief'),
          onClick: stopToggle(() => onChatWithTeam(team.id)),
        }, icon('send'), t('teamChatWith')),
        chiefSelect,
        h('button', {
          type: 'button',
          class: 'btn sm',
          onClick: stopToggle(() => panel.openAdd(team.id, folders)),
        }, icon('plus'), t('teamAddMember')),
        h('button', {
          type: 'button',
          class: 'btn ghost sm danger-text',
          disabled: hasReadOnly,
          title: hasReadOnly ? t('teamPluginNote') : t('teamRemoveTeam'),
          onClick: stopToggle(() => removeTeam(team)),
        }, icon('trash'), t('teamRemoveTeam'))) : null),
    // A closed team builds nothing.
    shown ? h('ul', { class: 'team-tree' }, team.roots.map(card)) : null);
  }

  function renderTopBar() {
    return h('div', { class: 'team-bar' },
      h('div', { class: 'team-bar-text' },
        h('p', { class: 'muted team-hint' }, t('teamHint')),
        h('p', { class: 'team-quota-note' }, t('teamQuotaNote', { budget: TEAM_BUDGET_USD })),
        isDemo ? h('p', { class: 'muted team-demo-note' }, t('teamDemoNote')) : null),
      h('div', { class: 'team-bar-actions' },
        canUndo ? h('button', { type: 'button', class: 'btn ghost', onClick: undoLast }, t('teamUndo')) : null,
        h('button', { type: 'button', class: 'btn', onClick: () => panel.openAdd('', folders) }, icon('plus'), t('teamAddMember')),
        h('button', { type: 'button', class: 'btn primary', onClick: () => panel.openCreateTeam(folders) }, icon('plus'), t('teamNew'))));
  }

  function render() {
    if (failure) return root.replaceChildren(h('p', { class: 'banner', role: 'alert' }, t('teamError', { error: formatError(failure) })));
    if (!teams) return root.replaceChildren(h('p', { class: 'empty' }, t('loading')));
    const ordered = [...teams].sort((a, b) => Number(Boolean(b.chief)) - Number(Boolean(a.chief)));
    return root.replaceChildren(
      renderTopBar(),
      ...(ordered.length ? ordered.map(section) : [h('p', { class: 'empty' }, t('teamEmpty'))]),
    );
  }

  return {
    render,
    change,
    applySnapshot,
    async load() {
      try {
        applySnapshot(await api.load());
      } catch (error) {
        failure = error;
      }
      render();
    },
  };
}
