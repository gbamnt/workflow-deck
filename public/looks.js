// What each agent looks like: the choices, the saved looks and the editor.
import { h } from './dom.js';
import { t } from './i18n.js';

export const LOOK_OPTIONS = {
  skin: ['#f6e0c8', '#f0d9bd', '#e2bd97', '#c8956d', '#a9764f', '#7d5137', '#4e3222'],
  hair: ['short', 'round', 'bun', 'tuft', 'long', 'curly', 'none'],
  hairColor: ['#2f2620', '#5a3d2b', '#8a6a45', '#d7b46a', '#b5502f', '#b9b2a6', '#4a63a8', '#a8508c'],
  outfit: ['shirt', 'tie', 'hoodie', 'jacket'],
  clothes: ['#8d5b4c', '#4f6d7a', '#6b7f57', '#7a5c7e', '#a0793d', '#5a6172', '#3f7a6b', '#94565f', '#c0453b', '#2b2f36'],
  accessory: ['none', 'glasses', 'headphones', 'beret', 'monocle', 'visor', 'cap'],
};
const COLOR_FIELDS = new Set(['skin', 'hairColor', 'clothes']);

let looks = {};
export const setLooks = (next) => { looks = next ?? {}; };
export const lookOf = (name) => (Object.hasOwn(looks, name) ? looks[name] : null);

/** `preview` draws the character; `onSkills` is offered only when the agent has its own file. */
export function createLookEditor({ dialog, save, preview, onError }) {
  function open(name, { onSkills = null } = {}) {
    let look = { ...(lookOf(name) ?? {}) };
    const stage = h('div', { class: 'look-stage' });
    const rows = h('div', { class: 'look-rows' });

    const choose = (field, value) => {
      const { [field]: _old, ...rest } = look;
      look = value ? { ...rest, [field]: value } : rest;
      draw();
    };

    function option(field, value) {
      const color = COLOR_FIELDS.has(field) && value;
      const label = value ? (color ? `${t(`look_${field}`)} ${value}` : t(`lookValue_${value}`)) : t('lookAuto');
      const button = h('button', {
        type: 'button', class: color ? 'look-swatch' : 'btn sm', 'aria-pressed': String((look[field] ?? '') === value), 'aria-label': label,
        onclick: () => choose(field, value),
      }, color ? null : label);
      if (color) button.style.backgroundColor = value;
      return button;
    }

    function draw() {
      stage.replaceChildren(preview(name, look));
      rows.replaceChildren(...Object.entries(LOOK_OPTIONS).map(([field, values]) => h(
        'fieldset', {}, h('legend', {}, t(`look_${field}`)), option(field, ''), values.map((value) => option(field, value)),
      )));
    }

    async function submit(event) {
      event.preventDefault();
      try {
        await save(name, look);
        dialog.close();
      } catch (error) {
        onError(error);
      }
    }

    dialog.replaceChildren(h(
      'form', { onsubmit: submit },
      h('h2', {}, t('lookTitle', { name })),
      stage, rows,
      h('div', { class: 'net-actions' },
        onSkills ? h('button', { type: 'button', class: 'btn', onclick: () => { dialog.close(); onSkills(); } }, t('lookSkills')) : null,
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dialog.close() }, t('cancel')),
        h('button', { type: 'submit', class: 'btn primary' }, t('save'))),
    ));
    draw();
    dialog.showModal();
  }

  return { open };
}
