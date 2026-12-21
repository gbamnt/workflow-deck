// The workflows tab: every workflow of agents as a card with its pipeline drawn out, who feeds whom,
// where the last run stands, and the controls to run, stop, edit and remove it.
import { h, icon } from './dom.js';
import { t, relativeTime, absoluteTime, describeTrigger, elapsed } from './i18n.js';

const NODE_W = 168;
const NODE_H = 46;
const GAP_X = 52;
const GAP_Y = 12;
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Column = how many steps lie between it and the start; row = its place among the steps of that column. */
export function layoutSteps(steps) {
  const depth = new Map();
  for (const step of steps) depth.set(step.id, 1 + Math.max(-1, ...step.after.map((id) => depth.get(id) ?? 0)));
  const rows = new Map();
  const nodes = steps.map((step) => {
    const column = depth.get(step.id);
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return { step, x: column * (NODE_W + GAP_X), y: row * (NODE_H + GAP_Y) };
  });
  return {
    nodes,
    width: (Math.max(...depth.values()) + 1) * (NODE_W + GAP_X) - GAP_X,
    height: Math.max(...rows.values()) * (NODE_H + GAP_Y) - GAP_Y,
  };
}

function edgePath(from, to) {
  const startX = from.x + NODE_W;
  const startY = from.y + NODE_H / 2;
  const endX = to.x;
  const endY = to.y + NODE_H / 2;
  const bend = (endX - startX) / 2;
  return `M${startX} ${startY} C${startX + bend} ${startY} ${endX - bend} ${endY} ${endX} ${endY}`;
}

export function pipeline(flow, run, onStep) {
  const steps = run?.steps ?? flow.steps;
  const { nodes, width, height } = layoutSteps(steps);
  const byId = new Map(nodes.map((node) => [node.step.id, node]));
  const lines = document.createElementNS(SVG_NS, 'svg');
  lines.setAttribute('width', String(width));
  lines.setAttribute('height', String(height));
  lines.setAttribute('aria-hidden', 'true');
  lines.classList.add('pipe-lines');
  for (const { step } of nodes) {
    for (const id of step.after) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', edgePath(byId.get(id), byId.get(step.id)));
      path.dataset.state = byId.get(id).step.status ?? 'idle';
      lines.append(path);
    }
  }
  const boxes = nodes.map(({ step, x, y }, index) => h('button', {
    type: 'button',
    class: 'pipe-node',
    dataset: { status: step.status ?? 'idle' },
    title: step.after.length ? t('flowReceives', { from: step.after.map((id) => byId.get(id).step.label || byId.get(id).step.agent).join(', ') }) : t('flowStarts'),
    onClick: () => onStep(step),
  }, h('b', {}, `${index + 1}`), h('span', {}, h('strong', {}, step.label || step.agent), h('small', {}, step.label ? step.agent : t(`stepState_${step.status ?? 'idle'}`)))));
  // The page's security policy forbids style attributes, so sizes are set through the style object.
  nodes.forEach(({ x, y }, index) => Object.assign(boxes[index].style, { left: `${x}px`, top: `${y}px`, width: `${NODE_W}px`, height: `${NODE_H}px` }));
  const canvas = h('div', { class: 'pipe' }, lines, boxes);
  Object.assign(canvas.style, { width: `${width}px`, height: `${height}px` });
  return h('div', { class: 'pipe-scroll' }, canvas);
}

