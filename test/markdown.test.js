import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../public/markdown.js';

/** Minimal DOM-like builder with the same signature as public/dom.js `h()`. */
function fakeH(tag, props = {}, ...children) {
  return {
    tag,
    props,
    children: children.flat().filter((child) => child !== null && child !== undefined && child !== false),
  };
}

function walk(node, visit) {
  if (!node || typeof node === 'string') return;
  visit(node);
  for (const child of node.children ?? []) walk(child, visit);
}

function collectTags(root, tag) {
  const found = [];
  walk(root, (node) => { if (node.tag === tag) found.push(node); });
  return found;
}

function textOf(node) {
  if (typeof node === 'string') return node;
  if (!node || !node.children) return '';
  return node.children.map(textOf).join('');
}

test('renders headings, paragraphs, lists and code blocks using h() without innerHTML', () => {
  const input = [
    '# Title',
    '',
    'Paragraph with **bold**, *italic* and `inline()`.',
    '',
    '- first item',
    '- second item',
    '',
    '1. step one',
    '2. step two',
    '',
    '```js',
    'const x = 1 < 2;',
    '```',
  ].join('\n');

  const root = renderMarkdown(input, fakeH);
  assert.equal(root.tag, 'div');
  assert.equal(collectTags(root, 'h1').length, 1);
  assert.equal(textOf(collectTags(root, 'h1')[0]), 'Title');
  assert.equal(collectTags(root, 'strong').length, 1);
  assert.equal(textOf(collectTags(root, 'strong')[0]), 'bold');
  assert.equal(collectTags(root, 'em').length, 1);
  assert.equal(collectTags(root, 'ul').length, 1);
  assert.equal(collectTags(root, 'ol').length, 1);
  assert.equal(collectTags(root, 'li').length, 4);
  assert.equal(collectTags(root, 'pre').length, 1);
  assert.match(textOf(collectTags(root, 'pre')[0]), /const x = 1 < 2;/);
});

test('allows only http and https links and never turns javascript: or data: into links', () => {
  const input = [
    'Safe [http](http://example.com) and [https](https://example.com/a?b=1).',
    'Evil [click](javascript:alert(1)) and [data](data:text/html,<b>x</b>) and [vb](vbscript:msgbox(1)).',
    'Mixed case [caps](JaVaScRiPt:alert(2)) and [spaced](  javascript:alert(3)  ).',
  ].join('\n');

  const root = renderMarkdown(input, fakeH);
  const links = collectTags(root, 'a');
  assert.equal(links.length, 2);
  assert.equal(links[0].props.href, 'http://example.com/');
  assert.equal(links[0].props.rel, 'noopener noreferrer');
  assert.equal(links[0].props.target, '_blank');
  assert.equal(links[1].props.href, 'https://example.com/a?b=1');

  const fullText = textOf(root);
  assert.match(fullText, /click/);
  assert.match(fullText, /data/);
  assert.match(fullText, /caps/);
});

test('treats raw HTML tags as plain text', () => {
  const root = renderMarkdown('<script>alert(1)</script> <img src=x onerror=alert(1)>', fakeH);
  assert.equal(collectTags(root, 'script').length, 0);
  assert.equal(collectTags(root, 'img').length, 0);
  assert.match(textOf(root), /<script>alert\(1\)<\/script>/);
});

test('limits blockquote nesting depth so deeply nested quotes do not overflow the stack', () => {
  const deep = `${'> '.repeat(2000)}bottom`;
  const root = renderMarkdown(deep, fakeH);
  assert.ok(collectTags(root, 'blockquote').length <= 10);
  assert.match(textOf(root), /bottom/);
});
