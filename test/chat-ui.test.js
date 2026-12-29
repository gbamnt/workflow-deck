import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHAT_SUGGESTION_KEYS,
  groupConversationsByDay,
  shouldAutoScroll,
  shortFolderName,
} from '../public/chat-helpers.js';
import { summarizeUsage, usageLevel } from '../public/usage.js';
import { hasTranslation, setLanguage, shortDate, t } from '../public/i18n.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

test('groupConversationsByDay groups by local day newest-first without mutating input', () => {
  const now = new Date(2026, 11, 26, 15, 0, 0);
  const convs = [
    { id: 'old-no-date', title: 'Undated' },
    { id: 'older-1', updatedAt: new Date(2026, 11, 20, 10, 0, 0).toISOString() },
    { id: 'yest-1', updatedAt: new Date(2026, 11, 25, 18, 30, 0).toISOString() },
    { id: 'today-early', updatedAt: new Date(2026, 11, 26, 9, 0, 0).toISOString() },
    { id: 'today-late', updatedAt: new Date(2026, 11, 26, 14, 15, 0).toISOString() },
    { id: 'older-2', updatedAt: new Date(2026, 11, 20, 22, 0, 0).toISOString() },
  ];
  const snapshot = JSON.stringify(convs);

  const groups = groupConversationsByDay(convs, now);
  assert.equal(groups.length, 4);

  assert.equal(groups[0].kind, 'today');
  assert.deepEqual(groups[0].items.map((c) => c.id), ['today-late', 'today-early']);

  assert.equal(groups[1].kind, 'yesterday');
  assert.deepEqual(groups[1].items.map((c) => c.id), ['yest-1']);

  assert.equal(groups[2].kind, 'date');
  assert.equal(groups[2].key, '2026-12-20');
  assert.deepEqual(groups[2].items.map((c) => c.id), ['older-2', 'older-1']);

  assert.equal(groups[3].kind, 'older');
  assert.deepEqual(groups[3].items.map((c) => c.id), ['old-no-date']);

  assert.equal(JSON.stringify(convs), snapshot);
});

test('shouldAutoScroll detects proximity to bottom cleanly', () => {
  assert.equal(shouldAutoScroll(null), true);
  assert.equal(shouldAutoScroll({ scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }), true);
  assert.equal(shouldAutoScroll({ scrollTop: 430, scrollHeight: 1000, clientHeight: 500 }), true);
  assert.equal(shouldAutoScroll({ scrollTop: 300, scrollHeight: 1000, clientHeight: 500 }), false);
  assert.equal(shouldAutoScroll({ scrollTop: 300, scrollHeight: 1000, clientHeight: 500 }, 250), true);
});

test('shortFolderName extracts the trailing folder segment on Windows and POSIX paths', () => {
  assert.equal(shortFolderName(''), '');
  assert.equal(shortFolderName('E:\\Claude\\workflow-deck\\'), 'workflow-deck');
  assert.equal(shortFolderName('/home/user/projects/app/'), 'app');
  assert.equal(shortFolderName('C:\\'), 'C:');
});

test('summarizeUsage picks lowest fresh window and falls back to stale when all stale', () => {
  assert.deepEqual(summarizeUsage([]), { count: 0, lowest: null, staleOnly: false, level: 'unknown' });

  const mixed = summarizeUsage([
    { provider: 'claude', stale: false, windows: [{ minutes: 300, free: 72 }, { minutes: 10080, free: 34 }] },
    { provider: 'google', stale: true, windows: [{ minutes: 300, free: 10 }] },
  ]);
  assert.equal(mixed.count, 3);
  assert.equal(mixed.staleOnly, false);
  assert.equal(mixed.lowest.provider, 'claude');
  assert.equal(mixed.lowest.free, 34);
  assert.equal(mixed.level, 'half');

  const onlyStale = summarizeUsage([
    { provider: 'google', stale: true, windows: [{ minutes: 300, free: 12 }] },
  ]);
  assert.equal(onlyStale.staleOnly, true);
  assert.equal(onlyStale.lowest.free, 12);
  assert.equal(onlyStale.level, 'low');

  assert.equal(usageLevel(null), 'unknown');
  assert.equal(usageLevel(15), 'low');
  assert.equal(usageLevel(40), 'half');
  assert.equal(usageLevel(80), 'full');
});

test('new chat and quota UI strings exist in both English and Portuguese', () => {
  const keys = [
    'tabChat',
    'usageTitle',
    'usageDetails',
    'chatDayToday',
    'chatDayYesterday',
    'chatDayOlder',
    'chatEmptyTitle',
    ...CHAT_SUGGESTION_KEYS,
    'chatCopy',
    'chatCopied',
    'chatMenu',
    'chatCloseMenu',
  ];
  assert.equal(CHAT_SUGGESTION_KEYS.length, 3);
  for (const key of keys) {
    for (const lang of ['en', 'pt']) {
      assert.equal(hasTranslation(key, lang), true, `missing ${lang} translation for ${key}`);
      setLanguage(lang);
      assert.ok(t(key).trim().length > 0 && t(key) !== key);
    }
  }
  setLanguage('pt');
  assert.ok(shortDate(new Date(2026, 11, 20), new Date(2026, 11, 26)).length > 0);
  setLanguage('en');
});

test('updated public files respect CSP (no innerHTML, no inline style attribute) and stay under 800 lines', () => {
  const jsFiles = ['app.js', 'chat.js', 'chat-helpers.js', 'tasks-view.js', 'usage.js', 'nav.js', 'i18n.js', 'dom.js'];
  for (const name of jsFiles) {
    const content = readFileSync(join(PUBLIC_DIR, name), 'utf8');
    const lines = content.split(/\r?\n/).length;
    assert.ok(lines < 800, `${name} has ${lines} lines (limit 800)`);
    assert.doesNotMatch(content, /\.innerHTML\b/, `${name} must not use innerHTML`);
  }
  const html = readFileSync(join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\sstyle\s*=/i, 'index.html must not contain inline style attributes');
});