export function createFlowsView({ root, api, onEdit, onDetail, onError, confirm }) {
  let snapshot = { available: true, flows: [], runs: [] };
  let signature = '';

  const latest = (flow) => snapshot.runs.find((run) => run.flowId === flow.id) ?? null;

  async function act(work) {
    try {
      await work();
    } catch (error) {
      onError(error);
    }
  }

  function statusOf(flow, run) {
    if (run?.status === 'running') return ['running', t('run_running')];
    if (!flow.enabled) return ['disabled', t('pill_disabled')];
    if (!run) return ['ready', t('flowNeverRun')];
    return [run.status, t(`run_${run.status}`)];
  }

  function history(flow) {
    const past = snapshot.runs.filter((run) => run.flowId === flow.id).slice(0, 5);
    if (!past.length) return null;
    return h('ul', { class: 'flow-history' }, past.map((run) => h('li', {},
      h('button', { type: 'button', class: 'btn ghost', onClick: () => onDetail(run.id) },
        h('span', { class: `dot ${run.status}` }),
        h('span', {}, absoluteTime(run.startedAt)),
        h('small', { class: 'muted' }, `${t(run.trigger === 'schedule' ? 'flowBySchedule' : 'flowByHand')}${run.costUsd ? ` · US$ ${run.costUsd.toFixed(2)}` : ''}`),
        h('b', {}, t(`run_${run.status}`))))));
  }

  function card(flow) {
    const run = latest(flow);
    const running = run?.status === 'running';
    const [state, label] = statusOf(flow, run);
    const schedule = flow.triggers.length ? flow.triggers.map(describeTrigger).join(' · ') : t('flowManualOnly');
    return h('article', { class: `flow-card ${state}` },
      h('header', {},
        h('div', {},
          h('h3', {}, flow.name),
          h('small', { class: 'muted', title: flow.folder }, flow.folder)),
        h('span', { class: `pill ${state === 'running' ? 'running' : state === 'disabled' ? 'disabled' : 'ready'}` }, label),
        h('button', {
          type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(flow.enabled),
          'aria-label': `${t(flow.enabled ? 'disable' : 'enable')}: ${flow.name}`, title: t('flowScheduleSwitch'),
          onClick: () => act(() => api.save(flow.id, { ...flow, enabled: !flow.enabled })),
        })),
      pipeline(flow, run, () => (run ? onDetail(run.id) : onEdit(flow))),
      h('dl', { class: 'flow-facts' },
        h('dt', {}, t('flowSchedule')), h('dd', {}, schedule),
        h('dt', {}, t('flowNext')), h('dd', {}, flow.nextRun ? [absoluteTime(flow.nextRun), ' ', h('small', { class: 'muted' }, relativeTime(flow.nextRun))] : '—'),
        h('dt', {}, t('flowLast')), h('dd', {}, run
          ? running
            ? [t('runningFor'), ' ', h('span', { dataset: { elapsed: run.startedAt } }, elapsed(run.startedAt))]
            : [absoluteTime(run.endedAt ?? run.startedAt), ' · ', t(`run_${run.status}`)]
          : '—')),
      h('div', { class: 'row-actions' },
        running
          ? h('button', { type: 'button', class: 'btn danger', onClick: () => act(() => api.stop(flow.id)) }, icon('stop'), t('stop'))
          : h('button', { type: 'button', class: 'btn primary', disabled: !snapshot.available, onClick: () => act(() => api.run(flow.id)) }, icon('play'), t('run')),
        run ? h('button', { type: 'button', class: 'btn', onClick: () => onDetail(run.id) }, t('flowDetails')) : null,
        h('button', { type: 'button', class: 'btn', onClick: () => onEdit(flow) }, icon('edit'), t('edit')),
        h('button', {
          type: 'button', class: 'btn ghost square', title: t('remove'), 'aria-label': `${t('remove')}: ${flow.name}`, disabled: running,
          onClick: () => act(async () => { if (await confirm(t('flowConfirmRemove', { name: flow.name }))) await api.remove(flow.id); }),
        }, icon('trash'))),
      history(flow));
  }

  function render(force = false) {
    const next = JSON.stringify([snapshot, t('flowNew')]);
    if (!force && next === signature) return;
    signature = next;
    const list = root.querySelector('#flow-list');
    root.querySelector('#flow-unavailable').hidden = snapshot.available;
    list.replaceChildren(...(snapshot.flows.length
      ? snapshot.flows.map(card)
      : [h('div', { class: 'flow-empty' },
        h('h3', {}, t('flowEmptyTitle')),
        h('p', { class: 'muted' }, t('flowEmptyText')),
        h('button', { type: 'button', class: 'btn primary', onClick: () => onEdit(null) }, icon('plus'), t('flowNew')))]));
  }

  root.querySelector('#flow-new').addEventListener('click', () => onEdit(null));

  return {
    update(next) {
      snapshot = next;
      render();
    },
    render: () => render(true),
    flowOf: (id) => snapshot.flows.find((flow) => flow.id === id) ?? null,
  };
}
