// Persists chat conversations in ~/.workflow-deck/chats/ (one JSON per conversation, atomic writes).
// When dir is null (demo mode), conversations live strictly in memory.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NotFoundError } from '../errors.js';

const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function writeJsonAtomic(file, value) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

function loadAll(dir) {
  const map = new Map();
  if (!dir) return map;
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return map;
  }
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (parsed && typeof parsed.id === 'string' && CHAT_ID.test(parsed.id)) {
        map.set(parsed.id, parsed);
      }
    } catch {
      // Ignore corrupt files rather than crashing startup.
    }
  }
  return map;
}

export function createChatStore({ dir = null } = {}) {
  const chats = loadAll(dir);

  const fileOf = (id) => {
    if (!CHAT_ID.test(id)) throw new NotFoundError('Conversation not found', 'chat_not_found');
    return dir ? join(dir, `${id}.json`) : null;
  };

  return {
    list() {
      return [...chats.values()]
        .map((conv) => structuredClone(conv))
        .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
    },
    get(id) {
      if (!CHAT_ID.test(id) || !chats.has(id)) {
        throw new NotFoundError('Conversation not found', 'chat_not_found');
      }
      return structuredClone(chats.get(id));
    },
    save(conversation) {
      const copy = structuredClone(conversation);
      const file = fileOf(copy.id);
      chats.set(copy.id, copy);
      writeJsonAtomic(file, copy);
      return structuredClone(copy);
    },
    remove(id) {
      const file = fileOf(id);
      if (!chats.has(id)) throw new NotFoundError('Conversation not found', 'chat_not_found');
      chats.delete(id);
      if (file) {
        try { unlinkSync(file); } catch { /* already gone */ }
      }
    },
  };
}
