import { computeNext, toDateString } from '../schedule.js';
import { ConflictError, NotFoundError } from '../errors.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CODE_STOPPED_BY_USER = 267014;
const DEMO_ORIGINS = {
  'Daily video render': ['ai', 'launch-video'],
  'Telegram bot': ['ai', 'launch-video'],
  'Social queue publisher': ['ai', 'launch-video'],
  'AI news radar': ['ai', 'review-plugin'],
  'Weekly analytics report': ['ai', 'review-plugin'],
  'Thumbnail batch': ['ai', 'launch-video'],
  'Nightly backup': ['script', 'backup'],
  'Cloud sync': ['app', 'CloudDrive'],
  'Health check ping': ['script', 'shop-api'],
  'Log cleanup': ['windows', 'Windows'],
};

const DEMO_FOLDERS = { 'launch-video': '/demo/launch-video', 'review-plugin': '/demo/review-plugin', backup: '/demo/backup', 'shop-api': '/demo/shop-api' };

export function createDemoAdapter({ now = () => new Date(), tickMs = SECOND } = {}) {
  const tasks = new Map();
  const ago = (minutes) => new Date(now().getTime() - minutes * MINUTE);
  const dateInDays = (days) => {
    const d = now();
    d.setDate(d.getDate() + days);
    return toDateString(d);
  };

  function recompute(task) {
    const upcoming = task.triggers
      .filter((trigger) => trigger.enabled && trigger.editable)
      .map((trigger) => computeNext(trigger, now()))
      .filter(Boolean);
    task.nextAt = upcoming.length ? new Date(Math.min(...upcoming.map((d) => d.getTime()))) : null;
  }

  function seed(def) {
    const startedAt = def.runningForSec === undefined ? null : new Date(now().getTime() - def.runningForSec * SECOND);
    const task = {
      id: `\\Demo\\${def.name}`,
      name: def.name,
      folder: def.folder,
      description: def.description,
      actions: def.actions.map((action) => ({ workdir: DEMO_FOLDERS[DEMO_ORIGINS[def.name]?.[1]] ?? '', ...action })),
      enabled: def.enabled ?? true,
      triggers: def.triggers.map((trigger) => ({ enabled: true, editable: trigger.kind !== 'logon', ...trigger })),
      durationSec: def.durationSec ?? null,
      failRate: def.failRate ?? 0.05,
      running: startedAt
        ? { startedAt, endsAt: def.durationSec ? new Date(startedAt.getTime() + def.durationSec * SECOND) : null }
        : null,
      lastRun: def.lastRun ? { at: ago(def.lastRun.minutesAgo), code: def.lastRun.code } : null,
      nextAt: null,
    };
    recompute(task);
    tasks.set(task.id, task);
  }

  seed({
    name: 'Daily video render', folder: '\\Demo\\Studio', durationSec: 240, runningForSec: 95,
    description: 'Renders the next episode from the approved storyboard and queues it for review.',
    actions: [{ command: 'python', args: 'render.py --episode next --quality high' }],
    triggers: [{ kind: 'daily', time: '09:00', daysInterval: 1 }],
    lastRun: { minutesAgo: 1440, code: 0 },
  });
  seed({
    name: 'Telegram bot', folder: '\\Demo\\Studio', durationSec: null, runningForSec: 3 * 3600,
    description: 'Long-running bot that answers approval requests from the team chat.',
    actions: [{ command: 'node', args: 'bot/index.js' }],
    triggers: [{ kind: 'logon', time: null }],
    lastRun: { minutesAgo: 180, code: 0 },
  });
  seed({
    name: 'Social queue publisher', folder: '\\Demo\\Studio', durationSec: 20,
    description: 'Publishes the next approved post to every connected network.',
    actions: [{ command: 'node', args: 'publish/run.js --queue approved' }],
    triggers: [{ kind: 'interval', time: '08:00', everyMinutes: 30 }],
    lastRun: { minutesAgo: 12, code: 0 },
  });
  seed({
    name: 'AI news radar', folder: '\\Demo\\Research', durationSec: 90,
    description: 'Scans sources for new releases and writes the morning briefing.',
    actions: [{ command: 'python', args: 'radar.py --sources all' }],
    triggers: [{ kind: 'daily', time: '06:00', daysInterval: 1 }],
    lastRun: { minutesAgo: 600, code: 0 },
  });
  seed({
    name: 'Weekly analytics report', folder: '\\Demo\\Research', durationSec: 45,
    description: 'Compiles views, retention and follower growth into a single PDF.',
    actions: [{ command: 'python', args: 'reports/weekly.py' }],
    triggers: [{ kind: 'weekly', time: '08:30', daysOfWeek: ['Mon', 'Thu'] }],
    lastRun: { minutesAgo: 4300, code: 0 },
  });
  seed({
    name: 'Thumbnail batch', folder: '\\Demo\\Studio', durationSec: 60,
    description: 'One-off job: regenerates thumbnails for the back catalogue.',
    actions: [{ command: 'python', args: 'thumbs.py --all' }],
    triggers: [{ kind: 'once', date: dateInDays(1), time: '14:00' }],
  });
  seed({
    name: 'Nightly backup', folder: '\\Demo\\System', durationSec: 300,
    description: 'Incremental backup of projects and databases to external storage.',
    actions: [{ command: 'robocopy', args: 'D:\\Projects E:\\Backup /MIR /R:2' }],
    triggers: [{ kind: 'daily', time: '02:00', daysInterval: 1 }],
    lastRun: { minutesAgo: 900, code: 0 },
  });
  seed({
    name: 'Cloud sync', folder: '\\Demo\\System', durationSec: 25, failRate: 0.3,
    description: 'Pushes finished assets to cloud storage.',
    actions: [{ command: 'rclone', args: 'sync ./out remote:assets' }],
    triggers: [{ kind: 'interval', time: '00:00', everyMinutes: 15 }],
    lastRun: { minutesAgo: 4, code: 1 },
  });
  seed({
    name: 'Health check ping', folder: '\\Demo\\System', durationSec: 6, failRate: 0,
    description: 'Pings every service every two minutes. Watch this one run live.',
    actions: [{ command: 'curl', args: '-fsS https://example.com/health' }],
    triggers: [{ kind: 'interval', time: '00:00', everyMinutes: 2 }],
    lastRun: { minutesAgo: 1, code: 0 },
  });
  seed({
    name: 'Log cleanup', folder: '\\Demo\\System', durationSec: 15, enabled: false,
    description: 'Deletes logs older than 30 days. Disabled until the retention policy is approved.',
    actions: [{ command: 'powershell', args: '-File cleanup-logs.ps1' }],
    triggers: [{ kind: 'weekly', time: '03:00', daysOfWeek: ['Sun'] }],
    lastRun: { minutesAgo: 20000, code: 0 },
  });

  function start(task) {
    const started = now();
    const duration = task.durationSec ? task.durationSec * SECOND * (0.8 + Math.random() * 0.4) : null;
    task.running = { startedAt: started, endsAt: duration ? new Date(started.getTime() + duration) : null };
    recompute(task);
  }

  function finish(task, code) {
    task.lastRun = { at: task.running.startedAt, code };
    task.running = null;
    recompute(task);
  }

  function tick() {
    const current = now();
    for (const task of tasks.values()) {
      if (task.running?.endsAt && current >= task.running.endsAt) {
        finish(task, Math.random() < task.failRate ? 1 : 0);
      }
      if (!task.running && task.enabled && task.nextAt && current >= task.nextAt) start(task);
    }
  }

  const timer = tickMs > 0 ? setInterval(tick, tickMs) : null;
  timer?.unref();

  function toWorkflow(task) {
    let status = 'ready';
    if (task.running) status = 'running';
    else if (!task.enabled) status = 'disabled';
    else if (task.nextAt) status = 'scheduled';
    return {
      id: task.id,
      name: task.name,
      folder: task.folder,
      description: task.description,
      status,
      enabled: task.enabled,
      readOnly: false,
      startedAt: task.running ? task.running.startedAt.toISOString() : null,
      nextRun: task.enabled && task.nextAt ? task.nextAt.toISOString() : null,
      lastRun: task.lastRun
        ? { at: task.lastRun.at.toISOString(), code: task.lastRun.code, ok: task.lastRun.code === 0 }
        : null,
      triggers: task.triggers.map((trigger, index) => ({ ...trigger, index })),
      actions: task.actions.map((action) => ({ ...action })),
    };
  }

  const need = (id) => {
    const task = tasks.get(id);
    if (!task) throw new NotFoundError('Workflow not found', 'workflow_not_found');
    return task;
  };

  return {
    id: 'demo',
    label: 'Demo data',
    demo: true,
    tick,
    async list() {
      return [...tasks.values()].map(toWorkflow).map((workflow) => {
        const [type, label] = DEMO_ORIGINS[workflow.name] ?? ['script', ''];
        return { ...workflow, origin: { type, label } };
      });
    },
    async run(id) {
      const task = need(id);
      if (task.running) throw new ConflictError('Already running', 'workflow_already_running');
      start(task);
    },
    async stop(id) {
      const task = need(id);
      if (!task.running) throw new ConflictError('Not running', 'workflow_not_running');
      finish(task, CODE_STOPPED_BY_USER);
    },
    async setEnabled(id, enabled) {
      const task = need(id);
      task.enabled = enabled;
      recompute(task);
    },
    async setTrigger(id, index, spec) {
      const task = need(id);
      if (spec === null) {
        if (index < 0 || index >= task.triggers.length) throw new NotFoundError('Trigger not found', 'trigger_not_found');
        task.triggers.splice(index, 1);
      } else if (index >= 0 && index < task.triggers.length) {
        task.triggers[index] = { enabled: true, editable: true, ...spec };
      } else if (index === task.triggers.length) {
        task.triggers.push({ enabled: true, editable: true, ...spec });
      } else {
        throw new NotFoundError('Trigger not found', 'trigger_not_found');
      }
      recompute(task);
    },
    async setAction(id, index, action) {
      const task = need(id);
      if (!task.actions[index]) throw new NotFoundError('Command not found', 'command_not_found');
      task.actions[index] = { ...action };
    },
    close() {
      if (timer) clearInterval(timer);
    },
  };
}
