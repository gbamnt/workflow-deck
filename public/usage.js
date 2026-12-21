import { h } from './dom.js';
import { t, relativeTime, absoluteTime } from './i18n.js';

const NAMES = { claude: 'Claude', chatgpt: 'ChatGPT', google: 'Gemini' };
const LOW = 15;
const HALF = 40;

const windowName = (minutes) => {
  if (minutes === 10_080) return t('usageWeek');
  return minutes < 1440 ? `${Math.round(minutes / 60)} h` : t('usageDays', { n: Math.round(minutes / 1440) });
};

const level = (free) => (free === null ? 'unknown' : free <= LOW ? 'low' : free <= HALF ? 'half' : 'full');

function meter(account, item) {
  const name = `${NAMES[account.provider] ?? account.provider} · ${windowName(item.minutes)}`;
  const value = item.free === null ? '—' : t('usageFree', { n: item.free });
  const details = [
    item.resetsAt ? t('usageResets', { when: `${absoluteTime(item.resetsAt)} (${relativeTime(item.resetsAt)})` }) : t('usageRenewed'),
    t(account.stale ? 'usageStale' : 'usageSeen', { when: relativeTime(account.fetchedAt) }),
  ].join('\n');
  // The policy of the page forbids style attributes, so the width is set on the element.
  const fill = h('i');
  fill.style.width = `${item.free ?? 0}%`;
  return h('div', { class: `meter ${level(item.free)} ${account.stale ? 'stale' : ''}`, title: details, 'aria-label': `${name}: ${value}. ${details}` },
    h('span', {}, name), h('b', {}, value), h('span', { class: 'meter-bar' }, fill));
}

export function createUsageMeters(element) {
  let accounts = [];
  function render() {
    element.replaceChildren(...accounts.flatMap((account) => account.windows.map((item) => meter(account, item))));
    element.hidden = !accounts.length;
  }
  return {
    render,
    update(snapshot) {
      accounts = snapshot.accounts;
      render();
    },
  };
}
