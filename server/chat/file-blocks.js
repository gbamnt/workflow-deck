// Prompt-based file editing for Gemini and Codex: the AI never gets CLI write permissions;
// the server parses per-turn token-marked blocks, validates all paths/sizes/content atomically,
// backs up via backup.js (same manifest/Undo as Claude), and writes files inside the project folder.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { prepareFileBackup } from './backup.js';
import {
  assertEditableFolder,
  blockedEditReason,
  isSameOrInside,
  isUncPath,
  normalizeForCompare,
  resolveRealTarget,
  unsafeRawPathReason,
} from './paths.js';
import { finalizeTurnChanges, undoTurn } from './undo.js';

const DEFAULT_MAX_BLOCK_BYTES = 512 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_FILES = 20;

export function createEditToken() {
  return randomBytes(12).toString('hex');
}

export function buildFileEditPrompt(token) {
  return [
    '[File editing is enabled for this turn]',
    'You do not have direct file-write tools. To create or update a file inside the project folder, include one block per file using this exact format (relative path only, complete file content, never delete files):',
    `<<<WD_FILE:${token}:relative/path/to/file`,
    '<complete file content>',
    `WD_FILE_END:${token}>>>`,
    `Every block MUST start with <<<WD_FILE:${token}:<relative-path> on its own line and end with WD_FILE_END:${token}>>> on its own line.`,
  ].join('\n');
}

function isLineStart(text, index) {
  return index === 0 || text[index - 1] === '\n';
}

function isLineEnd(text, index) {
  if (index >= text.length) return true;
  if (text[index] === '\n') return true;
  return text[index] === '\r' && (index + 1 >= text.length || text[index + 1] === '\n');
}

function findMarkerAtLineStart(text, marker, fromIndex) {
  let pos = text.indexOf(marker, fromIndex);
  while (pos !== -1) {
    if (isLineStart(text, pos)) return pos;
    pos = text.indexOf(marker, pos + 1);
  }
  return -1;
}

function findEndMarker(text, endMarker, fromIndex) {
  let pos = text.indexOf(endMarker, fromIndex);
  while (pos !== -1) {
    if (isLineStart(text, pos) && isLineEnd(text, pos + endMarker.length)) return pos;
    pos = text.indexOf(endMarker, pos + 1);
  }
  return -1;
}

/**
 * Parses blocks marked with the round's exact random token.
 * Blocks without the exact token are ignored (cannot be forged by repo text).
 * Any started block missing its matching end marker fails the whole round as incomplete.
 */
export function parseFileEditBlocks(text, token) {
  const source = String(text ?? '');
  const tok = String(token ?? '').trim();
  if (!tok || !source) return { ok: true, blocks: [] };

  const startPrefix = `<<<WD_FILE:${tok}:`;
  const endMarker = `WD_FILE_END:${tok}>>>`;
  const blocks = [];
  let cursor = 0;

  while (cursor < source.length) {
    const startIdx = findMarkerAtLineStart(source, startPrefix, cursor);
    if (startIdx === -1) break;

    const pathStart = startIdx + startPrefix.length;
    const nlIdx = source.indexOf('\n', pathStart);
    if (nlIdx === -1) {
      return { ok: false, blocks: [], errorCode: 'chat_edit_block_incomplete', error: 'Incomplete file edit block (missing content and end marker)' };
    }

    const rawPath = source.slice(pathStart, nlIdx).replace(/\r$/, '');
    const contentStart = nlIdx + 1;
    const endIdx = findEndMarker(source, endMarker, contentStart);
    if (endIdx === -1) {
      return { ok: false, blocks: [], errorCode: 'chat_edit_block_incomplete', error: `Incomplete file edit block for "${rawPath.trim() || 'unknown'}"` };
    }

    const nestedStart = findMarkerAtLineStart(source, startPrefix, contentStart);
    if (nestedStart !== -1 && nestedStart < endIdx) {
      return { ok: false, blocks: [], errorCode: 'chat_edit_block_incomplete', error: `Unclosed file edit block for "${rawPath.trim() || 'unknown'}"` };
    }

    let contentEnd = endIdx;
    if (contentEnd > contentStart && source[contentEnd - 1] === '\n') {
      contentEnd -= 1;
      if (contentEnd > contentStart && source[contentEnd - 1] === '\r') {
        contentEnd -= 1;
      }
    }

    blocks.push({
      rawPath,
      content: source.slice(contentStart, contentEnd),
    });

    cursor = endIdx + endMarker.length;
    if (source[cursor] === '\r') cursor += 1;
    if (source[cursor] === '\n') cursor += 1;
  }

  return { ok: true, blocks };
}

