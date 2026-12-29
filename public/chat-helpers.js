// Pure helpers for the Chat view: day grouping, auto-scroll check, starter suggestions.

export const CHAT_SUGGESTION_KEYS = ['chatSuggestion1', 'chatSuggestion2', 'chatSuggestion3'];

function localDayKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseTimestamp(conv) {
  const raw = conv?.updatedAt || conv?.createdAt;
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Groups conversations by local calendar day, newest day first and newest item first.
 * Does not mutate the input array.
 */
export function groupConversationsByDay(conversations = [], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const todayKey = localDayKey(today);
  const yesterdayKey = localDayKey(yesterday);

  const enriched = conversations.map((conv) => {
    const date = parseTimestamp(conv);
    return { conv, date, time: date ? date.getTime() : -Infinity };
  });

  enriched.sort((a, b) => b.time - a.time);

  const byKey = new Map();
  for (const entry of enriched) {
    let key = 'older';
    let kind = 'older';
    let groupDate = null;

    if (entry.date) {
      const dayKey = localDayKey(entry.date);
      groupDate = new Date(entry.date.getFullYear(), entry.date.getMonth(), entry.date.getDate());
      if (dayKey === todayKey) {
        key = 'today';
        kind = 'today';
      } else if (dayKey === yesterdayKey) {
        key = 'yesterday';
        kind = 'yesterday';
      } else {
        key = dayKey;
        kind = 'date';
      }
    }

    if (!byKey.has(key)) {
      byKey.set(key, { key, kind, date: groupDate, items: [] });
    }
    byKey.get(key).items.push(entry.conv);
  }

  return [...byKey.values()];
}

/** Returns true when a scrollable container is close enough to the bottom to stick there. */
export function shouldAutoScroll(metrics, threshold = 80) {
  if (!metrics) return true;
  const { scrollTop = 0, scrollHeight = 0, clientHeight = 0 } = metrics;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

/** Returns the last segment of a folder path for compact display. */
export function shortFolderName(folder) {
  const clean = String(folder ?? '').trim().replace(/[\\/]+$/, '');
  if (!clean) return '';
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : clean;
}
