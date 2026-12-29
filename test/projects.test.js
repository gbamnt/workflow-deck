import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectService, scopeInstructions } from '../server/projects/service.js';
import { createNetworkService } from '../server/network/service.js';
import { createChatService } from '../server/chat/service.js';
import { createChatStore } from '../server/chat/store.js';

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'wd-proj-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = Object.fromEntries(['app', 'site', 'other'].map((name) => [name, join(root, name)]));
  for (const path of Object.values(paths)) mkdirSync(join(path, 'src'), { recursive: true });
  const projects = createProjectService({ store: createChatStore(), home: root });
  return { root, ...paths, projects };
}

/** Records what would be started and leaves every run going. */
function idleRunner() {
  const starts = [];
  return {
    starts,
    subscribe: () => () => {},
    list: () => [],
    async start(request, options) { starts.push({ request, options }); return { id: `r${starts.length}` }; },
    stop() {},
  };
}

test('a project keeps its folders and refuses the ones that make no sense', (t) => {
  const { root, app, site, projects } = sandbox(t);
  const project = projects.create({ name: 'Loja', folders: [app, site, app] });
  assert.equal(project.folders.length, 2);
  assert.throws(() => projects.create({ name: '', folders: [app] }), (e) => e.code === 'project_name_required');
  assert.throws(() => projects.create({ name: 'x', folders: [] }), (e) => e.code === 'project_folders_required');
  for (const bad of [root, join(root, 'missing'), '\\\\server\\share']) {
    assert.throws(() => projects.create({ name: 'x', folders: [bad] }), (e) => e.code === 'project_folder_invalid', bad);
  }
});

test('only folders of the project are accepted for its chats', (t) => {
  const { app, site, other, projects } = sandbox(t);
  const { id } = projects.create({ name: 'Loja', folders: [app, site] });
  assert.equal(projects.folderFor(id, ''), projects.get(id).folders[0]);
  assert.ok(projects.folderFor(id, join(site, 'src')));
  for (const bad of [other, join(app, '..', 'other'), '\\\\server\\share']) {
    assert.throws(() => projects.folderFor(id, bad), (e) => e.code === 'project_folder_outside', bad);
  }
  const scope = projects.scope(id, projects.folderFor(id, app));
  assert.equal(scope.extra.length, 1);
  assert.match(scopeInstructions(scope), /project "Loja"/);
});

test('a team of a project stays in its folders and each run carries the project', async (t) => {
  const { app, other, projects } = sandbox(t);
  const { id: projectId } = projects.create({ name: 'Loja', folders: [app] });
  const runner = idleRunner();
  const net = createNetworkService({ store: createChatStore(), runner, projects });
  const nodes = [{ name: 'ana', provider: 'claude' }];
  assert.throws(() => net.create({ projectId, folder: other, nodes }), (e) => e.code === 'project_folder_outside');
  const network = net.create({ projectId, nodes });
  assert.throws(() => net.update(network.id, { folder: other }), (e) => e.code === 'project_folder_outside');
  await net.send(network.id, { to: 'ana', text: 'go' });
  assert.equal(runner.starts[0].options.internal.scope.name, 'Loja');
  assert.equal(net.list().networks[0].projectId, projectId);
});

test('a chat of a project cannot be moved outside it, and stops if the project is deleted', async (t) => {
  const { app, other, projects } = sandbox(t);
  const { id: projectId } = projects.create({ name: 'Loja', folders: [app] });
  const runner = idleRunner();
  const chat = createChatService({ store: createChatStore(), runner, projects });
  assert.throws(() => chat.create({ projectId, folder: other }), (e) => e.code === 'project_folder_outside');
  const conversation = chat.create({ projectId });
  assert.equal(conversation.projectId, projectId);
  assert.throws(() => chat.update(conversation.id, { folder: other }), (e) => e.code === 'project_folder_outside');
  await assert.rejects(chat.send(conversation.id, { prompt: 'hi', folder: other }), (e) => e.code === 'project_folder_outside');
  projects.remove(projectId);
  await assert.rejects(chat.send(conversation.id, { prompt: 'hi' }), (e) => e.code === 'project_not_found');
  assert.equal(runner.starts.length, 0);
});
