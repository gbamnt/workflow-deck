// Gear button and small accessible popover menu for Language and Theme.
import { h, icon } from './dom.js';
import { t } from './i18n.js';

const ACCOUNTS = [['claude', 'Claude'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini']];

export function createSettingsMenu({ root, button, menu, getLanguage, getTheme, onLanguage, onTheme, onLogin }) {
  const isOpen = () => !menu.hidden;
  const items = () => [...menu.querySelectorAll('[role="menuitem"]')];

  function open(focusIndex = 0) {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const list = items();
    if (list.length) list[Math.max(0, Math.min(focusIndex, list.length - 1))].focus();
  }

  function close({ returnFocus = false } = {}) {
    if (!isOpen()) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  }

  function render() {
    const activeIndex = isOpen() ? items().indexOf(document.activeElement) : -1;
    button.replaceChildren(icon('gear'));
    button.setAttribute('title', t('settings'));
    button.setAttribute('aria-label', t('settings'));

    const langLabel = getLanguage() === 'pt' ? 'Português' : 'English';
    const isDark = getTheme() === 'dark';

    menu.replaceChildren(
      h('button', {
        type: 'button',
        class: 'menu-item',
        role: 'menuitem',
        onClick: () => {
          onLanguage();
          render();
        },
      },
      h('span', {}, t('language')),
      h('strong', { class: 'menu-val' }, langLabel)),
      h('button', {
        type: 'button',
        class: 'menu-item',
        role: 'menuitem',
        onClick: () => {
          onTheme();
          render();
        },
      },
      h('span', {}, t('theme')),
      h('strong', { class: 'menu-val' }, icon(isDark ? 'moon' : 'sun'), t(isDark ? 'themeDark' : 'themeLight'))),
      ...ACCOUNTS.map(([id, name]) => h('button', {
        type: 'button',
        class: 'menu-item',
        role: 'menuitem',
        onClick: () => {
          close();
          onLogin(id);
        },
      },
      h('span', {}, t('accountSignIn')),
      h('strong', { class: 'menu-val' }, name))),
    );

    if (activeIndex >= 0 && isOpen()) {
      const list = items();
      if (list[activeIndex]) list[activeIndex].focus();
    }
  }

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (isOpen()) close();
    else open(0);
  });

  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      open(0);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      open(items().length - 1);
    }
  });

  menu.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close({ returnFocus: true });
    } else if (event.key === 'ArrowDown' && list.length) {
      event.preventDefault();
      list[(index + 1) % list.length].focus();
    } else if (event.key === 'ArrowUp' && list.length) {
      event.preventDefault();
      list[(index - 1 + list.length) % list.length].focus();
    } else if (event.key === 'Home' && list.length) {
      event.preventDefault();
      list[0].focus();
    } else if (event.key === 'End' && list.length) {
      event.preventDefault();
      list[list.length - 1].focus();
    } else if (event.key === 'Tab') {
      close();
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !root.contains(event.target)) close();
  });

  render();

  return { isOpen, close, render };
}
