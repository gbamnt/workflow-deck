// One region per project. Inside it, a left-to-right tree: you, each session, then whoever it delegated to.

export const CARD_WIDTH = 272;
export const CARD_HEIGHT = 262;
export const TASK_HEIGHT = 176;
export const YOU_SIZE = 56;
export const HEADER_HEIGHT = 108;
const COLUMN_GAP = 62;
const ROW_GAP = 18;
const PADDING = 26;
const PROJECT_GAP = 44;
const MIN_PROJECT_WIDTH = 520;

const RESTING = new Set(['done', 'idle', 'scheduled']);
const TASK_COLUMNS = 3;
const AWAITING = new Set(['waiting', 'asking']);

// The same folder may come written with either kind of slash.
export const projectKey = (agent) => String(agent.projectDir || agent.project || '—').replace(/\\/g, '/').toLowerCase();

/** working: spending right now. waiting: stopped until you answer. scheduled: will start on its own. parked: nothing going on. */
export function projectStatus(agents) {
  if (agents.some((agent) => !RESTING.has(agent.activity) && !AWAITING.has(agent.activity))) return 'working';
  if (agents.some((agent) => AWAITING.has(agent.activity))) return 'waiting';
  return agents.some((agent) => agent.activity === 'scheduled') ? 'scheduled' : 'parked';
}

const rank = (agent) => (RESTING.has(agent.activity) ? 2 : AWAITING.has(agent.activity) ? 1 : 0);
const byRank = (list) => [...list].sort((a, b) => rank(a) - rank(b));

function childrenOf(agents) {
  const ids = new Set(agents.map((agent) => agent.id));
  const children = new Map();
  for (const agent of agents) {
    const parent = agent.parentId && ids.has(agent.parentId) ? agent.parentId : 'you';
    children.set(parent, [...(children.get(parent) ?? []), agent]);
  }
  return children;
}

/** Finished subagents are folded away, unless something below them is still going. */
function visibleAgents(agents) {
  const children = childrenOf(agents);
  const keep = new Set();
  const visited = new Set();
  const walk = (agent) => {
    if (visited.has(agent.id)) return keep.has(agent.id);
    visited.add(agent.id);
    const below = (children.get(agent.id) ?? []).map(walk).some(Boolean);
    if (below || agent.kind !== 'subagent' || agent.activity !== 'done') keep.add(agent.id);
    return keep.has(agent.id);
  };
  for (const root of children.get('you') ?? []) walk(root);
  return agents.filter((agent) => keep.has(agent.id));
}

/** Scheduled workflows sit in a grid under the agents: nobody asked for them, the clock does. */
function placeTasks(tasks, top) {
  const columns = Math.min(TASK_COLUMNS, tasks.length);
  return tasks.map((task, index) => ({
    id: task.id,
    x: PADDING + (index % columns) * (CARD_WIDTH + ROW_GAP),
    y: top + Math.floor(index / columns) * (TASK_HEIGHT + ROW_GAP),
    width: CARD_WIDTH,
    height: TASK_HEIGHT,
  }));
}

function layoutTree(agents, tasks) {
  const children = childrenOf(agents);
  const nodes = [];
  const edges = [];
  const visited = new Set();
  const left = PADDING + YOU_SIZE + COLUMN_GAP;
  let cursor = HEADER_HEIGHT;

  /** Returns the vertical centre of the subtree root. A parent sits level with its first child. */
  function place(agent, depth) {
    visited.add(agent.id);
    const centres = byRank(children.get(agent.id) ?? []).filter((child) => !visited.has(child.id)).map((child) => {
      edges.push({ from: agent.id, to: child.id, returning: child.activity === 'done', active: !RESTING.has(child.activity) });
      return place(child, depth + 1);
    });
    let y;
    if (centres.length) {
      y = centres[0] - CARD_HEIGHT / 2;
    } else {
      y = cursor;
      cursor += CARD_HEIGHT + ROW_GAP;
    }
    nodes.push({ id: agent.id, x: left + depth * (CARD_WIDTH + COLUMN_GAP), y, width: CARD_WIDTH, height: CARD_HEIGHT });
    return y + CARD_HEIGHT / 2;
  }

  const centres = byRank(children.get('you') ?? []).map((root) => {
    edges.push({ from: 'you', to: root.id, returning: rank(root) > 0, active: rank(root) === 0 });
    return place(root, 0);
  });
  // Beside the first session, where the eye starts.
  if (centres.length) nodes.unshift({ id: 'you', x: PADDING, y: centres[0] - YOU_SIZE / 2, width: YOU_SIZE, height: YOU_SIZE });
  if (tasks.length) nodes.push(...placeTasks(tasks, cursor));

  return {
    nodes,
    edges,
    width: Math.max(MIN_PROJECT_WIDTH, ...nodes.map((node) => node.x + node.width + PADDING)),
    height: Math.max(...nodes.map((node) => node.y + node.height)) + PADDING,
  };
}