/**
 * Replaces token-marked file blocks with short one-line summaries so full file contents
 * are not dumped into conversation history or UI.
 */
export function summarizeFileEditBlocks(text, token, { written = true } = {}) {
  const source = String(text ?? '');
  const tok = String(token ?? '').trim();
  if (!tok || !source) return source;

  const startPrefix = `<<<WD_FILE:${tok}:`;
  const endMarker = `WD_FILE_END:${tok}>>>`;
  const label = written ? 'arquivo gravado' : 'arquivo não gravado';
  const out = [];
  let cursor = 0;

  while (cursor < source.length) {
    const startIdx = findMarkerAtLineStart(source, startPrefix, cursor);
    if (startIdx === -1) {
      out.push(source.slice(cursor));
      break;
    }
    out.push(source.slice(cursor, startIdx));
    const pathStart = startIdx + startPrefix.length;
    const nlIdx = source.indexOf('\n', pathStart);
    if (nlIdx === -1) {
      const rawPath = source.slice(pathStart).replace(/\r$/, '').trim() || 'arquivo';
      out.push(`${label}: ${rawPath}`);
      break;
    }
    const rawPath = source.slice(pathStart, nlIdx).replace(/\r$/, '').trim() || 'arquivo';
    const contentStart = nlIdx + 1;
    const endIdx = findEndMarker(source, endMarker, contentStart);
    const nestedStart = findMarkerAtLineStart(source, startPrefix, contentStart);
    if (endIdx === -1 || (nestedStart !== -1 && nestedStart < endIdx)) {
      out.push(`${label}: ${rawPath}`);
      if (nestedStart !== -1 && (endIdx === -1 || nestedStart < endIdx)) {
        cursor = nestedStart;
        continue;
      }
      break;
    }
    out.push(`${label}: ${rawPath}`);
    cursor = endIdx + endMarker.length;
  }

  return out.join('');
}

function isBinaryContent(content) {
  if (content.includes('\0')) return true;
  let suspicious = 0;
  const sampleLen = Math.min(content.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    const code = content.charCodeAt(i);
    if ((code < 0x09) || (code > 0x0d && code < 0x20)) {
      suspicious += 1;
    }
  }
  return sampleLen > 0 && (suspicious / sampleLen) > 0.05;
}

function validateRelativeEditPath(rawPath, rootDir, appRoot) {
  const clean = String(rawPath ?? '').trim();
  if (!clean) return { ok: false, reason: 'Empty file path' };
  if (isUncPath(clean) || isAbsolute(clean) || /^[a-zA-Z]:/.test(clean) || clean.startsWith('/') || clean.startsWith('\\')) {
    return { ok: false, reason: `Absolute or UNC path is not allowed: ${clean}` };
  }
  const segments = clean.split(/[\\/]/);
  if (segments.some((seg) => seg === '..')) {
    return { ok: false, reason: `Parent traversal (..) is not allowed: ${clean}` };
  }
  const rawBlocked = unsafeRawPathReason(clean);
  if (rawBlocked) return { ok: false, reason: rawBlocked };

  const realRoot = realpathSync.native(resolve(rootDir));
  const candidate = resolve(realRoot, clean);
  const realTarget = resolveRealTarget(candidate);
  const blocked = blockedEditReason(realTarget, realRoot, appRoot !== undefined ? { appRoot } : undefined);
  if (blocked) return { ok: false, reason: blocked };

  if (existsSync(realTarget)) {
    const info = statSync(realTarget);
    if (!info.isFile()) return { ok: false, reason: `Target is not a regular file: ${clean}` };
  }

  // Reject if any existing ancestor inside realRoot is a regular file (or non-directory).
  let ancestor = dirname(realTarget);
  const normRoot = normalizeForCompare(realRoot);
  while (normalizeForCompare(ancestor) !== normRoot && isSameOrInside(ancestor, realRoot)) {
    if (existsSync(ancestor)) {
      const ancInfo = statSync(ancestor);
      if (!ancInfo.isDirectory()) {
        return { ok: false, reason: `Parent path is not a directory: ${clean}` };
      }
      break;
    }
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }

  return { ok: true, clean, realRoot, realTarget };
}

