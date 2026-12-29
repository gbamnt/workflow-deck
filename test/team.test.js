import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTeams, collectDefinitions, createTeamService, projectFolders } from '../server/agents/team.js';

test('lists the projects Claude Code knows, folding worktrees into their project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wd-projects-'));
  try {
    const config = join(root, '.claude.json');
    writeFileSync(config, JSON.stringify({ projects: { '/work/app': {}, '/work/app/.claude/worktrees/abc': {} } }));
    assert.deepEqual(await projectFolders(config, ['/work/other']), ['/work/app', '/work/other']);
    assert.deepEqual(await projectFolders(join(root, 'missing.json'), ['/work/other']), ['/work/other']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const def = (name, description = '') => ({ name, description, model: 'inherit', tools: [], file: `${name}.md` });

const AGENTS = [
  def('ft-diretor', 'Diretor geral do time FilaTrack.'),
  def('ft-lider-design', 'Líder do setor de design. Coordena ft-designer-produto e ft-designer-marca.'),
  def('ft-designer-produto', 'Designer de produto.'),
  def('ft-designer-marca', 'Designer de marca.'),
  def('ft-critico', 'Crítico.'),
  def('rf-gerente', 'Gerente do projeto: quadro de tarefas.'),
  def('rf-produto', 'Gerente de produto: requisitos.'),
  def('rf-conselho-presidente', 'Presidente do conselho: consolida pareceres.'),
  def('rf-conselho-tecnico', 'Conselheiro técnico.'),
  def('mr-diretor', 'Diretor da série. Transforma roteiro em storyboard.'),
  def('mr-som', 'Som.'),
  def('mr-leitor', 'Leitor.'),
  def('arb', 'Trabalha no arb.'),
];

const team = (teams, id) => teams.find((item) => item.id === id);
const find = (nodes, name) => {
  for (const node of nodes) {
    if (node.name === name) return node;
    const below = find(node.reports, name);
    if (below) return below;
  }
  return null;
};
const names = (nodes) => nodes.map((node) => node.name).sort();

test('groups agents by name prefix and leaves loose ones apart', () => {
  const { teams } = buildTeams(AGENTS);
  assert.deepEqual(teams.map((item) => item.id), ['ft', 'mr', 'rf', '']);
  assert.deepEqual(names(team(teams, '').roots), ['arb']);
});

test('a lead reports to the chief and keeps the agents its description names', () => {
  const { teams } = buildTeams(AGENTS);
  const ft = team(teams, 'ft');
  assert.deepEqual(names(ft.roots), ['ft-diretor']);
  assert.deepEqual(names(find(ft.roots, 'ft-diretor').reports), ['ft-critico', 'ft-lider-design']);
  assert.deepEqual(names(find(ft.roots, 'ft-lider-design').reports), ['ft-designer-marca', 'ft-designer-produto']);
});

test('a president leads the agents of its own sector', () => {
  const { teams } = buildTeams(AGENTS);
  const rf = team(teams, 'rf');
  assert.deepEqual(names(rf.roots), ['rf-gerente']);
  assert.deepEqual(names(find(rf.roots, 'rf-conselho-presidente').reports), ['rf-conselho-tecnico']);
  assert.equal(find(rf.roots, 'rf-produto').boss, 'rf-gerente');
});

test('a film director is not taken for a chief', () => {
  const mr = team(buildTeams(AGENTS).teams, 'mr');
  assert.equal(mr.hasChief, false);
  assert.equal(mr.roots.length, 3);
});

test('a chosen boss wins over the guess, and empty means no boss', () => {
  const { teams } = buildTeams(AGENTS, { 'mr-som': 'mr-diretor', 'ft-critico': '' });
  assert.deepEqual(names(find(team(teams, 'mr').roots, 'mr-diretor').reports), ['mr-som']);
  assert.deepEqual(names(team(teams, 'ft').roots), ['ft-critico', 'ft-diretor']);
});

test('a choice that points to a missing agent or closes a loop is ignored', () => {
  const { teams } = buildTeams(AGENTS, { 'ft-critico': 'nobody', 'ft-diretor': 'ft-designer-marca' });
  const ft = team(teams, 'ft');
  assert.equal(find(ft.roots, 'ft-critico').boss, 'ft-diretor');
  assert.equal(ft.roots.length, 1);
});

const withFolders = async (run) => {
  const root = mkdtempSync(join(tmpdir(), 'wd-team-'));
  const write = (dir, name, description) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\ndescription: ${description}\nmodel: haiku\n---\nbody\n`);
  };
  try {
    const home = join(root, 'home');
    const project = join(root, 'work', 'app');
    write(join(home, 'agents'), 'revisor', 'user copy');
    write(join(root, 'work', '.claude', 'agents'), 'revisor', 'project copy');
    write(join(root, 'work', '.claude', 'agents'), 'arb', 'project only');
    await run({ root, home, project });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test('reads the user agents and those of every folder above a project; the nearest wins', async () => {
  await withFolders(async ({ home, project }) => {
    const found = await collectDefinitions(home, [project]);
    assert.deepEqual(found.map((item) => item.name).sort(), ['arb', 'revisor']);
    assert.equal(found.find((item) => item.name === 'revisor').description, 'project copy');
  });
});

test('saves a chosen boss, refuses a loop and keeps file paths off the answer', async () => {
  await withFolders(async ({ root, home, project }) => {
    const options = { home, folders: async () => [project], file: join(root, 'team.json') };
    const service = createTeamService(options);
    await service.setBoss('arb', 'revisor');
    const again = await createTeamService(options).snapshot();
    assert.equal(find(again.teams.flatMap((item) => item.roots), 'arb').boss, 'revisor');
    assert.ok(!JSON.stringify(again).includes('.md'));
    await assert.rejects(service.setBoss('revisor', 'arb'), /loop/);
    await assert.rejects(service.setBoss('ghost', 'arb'), /not found/);
    await service.setBoss('arb', null);
    assert.equal(find((await service.snapshot()).teams.flatMap((item) => item.roots), 'arb').boss, '');
  });
});
