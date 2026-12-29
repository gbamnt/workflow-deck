// Pure navigation, shortcut, origin-filter and simple-list helpers.

export const DEFAULT_NOW_MODE = 'list';
export const MINE_ORIGINS = ['all', 'ai', 'script'];
export const ALL_ORIGINS = ['all', 'ai', 'script', 'app', 'windows'];

const PERSONAL_ORIGINS = new Set(['ai', 'script']);
const SCREEN_SHORTCUTS = { 1: '#companies', 2: '#chat', 3: '#agents', 4: '#team', 5: '#flows' };
const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const FINISHED_ACTIVITIES = new Set(['done', 'idle', 'scheduled']);
const WAITING_ACTIVITIES = new Set(['waiting', 'asking']);

/** Maps a location hash (including legacy hashes) to the active top screen and view. */
export function parseRoute(hash = '') {
  const clean = String(hash ?? '').replace(/^#/, '').toLowerCase();
  if (clean === 'agents' || clean === 'now') {
    return { screen: 'now', view: 'agents', routineTab: null };
  }
  if (clean === 'network') {
    // A team is the detail of a project on the start page, not a place of its own.
    return { screen: 'companies', view: 'network', routineTab: null };
  }
  if (clean === 'team') {
    return { screen: 'team', view: 'team', routineTab: null };
  }
  if (clean === 'flows' || clean === 'routines') {
    return { screen: 'routines', view: 'flows', routineTab: 'flows' };
  }
  if (clean === 'tasks') {
    return { screen: 'routines', view: 'tasks', routineTab: 'tasks' };
  }
  if (clean === 'chat') {
    return { screen: 'chat', view: 'chat', routineTab: null };
  }
  return { screen: 'companies', view: 'companies', routineTab: null };
}

/** Returns the target hash for keys 1 to 5, or null when typing or using modifier keys. */
export function shortcutHash(key, options = {}) {
  const { activeTag = '', isContentEditable = false, ctrlKey = false, metaKey = false, altKey = false } = options;
  if (ctrlKey || metaKey || altKey || isContentEditable) return null;
  if (TYPING_TAGS.has(String(activeTag).toUpperCase())) return null;
  return SCREEN_SHORTCUTS[key] ?? null;
}

/** Parses the new localStorage flag for showing installed programs and Windows tasks. */
export function parseShowOthers(value) {
  return value === 'true';
}

/** Origin tabs shown in PC schedule depending on whether installed/system tasks are revealed. */
export function visibleOrigins(showOthers) {
  return showOthers ? [...ALL_ORIGINS] : [...MINE_ORIGINS];
}

/** Clamps a stored origin filter to what is currently visible. */
export function normalizeOrigin(origin, showOthers) {
  const allowed = visibleOrigins(showOthers);
  return allowed.includes(origin) ? origin : 'all';
}

/** Filters PC schedule workflows by origin without mutating the input array. */
export function filterWorkflowsByOrigin(workflows, { origin = 'all', showOthers = false } = {}) {
  const pool = showOthers
    ? [...workflows]
    : workflows.filter((workflow) => PERSONAL_ORIGINS.has(workflow.origin?.type));
  const selected = normalizeOrigin(origin, showOthers);
  return selected === 'all' ? pool : pool.filter((workflow) => workflow.origin?.type === selected);
}

/** Validates the Agora view mode ("list" by default, or "map"). */
export function normalizeNowMode(value) {
  return value === 'map' ? 'map' : DEFAULT_NOW_MODE;
}

function activityRank(activity) {
  if (!FINISHED_ACTIVITIES.has(activity) && !WAITING_ACTIVITIES.has(activity)) return 0;
  if (WAITING_ACTIVITIES.has(activity)) return 1;
  if (activity === 'scheduled') return 2;
  return 3;
}

/** A team agent's session is titled by the prompt it was sent; its own name says more. */
function sessionName(title) {
  const match = /^You are "([^"]+)", one agent in a team/.exec(title ?? '');
  return match ? `${match[1]} (time)` : title;
}

/** Returns a sorted copy of Agora items ready for the simple list view. */
export function prepareNowList(items, { activeOnly = false } = {}) {
  const filtered = activeOnly
    ? items.filter((item) => !FINISHED_ACTIVITIES.has(item.activity))
    : [...items];

  return filtered
    .map((item) => {
      const isTask = item.kind === 'task';
      const name = isTask ? (item.workflow?.name || item.id) : (sessionName(item.title) || item.type || item.id);
      const role = !isTask && item.type && item.type !== name ? item.type : '';
      return {
        id: item.id,
        kind: item.kind ?? 'session',
        project: item.project || '—',
        name,
        role,
        activity: item.activity || 'idle',
        target: isTask ? '' : (item.target || ''),
        workflow: item.workflow ?? null,
        startedAt: item.startedAt ?? null,
        lastAt: item.lastAt ?? null,
      };
    })
    .sort((a, b) => activityRank(a.activity) - activityRank(b.activity)
      || a.project.localeCompare(b.project)
      || a.name.localeCompare(b.name));
}
