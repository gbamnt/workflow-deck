// Safe Markdown renderer built strictly with h() (never innerHTML).
// Only http:// and https:// URLs become links; everything else stays plain text.
import { h } from './dom.js';

function safeUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
    return null;
  } catch {
    return null;
  }
}

const INLINE_TOKEN = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\n]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
const MAX_QUOTE_DEPTH = 8;

function renderInline(text, create) {
  const nodes = [];
  let lastIndex = 0;
  for (const match of text.matchAll(INLINE_TOKEN)) {
    const index = match.index ?? 0;
    if (index > lastIndex) nodes.push(text.slice(lastIndex, index));
    if (match[1] !== undefined) {
      nodes.push(create('code', { class: 'md-inline-code' }, match[1]));
    } else if (match[2] !== undefined) {
      const href = safeUrl(match[3]);
      if (href) {
        nodes.push(create('a', { href, target: '_blank', rel: 'noopener noreferrer' }, match[2]));
      } else {
        nodes.push(match[2]);
      }
    } else if (match[4] !== undefined) {
      nodes.push(create('strong', {}, match[4]));
    } else if (match[5] !== undefined) {
      nodes.push(create('em', {}, match[5]));
    }
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function flushParagraph(lines, blocks, create) {
  if (!lines.length) return;
  const children = [];
  lines.forEach((line, idx) => {
    if (idx > 0) children.push(create('br'));
    children.push(...renderInline(line, create));
  });
  blocks.push(create('p', {}, ...children));
  lines.length = 0;
}

export function renderMarkdown(source, create = h, depth = 0) {
  const text = String(source ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const blocks = [];
  const para = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.match(/^```([\w-]*)\s*$/);
    if (fence) {
      flushParagraph(para, blocks, create);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(create('pre', { class: 'md-code' }, create('code', {}, codeLines.join('\n'))));
      continue;
    }

    // Blank line
    if (!line.trim()) {
      flushParagraph(para, blocks, create);
      i += 1;
      continue;
    }

    // Heading (# .. ######)
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph(para, blocks, create);
      const level = heading[1].length;
      blocks.push(create(`h${level}`, {}, ...renderInline(heading[2].trim(), create)));
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(line)) {
      flushParagraph(para, blocks, create);
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      if (depth >= MAX_QUOTE_DEPTH) {
        const plain = [];
        flushParagraph(quoteLines, plain, create);
        blocks.push(create('blockquote', {}, ...plain));
      } else {
        blocks.push(create('blockquote', {}, renderMarkdown(quoteLines.join('\n'), create, depth + 1)));
      }
      continue;
    }

    // Table: a header row followed by a row of dashes
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]*-[\s:|-]*\|\s*$/.test(lines[i + 1] ?? '')) {
      flushParagraph(para, blocks, create);
      const cells = (row) => row.trim().slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim().replaceAll('\\|', '|'));
      const toRow = (row, tag) => create('tr', {}, ...cells(row).map((cell) => create(tag, {}, ...renderInline(cell, create))));
      const head = create('thead', {}, toRow(line, 'th'));
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(toRow(lines[i], 'td'));
        i += 1;
      }
      blocks.push(create('div', { class: 'md-table' }, create('table', {}, head, create('tbody', {}, ...rows))));
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(para, blocks, create);
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*+]\s+/, '');
        items.push(create('li', {}, ...renderInline(itemText, create)));
        i += 1;
      }
      blocks.push(create('ul', {}, ...items));
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph(para, blocks, create);
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(create('li', {}, ...renderInline(itemText, create)));
        i += 1;
      }
      blocks.push(create('ol', {}, ...items));
      continue;
    }

    para.push(line);
    i += 1;
  }

  flushParagraph(para, blocks, create);
  return create('div', { class: 'md' }, ...blocks);
}
