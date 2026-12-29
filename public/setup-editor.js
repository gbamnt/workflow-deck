// A searchable checklist of tools and skills, each with its name and what it does.
import { h } from './dom.js';
import { formatError } from './errors.js';
import { t, getLanguage } from './i18n.js';

export const describe = (item) => item?.[getLanguage()] ?? item?.about ?? item?.en ?? '';

export function createPicker({ dialog }) {
  /**
   * groups: [{ key, title, items, selected, allLabel?, max? }]
   * `allLabel` adds a switch meaning "no restriction", which saves as an empty list.
   */
  function open({ title, note, groups, saveLabel, onSave }) {
    const state = groups.map((group) => {
      const selected = new Set(group.selected);
      const known = new Set(group.items.map((item) => item.name));
      const missing = group.selected.filter((name) => !known.has(name)).map((name) => ({ name }));
      // What is already chosen comes first, so it can be seen without searching.
      const items = [...missing, ...group.items].sort((a, b) => Number(selected.has(b.name)) - Number(selected.has(a.name)));
      return { ...group, items, selected, all: Boolean(group.allLabel) && !group.selected.length };
    });

    const error = h('p', { class: 'form-error', role: 'alert' });
    const search = h('input', { type: 'search', placeholder: t('searchSetup'), 'aria-label': t('searchSetup'), autocomplete: 'off' });
    const rows = [];

    const sections = state.map((group) => {
      const counter = h('b', {});
      const count = () => { counter.textContent = group.all ? '' : String(group.selected.size); };
      const list = h('ul', { class: 'pick-list' }, group.items.map((item) => {
        const box = h('input', {
          type: 'checkbox',
          checked: group.selected.has(item.name),
          disabled: group.all,
          onChange: (event) => {
            if (!event.target.checked) group.selected.delete(item.name);
            else if (group.max && group.selected.size >= group.max) {
              event.target.checked = false;
              error.textContent = t('pickMax', { n: group.max });
              return;
            } else group.selected.add(item.name);
            error.textContent = '';
            count();
          },
        });
        const row = h('li', {}, h('label', {}, box, h('span', {},
          h('strong', {}, item.name),
          h('small', {}, describe(item) || t('noDescription')))));
        rows.push({ row, words: `${item.name} ${describe(item)}`.toLowerCase() });
        return row;
      }));
      const all = group.allLabel
        ? h('label', { class: 'pick-all' }, h('input', {
          type: 'checkbox',
          checked: group.all,
          onChange: (event) => {
            group.all = event.target.checked;
            for (const box of list.querySelectorAll('input')) box.disabled = group.all;
            count();
          },
        }), h('span', {}, group.allLabel))
        : null;
      count();
      return h('section', {}, h('h3', {}, group.title, counter), all, list);
    });

    search.addEventListener('input', () => {
      const query = search.value.trim().toLowerCase();
      for (const { row, words } of rows) row.hidden = Boolean(query) && !words.includes(query);
    });

    const form = h('form', {
      class: 'pick',
      onSubmit: async (event) => {
        event.preventDefault();
        const empty = state.find((group) => group.allLabel && !group.all && !group.selected.size);
        if (empty) {
          error.textContent = t('pickOne', { group: empty.title });
          return;
        }
        try {
          const saved = await onSave(Object.fromEntries(state.map((group) => [group.key, group.all ? [] : [...group.selected]])));
          if (saved !== false) dialog.close();
        } catch (failure) {
          error.textContent = formatError(failure);
        }
      },
    },
    h('header', {}, h('h2', {}, title), note ? h('p', { class: 'muted' }, note) : null, search),
    h('div', { class: 'pick-body' }, sections),
    error,
    h('div', { class: 'editor-actions' },
      h('button', { type: 'button', class: 'btn ghost', onClick: () => dialog.close() }, t('cancel')),
      h('button', { type: 'submit', class: 'btn primary' }, saveLabel)));

    dialog.replaceChildren(form);
    dialog.showModal();
    search.focus();
  }

  return { open };
}