function rollbackWrittenFiles(undoDir) {
  try {
    const changes = finalizeTurnChanges(undoDir);
    if (changes.length > 0) {
      undoTurn(undoDir, { force: true });
    }
  } catch {
    // Best-effort rollback; failure is still reported to caller.
  }
}

/**
 * Validates and writes all file-edit blocks from a final turn answer.
 * All-or-nothing: if any block is incomplete, oversized, binary, or has a refused path,
 * nothing from that round is written and the reason is returned.
 */
export function applyFileEditBlocks({
  text,
  token,
  rootDir,
  undoDir,
  pathOptions = {},
  maxBlockBytes = DEFAULT_MAX_BLOCK_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  maxFiles = DEFAULT_MAX_FILES,
} = {}) {
  const parsed = parseFileEditBlocks(text, token);
  if (!parsed.ok) {
    return { ok: false, applied: 0, errorCode: parsed.errorCode, error: parsed.error };
  }
  if (!parsed.blocks.length) {
    return { ok: true, applied: 0, errorCode: null, error: '' };
  }
  if (parsed.blocks.length > maxFiles) {
    return {
      ok: false,
      applied: 0,
      errorCode: 'chat_edit_block_too_large',
      error: `Too many file blocks in one turn (limit ${maxFiles})`,
    };
  }
  if (!rootDir || !undoDir || isUncPath(rootDir)) {
    return { ok: false, applied: 0, errorCode: 'chat_edit_path_refused', error: 'Invalid edit root or undo directory' };
  }
  try {
    assertEditableFolder(rootDir, pathOptions);
  } catch (error) {
    return {
      ok: false,
      applied: 0,
      errorCode: error?.code || 'chat_edit_folder_refused',
      error: error instanceof Error ? error.message : 'Edit mode is not allowed for this folder',
    };
  }

  let totalBytes = 0;
  const validated = [];

  for (const block of parsed.blocks) {
    let check;
    try {
      check = validateRelativeEditPath(block.rawPath, rootDir, pathOptions?.appRoot);
    } catch (error) {
      return {
        ok: false,
        applied: 0,
        errorCode: 'chat_edit_path_refused',
        error: error instanceof Error ? error.message : 'Invalid target path',
      };
    }
    if (!check.ok) {
      return { ok: false, applied: 0, errorCode: 'chat_edit_path_refused', error: check.reason };
    }

    const normTarget = normalizeForCompare(check.realTarget);
    for (const prev of validated) {
      if (normTarget !== prev.normTarget && (isSameOrInside(normTarget, prev.normTarget) || isSameOrInside(prev.normTarget, normTarget))) {
        return {
          ok: false,
          applied: 0,
          errorCode: 'chat_edit_path_refused',
          error: `Conflicting file and directory paths in the same turn: "${prev.clean}" and "${check.clean}"`,
        };
      }
    }

    const bytes = Buffer.byteLength(block.content, 'utf8');
    if (bytes > maxBlockBytes || totalBytes + bytes > maxTotalBytes) {
      return {
        ok: false,
        applied: 0,
        errorCode: 'chat_edit_block_too_large',
        error: `File content for "${check.clean}" exceeds the size limit`,
      };
    }
    totalBytes += bytes;

    if (isBinaryContent(block.content)) {
      return {
        ok: false,
        applied: 0,
        errorCode: 'chat_edit_block_binary',
        error: `Binary content is not allowed for "${check.clean}"`,
      };
    }

    validated.push({ clean: check.clean, content: block.content, normTarget });
  }

  // Every block passed validation; now back up and write each file, rolling back on any failure.
  let preparedAny = false;
  try {
    for (const item of validated) {
      const backup = prepareFileBackup({
        filePath: item.clean,
        rootDir,
        undoDir,
        appRoot: pathOptions?.appRoot,
      });
      if (!backup.allow) {
        if (preparedAny) rollbackWrittenFiles(undoDir);
        return { ok: false, applied: 0, errorCode: 'chat_edit_path_refused', error: backup.reason };
      }
      preparedAny = true;
      mkdirSync(dirname(backup.realTarget), { recursive: true });
      writeFileSync(backup.realTarget, item.content, 'utf8');
    }
    return { ok: true, applied: validated.length, errorCode: null, error: '' };
  } catch (error) {
    if (preparedAny) rollbackWrittenFiles(undoDir);
    return {
      ok: false,
      applied: 0,
      errorCode: 'chat_edit_write_failed',
      error: error instanceof Error ? error.message : 'Failed to write edited files',
    };
  }
}