function groupByProject(agents) {
  const groups = new Map();
  for (const agent of agents) {
    const key = projectKey(agent);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(agent);
  }
  return groups;
}

function shelves(projects, limit) {
  let x = 0;
  let y = 0;
  let shelf = 0;
  return projects.map((project) => {
    if (x && x + project.width > limit) {
      x = 0;
      y += shelf + PROJECT_GAP;
      shelf = 0;
    }
    const placed = { ...project, x, y };
    x += project.width + PROJECT_GAP;
    shelf = Math.max(shelf, project.height);
    return placed;
  });
}

const bounds = (placed) => ({
  width: Math.max(...placed.map((project) => project.x + project.width)),
  height: Math.max(...placed.map((project) => project.y + project.height)),
});

/** Tries every sensible row width and keeps the one that can be shown largest on a screen of this shape. */
function pack(projects, ratio) {
  const widths = projects.map((project) => project.width);
  const limits = widths.flatMap((_, from) => {
    let sum = -PROJECT_GAP;
    return widths.slice(from).map((width) => (sum += width + PROJECT_GAP));
  });
  let best = null;
  for (const limit of new Set(limits)) {
    const placed = shelves(projects, Math.max(limit, ...widths));
    const { width, height } = bounds(placed);
    const zoom = Math.min(ratio / width, 1 / height);
    if (!best || zoom > best.zoom) best = { placed, width, height, zoom };
  }
  return best;
}

const ORDER = { working: 0, waiting: 1, scheduled: 2, parked: 3 };

export function layoutBoard(agents, { expanded = new Set(), ratio = 1.6 } = {}) {
  if (!agents.length) return { projects: [], width: 0, height: 0 };

  const projects = [...groupByProject(agents)].map(([key, everyone]) => {
    const members = everyone.filter((item) => item.kind !== 'task');
    const tasks = everyone.filter((item) => item.kind === 'task');
    const folded = visibleAgents(members);
    const list = expanded.has(key) || !folded.length ? members : folded;
    const count = (status) => members.filter((agent) => projectStatus([agent]) === status).length;
    return {
      key,
      name: everyone.find((agent) => agent.project)?.project ?? '—',
      about: everyone.find((agent) => agent.projectAbout)?.projectAbout ?? '',
      status: projectStatus(everyone),
      counts: { working: count('working'), waiting: count('waiting'), parked: count('parked'), scheduled: tasks.length },
      finished: members.length - folded.length,
      ...layoutTree(list, tasks),
    };
  }).sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name));

  const { placed, width, height } = pack(projects, ratio);
  return { projects: placed, width, height };
}

/** Curve between two nodes. A returning edge is drawn from the child back to the parent. */
export function edgePath(from, to, returning) {
  const start = { x: from.x + from.width, y: from.y + from.height / 2 };
  const end = { x: to.x, y: to.y + to.height / 2 };
  const bend = (end.x - start.x) / 2;
  return returning
    ? `M${end.x} ${end.y} C${end.x - bend} ${end.y} ${start.x + bend} ${start.y} ${start.x + 2} ${start.y}`
    : `M${start.x} ${start.y} C${start.x + bend} ${start.y} ${end.x - bend} ${end.y} ${end.x - 2} ${end.y}`;
}
