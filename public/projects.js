// The project selector in the top bar: it filters chats and teams, and says which folders they may use.
import { h, icon } from './dom.js';
import { t } from './i18n.js';

const KEY = 'wd.project';
const read = () => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const write = (id) => { try { localStorage.setItem(KEY, id); } catch { /* storage may be blocked */ } };

export function createProjects({ select, button, dialog, api, chooseFolder, confirm, onError, onChange }) {
  let projects = [];
  let selected = read();

  const find = (id) => projects.find((project) => project.id === id) ?? null;
  const current = () => find(selected);

  function render() {
    select.replaceChildren(
      h('option', { value: '' }, t('projectAll')),
      ...projects.map((project) => h('option', { value: project.id }, project.name)),
    );
    select.value = current()?.id ?? '';
    select.setAttribute('aria-label', t('projects'));
    button.textContent = t('projects');
  }

  function choose(id) {
    selected = id;
    write(id);
    render();
    onChange();
  }

  async function load() {
    try {
      projects = (await api.list()).projects;
    } catch (error) {
      onError(error);
    }
    render();
  }

  function form(project) {
    let folders = [...(project?.folders ?? [])];
    const name = h('input', { type: 'text', value: project?.name ?? '', maxlength: 60, required: true, 'aria-label': t('projectName'), placeholder: t('projectName') });
    const list = h('ul', { class: 'project-folders' });
    const renderFolders = () => list.replaceChildren(...folders.map((folder) => h('li', {},
      h('span', {}, folder),
      h('button', {
        type: 'button', class: 'btn ghost square', 'aria-label': t('projectRemoveFolder'),
        onclick: () => { folders = folders.filter((item) => item !== folder); renderFolders(); },
      }, icon('trash')))));
    renderFolders();
    const add = h('button', {
      type: 'button', class: 'btn sm',
      onclick: () => chooseFolder(folders.at(-1) ?? '', [], (picked) => { folders = [...new Set([...folders, picked])]; renderFolders(); }),
    }, t('projectAddFolder'));

    const save = async (event) => {
      event.preventDefault();
      try {
        const body = { name: name.value.trim(), folders };
        const result = project ? await api.update(project.id, body) : await api.create(body);
        dialog.close();
        await load();
        choose(result.project.id);
      } catch (error) {
        onError(error);
      }
    };

    dialog.replaceChildren(h('form', { onsubmit: save },
      h('h2', {}, t(project ? 'projectEdit' : 'projectNew')),
      name, list, add,
      h('p', { class: 'muted' }, t('projectNote')),
      h('div', { class: 'net-actions' },
        h('button', { type: 'button', class: 'btn ghost', onclick: manage }, t('cancel')),
        h('button', { type: 'submit', class: 'btn primary' }, t('save')))));
  }

  async function remove(project) {
    dialog.close();
    if (!(await confirm(t('projectConfirmRemove', { name: project.name })))) return;
    try {
      await api.remove(project.id);
      await load();
      choose(selected === project.id ? '' : selected);
    } catch (error) {
      onError(error);
    }
  }

  function manage() {
    dialog.replaceChildren(
      h('h2', {}, t('projects')),
      h('ul', { class: 'project-list' }, projects.map((project) => h('li', {},
        h('div', {}, h('strong', {}, project.name), h('small', { class: 'muted' }, project.folders.join(' · '))),
        h('button', { type: 'button', class: 'btn sm', onclick: () => form(project) }, t('projectEdit')),
        h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('netRemove'), onclick: () => remove(project) }, icon('trash'))))),
      h('div', { class: 'net-actions' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dialog.close() }, t('projectClose')),
        h('button', { type: 'button', class: 'btn primary', onclick: () => form(null) }, t('projectNew'))),
    );
    if (!dialog.open) dialog.showModal();
  }

  select.addEventListener('change', () => choose(select.value));
  button.addEventListener('click', manage);

  return {
    load,
    render,
    select: choose,
    /** The chosen project, or '' when everything is shown. */
    id: () => current()?.id ?? '',
    filter: (items) => (current() ? items.filter((item) => item.projectId === current().id) : items),
    /** Keeps a folder only if it belongs to the chosen project. */
    folder(folder) {
      const project = current();
      if (!project) return folder;
      const normal = (path) => String(path).replace(/[\\/]+$/, '').toLowerCase();
      const belongs = project.folders.some((base) => normal(folder) === normal(base) || normal(folder).startsWith(`${normal(base)}\\`) || normal(folder).startsWith(`${normal(base)}/`));
      return belongs ? folder : project.folders[0];
    },
    /** Inside a project the choice is only among its folders; outside, the full folder browser opens. */
    chooseFolder(value, known, onPick, projectId = '') {
      // A chat or team keeps its own project even while every project is shown.
      const project = find(projectId) ?? current();
      if (!project) return chooseFolder(value, known, onPick);
      dialog.replaceChildren(
        h('h2', {}, project.name),
        h('ul', { class: 'project-list' }, project.folders.map((folder) => h('li', {},
          h('button', { type: 'button', class: 'btn', onclick: () => { dialog.close(); onPick(folder); } }, folder)))),
        h('div', { class: 'net-actions' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => dialog.close() }, t('cancel'))),
      );
      dialog.showModal();
      return undefined;
    },
  };
}
