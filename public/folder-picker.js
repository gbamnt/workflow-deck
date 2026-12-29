// Reusable folder picker dialog: recents & known folders, search, paste path, and live folder browser.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t } from './i18n.js';
import { shortFolderName } from './chat-helpers.js';

const RECENTS_KEY = 'wd.recentFolders';
const MAX_RECENTS = 8;

function loadRecents() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((v) => typeof v === 'string' && v.trim()) : [];
  } catch {
    return [];
  }
}

export function rememberFolder(folder) {
  const clean = String(folder ?? '').trim();
  if (!clean) return;
  const next = [clean, ...loadRecents().filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_RECENTS);
  try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

export function createFolderPicker({ dialog, api }) {
  let state = null;
  let loadSeq = 0;

  function close() {
    if (dialog.open) dialog.close();
    state = null;
  }

  function pick(folder) {
    const clean = String(folder ?? '').trim();
    if (!clean || !state) return;
    rememberFolder(clean);
    const cb = state.onPick;
    close();
    cb(clean);
  }

  async function browse(targetPath) {
    if (!state) return;
    const seq = ++loadSeq;
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await api.list(targetPath ?? '');
      if (!state || seq !== loadSeq) return;
      state.currentPath = data.path || '';
      state.parentPath = data.parent || '';
      state.drives = Array.isArray(data.drives) ? data.drives : [];
      state.folders = Array.isArray(data.folders) ? data.folders : [];
      state.truncated = Boolean(data.truncated);
      state.demo = Boolean(data.demo);
      state.loading = false;
      state.error = '';
    } catch (error) {
      if (!state || seq !== loadSeq) return;
      state.loading = false;
      state.error = formatError(error);
    }
    render();
  }

  function combinedQuickFolders() {
    const seen = new Set();
    const out = [];
    for (const item of [...loadRecents(), ...(state?.knownFolders ?? [])]) {
      const clean = String(item ?? '').trim();
      const key = clean.toLowerCase();
      if (!clean || seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
    return out;
  }

  function render() {
    if (!state) return;
    const activeEl = document.activeElement;
    const focusId = activeEl?.id || '';
    const selStart = activeEl?.selectionStart ?? null;
    const selEnd = activeEl?.selectionEnd ?? null;

    const query = state.query.trim().toLowerCase();
    const quickAll = combinedQuickFolders();
    const quickFiltered = query
      ? quickAll.filter((path) => path.toLowerCase().includes(query))
      : quickAll;
    const browsedFiltered = query
      ? state.folders.filter((item) => item.name.toLowerCase().includes(query) || item.path.toLowerCase().includes(query))
      : state.folders;

    const searchInput = h('input', {
      id: 'fp-search',
      type: 'search',
      placeholder: t('folderSearchPlaceholder'),
      'aria-label': t('folderSearchPlaceholder'),
      autocomplete: 'off',
      value: state.query,
      onInput: (event) => {
        state.query = event.target.value;
        render();
      },
    });

    const pasteInput = h('input', {
      id: 'fp-paste',
      type: 'text',
      class: 'fp-paste-input',
      placeholder: t('folderPastePlaceholder'),
      'aria-label': t('folderPastePlaceholder'),
      autocomplete: 'off',
      spellcheck: 'false',
      value: state.pasteValue,
      onInput: (event) => { state.pasteValue = event.target.value; },
      onKeydown: (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const val = state.pasteValue.trim();
          if (val) pick(val);
        }
      },
    });

    const quickSection = quickFiltered.length
      ? h('section', { class: 'fp-section' },
          h('h3', { class: 'fp-section-title' }, t('folderRecents')),
          h('div', { class: 'fp-quick-list' }, quickFiltered.map((path) => {
            const active = state.selected && state.selected.toLowerCase() === path.toLowerCase();
            return h('button', {
              type: 'button',
              class: `fp-quick-item ${active ? 'active' : ''}`,
              title: path,
              onClick: () => pick(path),
            },
            icon('folder'),
            h('span', { class: 'fp-quick-text' },
              h('strong', {}, shortFolderName(path) || path),
              h('small', { class: 'muted' }, path)));
          })))
      : null;

    const drivesBar = state.drives.length
      ? h('div', { class: 'fp-drives', role: 'group', 'aria-label': t('folderDrives') },
          state.drives.map((drive) => {
            const active = state.currentPath.toLowerCase().startsWith(drive.toLowerCase());
            return h('button', {
              type: 'button',
              class: `btn sm ${active ? 'primary' : 'ghost'}`,
              onClick: () => browse(drive),
            }, drive);
          }))
      : null;

    let browserBody;
    if (state.loading) {
      browserBody = h('p', { class: 'fp-state muted' }, t('loading'));
    } else if (state.error) {
      browserBody = h('div', { class: 'fp-state' },
        h('p', { class: 'form-error', role: 'alert' }, state.error),
        h('button', { type: 'button', class: 'btn sm', onClick: () => browse('') }, t('folderBackHome')));
    } else if (!browsedFiltered.length) {
      browserBody = h('p', { class: 'fp-state muted' }, query ? t('folderEmptySearch') : t('folderEmptyDir'));
    } else {
      browserBody = h('ul', { class: 'fp-list' }, browsedFiltered.map((item) => h('li', {},
        h('button', {
          type: 'button',
          class: 'fp-row',
          title: item.path,
          onClick: () => browse(item.path),
        },
        icon('folder'),
        h('span', { class: 'fp-row-name' }, item.name),
        icon('chevronRight')))));
    }

    dialog.replaceChildren(
      h('div', { class: 'picker-shell' },
        h('header', { class: 'picker-head' },
          h('h2', {}, t('folderPickerTitle')),
          h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close'))),
        h('div', { class: 'picker-search-bar' }, searchInput),
        h('div', { class: 'picker-body' },
          quickSection,
          h('section', { class: 'fp-section' },
            h('h3', { class: 'fp-section-title' }, t('folderBrowseTitle')),
            drivesBar,
            h('div', { class: 'fp-nav-bar' },
              h('button', {
                type: 'button',
                class: 'btn sm',
                disabled: state.loading || !state.parentPath,
                onClick: () => browse(state.parentPath),
              }, icon('folderUp'), t('folderUp')),
              h('span', { class: 'fp-current-path', title: state.currentPath }, state.currentPath || '—'),
              h('button', {
                type: 'button',
                class: 'btn primary sm',
                disabled: state.loading || !state.currentPath,
                onClick: () => pick(state.currentPath),
              }, t('folderUseThis'))),
            browserBody,
            state.truncated ? h('p', { class: 'muted fp-truncated' }, t('folderTruncated')) : null),
          h('section', { class: 'fp-section' },
            h('h3', { class: 'fp-section-title' }, t('folderPasteTitle')),
            h('div', { class: 'fp-paste-row' },
              pasteInput,
              h('button', {
                type: 'button',
                class: 'btn sm',
                onClick: () => {
                  const val = state.pasteValue.trim();
                  if (val) browse(val);
                },
              }, t('folderOpenPath')),
              h('button', {
                type: 'button',
                class: 'btn primary sm',
                onClick: () => {
                  const val = state.pasteValue.trim();
                  if (val) pick(val);
                },
              }, t('folderUseThis'))))),
        h('footer', { class: 'picker-foot' },
          h('button', { type: 'button', class: 'btn ghost', onClick: close }, t('cancel')))));

    if (focusId) {
      const next = dialog.querySelector(`#${focusId}`);
      if (next) {
        next.focus();
        if (selStart !== null && selEnd !== null && typeof next.setSelectionRange === 'function') {
          next.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }

  return {
    open({ current = '', knownFolders = [], onPick }) {
      state = {
        selected: current || '',
        knownFolders: Array.isArray(knownFolders) ? knownFolders : [],
        onPick,
        query: '',
        pasteValue: current || '',
        currentPath: current || '',
        parentPath: '',
        drives: [],
        folders: [],
        truncated: false,
        demo: false,
        loading: true,
        error: '',
      };
      dialog.oncancel = () => { state = null; };
      render();
      dialog.showModal();
      browse(current || '');
    },
    close,
    isOpen: () => Boolean(dialog.open),
  };
}
