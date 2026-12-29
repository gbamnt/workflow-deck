import { h, icon } from './dom.js';
import { t, relativeTime, absoluteTime } from './i18n.js';

const NAMES = { claude: 'Claude', chatgpt: 'ChatGPT', google: 'Gemini' };
const LOW = 15;
const HALF = 40;

const windowName = (minutes) => {
  if (minutes === 10_080) return t('usageWeek');
  return minutes < 1440 ? `${Math.round(minutes / 60)} h` : t('usageDays', { n: Math.round(minutes / 1440) });
};

export const usageLevel = (free) => (free === null || free === undefined ? 'unknown' : free <= LOW ? 'low' : free <= HALF ? 'half' : 'full');

/** Summarizes all usage accounts for the compact topbar indicator without mutating input. */
export function summarizeUsage(accounts = []) {
  const entries = [];
  for (const account of accounts) {
    for (const item of account.windows ?? []) {
      entries.push({
        provider: account.provider,
        providerName: NAMES[account.provider] ?? account.provider,
        minutes: item.minutes,
        free: item.free,
        stale: Boolean(account.stale),
      });
    }
  }
  if (!entries.length) {
    return { count: 0, lowest: null, staleOnly: false, level: 'unknown' };
  }
  const freshKnown = entries.filter((entry) => !entry.stale && typeof entry.free === 'number');
  const anyKnown = entries.filter((entry) => typeof entry.free === 'number');
  const pool = freshKnown.length ? freshKnown : anyKnown;
  const lowest = pool.length
    ? pool.reduce((min, cur) => (cur.free < min.free ? cur : min))
    : entries[0];
  const staleOnly = entries.every((entry) => entry.stale);
  return {
    count: entries.length,
    lowest,
    staleOnly,
    level: usageLevel(lowest.free),
  };
}

function meter(account, item) {
  const name = `${NAMES[account.provider] ?? account.provider} · ${windowName(item.minutes)}`;
  const value = item.free === null ? '—' : t('usageFree', { n: item.free });
  const resetText = item.resetsAt
    ? t('usageResets', { when: `${absoluteTime(item.resetsAt)} (${relativeTime(item.resetsAt)})` })
    : t('usageRenewed');
  const seenText = t(account.stale ? 'usageStale' : 'usageSeen', { when: relativeTime(account.fetchedAt) });
  const details = `${resetText}\n${seenText}`;

  const progress = h('progress', {
    class: 'meter-progress',
    max: '100',
    value: String(Math.max(0, Math.min(100, item.free ?? 0))),
    'aria-hidden': 'true',
  });

  return h('div', {
    class: `meter ${usageLevel(item.free)} ${account.stale ? 'stale' : ''}`,
    title: details,
    'aria-label': `${name}: ${value}. ${details}`,
  },
  h('span', { class: 'meter-name' }, name),
  h('b', { class: 'meter-val' }, value),
  progress,
  h('small', { class: 'meter-meta muted' }, `${resetText} · ${seenText}`));
}

export function createUsageMeters(element) {
  let accounts = [];
  let open = false;
  let triggerRef = null;

  function close({ returnFocus = false } = {}) {
    if (!open) return;
    open = false;
    render();
    if (returnFocus) triggerRef?.focus();
  }

  function render() {
    if (!accounts.length) {
      open = false;
      element.replaceChildren();
      element.hidden = true;
      return;
    }

    element.hidden = false;
    const summary = summarizeUsage(accounts);
    const label = summary.lowest && typeof summary.lowest.free === 'number'
      ? `${summary.lowest.providerName} ${summary.lowest.free}%`
      : t('usageTitle');

    const trigger = h('button', {
      type: 'button',
      class: `btn ghost usage-trigger ${summary.level} ${summary.staleOnly ? 'stale' : ''}`,
      'aria-haspopup': 'dialog',
      'aria-expanded': String(open),
      'aria-controls': 'usage-popover',
      title: t('usageDetails'),
      onClick: (event) => {
        event.stopPropagation();
        open = !open;
        render();
      },
    },
    h('span', { class: 'usage-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'usage-label' }, label),
    icon('chevronDown'));
    triggerRef = trigger;

    const popover = h('div', {
      id: 'usage-popover',
      class: 'usage-popover',
      role: 'dialog',
      'aria-label': t('usageDetails'),
      hidden: !open,
    },
    h('div', { class: 'usage-popover-head' },
      h('strong', {}, t('usageDetails'))),
    h('div', { class: 'usage-popover-body' },
      accounts.flatMap((account) => account.windows.map((item) => meter(account, item)))));

    element.replaceChildren(trigger, popover);
  }

  document.addEventListener('pointerdown', (event) => {
    if (open && !element.contains(event.target)) close();
  });

  return {
    render,
    isOpen: () => open,
    close,
    update(snapshot) {
      accounts = snapshot.accounts ?? [];
      render();
    },
  };
}
