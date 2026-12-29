import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTeamPrompt, parseTeamProposal } from '../server/chat/team-proposal.js';
import { renderMarkdown } from '../public/markdown.js';

const CATALOG = {
  providers: [
    { id: 'claude', available: true, models: ['opus', 'sonnet'] },
    { id: 'codex', available: true, models: [] },
    { id: 'open', available: false, models: [] },
  ],
  agents: [{ name: 'pd-roteirista', description: 'Writes the episodes' }],
};
const block = (body) => `Here it is.\n<<<WD-TEAM t1>>>\n${body}\n<<<WD-END t1>>>\nTell me what to change.`;

test('the prompt names the engines, their models and the agents that exist', () => {
  const prompt = buildTeamPrompt('t1', CATALOG);
  assert.match(prompt, /claude: opus, sonnet/);
  assert.match(prompt, /pd-roteirista: Writes the episodes/);
  assert.doesNotMatch(prompt, /- open/);
});

test('reads a proposed team and keeps only what exists', () => {
  const { text, team } = parseTeamProposal(block(JSON.stringify({
    title: 'Série nova',
    nodes: [
      { name: 'diretor geral', provider: 'claude', model: 'opus', agent: 'pd-roteirista', role: 'leads' },
      { name: 'arte', provider: 'open', model: 'x', agent: 'nope', role: 'draws' },
    ],
  })), 't1', CATALOG);
  assert.equal(text, 'Here it is.\n\nTell me what to change.');
  assert.deepEqual(team, {
    title: 'Série nova',
    nodes: [
      { name: 'diretor-geral', provider: 'claude', model: 'opus', agent: 'pd-roteirista', role: 'leads' },
      { name: 'arte', provider: 'claude', model: '', agent: 'assistant', role: 'draws' },
    ],
  });
});

test('a broken block or one with another token creates no team', () => {
  assert.equal(parseTeamProposal(block('{not json'), 't1', CATALOG).team, null);
  assert.equal(parseTeamProposal(block('{"nodes":[]}'), 't1', CATALOG).team, null);
  assert.equal(parseTeamProposal(block('{}'), 'other', CATALOG).team, null);
});

test('draws Markdown tables', () => {
  const create = (tag, attrs, ...children) => ({ tag, children: children.flat() });
  const [table] = renderMarkdown('| Cargo | Modelo |\n|---|---|\n| Chefe | **Opus** |', create).children;
  const [head, body] = table.children[0].children;
  assert.equal(head.tag, 'thead');
  assert.deepEqual(body.children[0].children.map((cell) => cell.tag), ['td', 'td']);
});
