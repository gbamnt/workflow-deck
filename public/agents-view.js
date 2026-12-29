// The agents board: a region per project, a card per agent, arrows for who asked whom.
// Cards are updated in place so their animations keep running.
import { lookOf } from './looks.js';
import { h, icon } from './dom.js';
import { t, elapsed, compactNumber, shortModel, describeSchedule, absoluteTime, relativeTime } from './i18n.js';
import { layoutBoard, projectKey, edgePath } from './agents-layout.js';
import { character, svg } from './character.js';
import { createCamera } from './camera.js';

const FINISHED = new Set(['done', 'idle', 'scheduled']);
// Below this zoom the card text is unreadable, so cards simplify and a click zooms in.
const FAR_SCALE = 0.6;
const PROVIDERS = { codex: 'ChatGPT', gemini: 'Gemini' };

/** Active agents plus their ancestors, so no arrow is left hanging. */
function onlyActive(agents) {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const keep = new Set();
  for (const agent of agents.filter((a) => !FINISHED.has(a.activity))) {
    for (let node = agent; node && !keep.has(node.id); node = byId.get(node.parentId)) keep.add(node.id);
  }
  return agents.filter((agent) => keep.has(agent.id));
}

const runTime = (agent) => {
  if (!agent.startedAt) return null;
  const ended = FINISHED.has(agent.activity) ? agent.lastAt : undefined;
  return h('span', { dataset: ended ? {} : { elapsed: agent.startedAt } }, elapsed(agent.startedAt, ended));
};

const fact = (iconName, label, title) => h('span', { class: 'fact', title }, icon(iconName), label);

const names = (items) => items.map((item) => `${item.name} ×${item.count}`).join('\n');

function destination(agent, parentTitle) {
  if (agent.activity === 'done') return [t('returnedTo'), parentTitle];
  if (agent.activity === 'waiting') return [t('waitingFor'), t('you')];
  if (agent.activity === 'thinking') return [t('a_thinking'), ''];
  if (agent.activity === 'idle') return [t('a_idle'), ''];
  return [agent.tool, agent.target];
}

function cardBody(agent, parentTitle) {
  const [verb, target] = destination(agent, parentTitle);
  return [
    h('header', {},
      h('strong', { title: agent.title }, agent.title || agent.type),
      h('small', {}, agent.type, PROVIDERS[agent.provider] ? h('em', {}, PROVIDERS[agent.provider]) : null)),
    h('div', { class: 'stage' },
      h('div', { class: 'stage-figure' }),
      h('span', { class: 'activity-label' }, t(`a_${agent.activity}`))),
    h('div', { class: 'flow', title: `${t('from')} ${parentTitle}` },
      h('b', {}, `← ${t('from')}`), h('span', {}, parentTitle)),
    h('div', { class: 'flow to', title: `${verb} ${target}` },
      h('b', {}, `→ ${verb}`), h('span', {}, target)),
    h('footer', {},
      fact('cpu', shortModel(agent.model), t('model')),
      fact('wrench', String(agent.tools.reduce((sum, item) => sum + item.count, 0)), names(agent.tools) || t('tools')),
      agent.skills.length ? fact('spark', String(agent.skills.length), names(agent.skills)) : null,
      agent.mcps.length ? fact('plug', String(agent.mcps.length), names(agent.mcps)) : null,
      fact('token', compactNumber(agent.tokens.output), t('tokensOut')),
      h('span', { class: 'fact' }, icon('clock'), runTime(agent))),
  ];
}

/** A scheduled workflow: when it runs and how it went, instead of tools and tokens. */
function taskBody({ workflow }) {
  const last = workflow.lastRun;
  const result = !last ? t('never') : last.ok === true ? t('ok') : last.ok === false ? t('failed') : t('unknownResult');
  const state = workflow.status === 'running' ? 'pill_running' : workflow.enabled ? 'pill_scheduled' : 'pill_disabled';
  return [
    h('header', {},
      h('strong', { title: workflow.name }, workflow.name),
      h('small', {}, t(state), h('span', { class: `kind-badge ${workflow.origin?.type ?? 'script'}` }, t(`kind_${workflow.origin?.type ?? 'script'}`)))),
    h('div', { class: 'stage' }, h('div', { class: 'stage-figure' })),
    h('div', { class: 'flow to', title: describeSchedule(workflow.triggers) }, h('b', {}, t('colSchedule')), h('span', {}, describeSchedule(workflow.triggers))),
    h('footer', {},
      h('span', { class: 'fact' }, icon('clock'), workflow.nextRun
        ? h('span', { title: absoluteTime(workflow.nextRun), dataset: { rel: workflow.nextRun } }, relativeTime(workflow.nextRun))
        : '—'),
      h('span', { class: `fact ${last?.ok === false ? 'bad' : ''}` }, result)),
  ];
}

export function createAgentsView({ viewport, board, tools, empty, onOpen }) {
  const cards = new Map();
  const regions = new Map();
  const expanded = new Set();
  let agents = [];
  let layout = { projects: [], width: 0, height: 0 };
  let frameSignature = '';
  let activeOnly = false;
  // 'all' keeps everything on screen, a project key keeps that project framed, null leaves the camera alone.
  let framing = 'all';

  board.append(svg('svg', { class: 'defs', 'aria-hidden': 'true' },
    svg('defs', {}, svg('marker', { id: 'wd-arrow', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' },
      svg('path', { d: 'M0 0L10 5L0 10z' })))));

  const zoomLabel = h('output', { class: 'zoom-value' });
  const camera = createCamera(viewport, board, {
    onChange: ({ scale }) => {
      board.dataset.lod = scale < FAR_SCALE ? 'far' : 'near';
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    },
  });
  camera.onUserMove = () => { framing = null; };

  function frame(animate = false) {
    if (framing === null || !layout.projects.length) return;
    const project = layout.projects.find((item) => item.key === framing);
    if (project) camera.fit(project, { animate, min: 0.68, max: 1.1 });
    else camera.fit({ x: 0, y: 0, width: layout.width, height: layout.height }, { animate });
  }

  function focus(target) {
    framing = target;
    frame(true);
  }

  const toolButton = (label, content, handler, className = '') => h('button', { type: 'button', class: `btn ghost ${className}`, title: label, 'aria-label': label, onClick: handler }, content);

  function renderTools() {
    tools.replaceChildren(
      toolButton(t('zoomOut'), icon('minus'), () => camera.zoomBy(1 / 1.25), 'square'),
      zoomLabel,
      toolButton(t('zoomIn'), icon('plus'), () => camera.zoomBy(1.25), 'square'),
      toolButton(t('seeAll'), t('seeAll'), () => focus('all'), 'wide'),
    );
  }

  function cardFor(agent) {
    let card = cards.get(agent.id);
    if (card) return card;
    const element = h('article', { class: 'agent-card', tabindex: '0', role: 'button' });
    card = { element, signature: '', figure: null, figureKey: '', project: '' };
    const activate = () => (camera.scale() < FAR_SCALE ? focus(card.project) : onOpen(agent.id));
    element.addEventListener('click', (event) => {
      event.stopPropagation();
      activate();
    });
    element.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      activate();
    });
    // Tabbing to a card that is off screen brings its project into view.
    element.addEventListener('focus', () => {
      if (!element.matches(':focus-visible')) return;
      const box = element.getBoundingClientRect();
      const around = viewport.getBoundingClientRect();
      if (box.left < around.left || box.right > around.right || box.top < around.top || box.bottom > around.bottom) focus(card.project);
    });
    cards.set(agent.id, card);
    return card;
  }

  function fill(card, agent, parentTitle) {
    const { lastAt, history, ...stable } = agent;
    const signature = JSON.stringify([stable, parentTitle, t('from'), lookOf(agent.type), FINISHED.has(agent.activity) ? lastAt : '']);
    if (signature === card.signature) return;
    card.signature = signature;
    card.element.dataset.state = agent.activity;
    card.element.classList.toggle('task', agent.kind === 'task');
    // Only an AI gets a person at a desk; a plain script or program gets a gear.
    const plain = agent.kind === 'task' && agent.workflow.origin?.type !== 'ai';
    card.element.classList.toggle('plain', plain);
    card.element.replaceChildren(...(agent.kind === 'task' ? taskBody(agent) : cardBody(agent, parentTitle)));
    // The figure is reused until the activity changes, otherwise its animation would restart.
    const figureKey = plain ? 'plain' : `${agent.activity} ${JSON.stringify(lookOf(agent.type))}`;
    if (figureKey !== card.figureKey) {
      card.figureKey = figureKey;
      card.figure = plain ? icon('gear') : character(agent.activity, agent);
    }
    card.element.querySelector('.stage-figure').append(card.figure);
  }

  function regionFor(key) {
    let region = regions.get(key);
    if (region) return region;
    const element = h('section', { class: 'project' });
    region = {
      element,
      header: h('header', { class: 'project-head' }),
      edges: svg('svg', { class: 'edges', 'aria-hidden': 'true' }),
      you: h('div', { class: 'you-node' }),
      signature: '',
    };
    element.append(region.edges, region.header, region.you);
    element.addEventListener('click', () => focus(key));
    regions.set(key, region);
    board.append(element);
    return region;
  }

  function fillHeader(region, project) {
    const counts = ['working', 'waiting', 'parked', 'scheduled'].filter((status) => project.counts[status]).map((status) => `${project.counts[status]} ${t(`count_${status}`)}`);
    const signature = JSON.stringify([project.name, project.about, project.status, counts, project.finished, expanded.has(project.key), t('from')]);
    if (signature === region.signature) return;
    region.signature = signature;
    region.header.replaceChildren(
      h('div', { class: 'project-title' },
        h('button', { type: 'button', class: 'project-name', onClick: (event) => { event.stopPropagation(); focus(project.key); } }, project.name),
        h('span', { class: `project-status ${project.status}` }, t(`project_${project.status}`))),
      h('p', { class: 'project-about', title: project.about }, project.about || t('noAbout')),
      h('div', { class: 'project-meta' },
        h('span', {}, counts.join(' · ')),
        project.finished
          ? h('button', {
            type: 'button', class: 'link',
            onClick: (event) => {
              event.stopPropagation();
              if (expanded.has(project.key)) expanded.delete(project.key);
              else expanded.add(project.key);
              render();
            },
          }, expanded.has(project.key) ? t('hideFinished') : t('showFinished', { n: project.finished }))
          : null),
    );
  }

  function place(element, box) {
    element.style.transform = `translate(${box.x}px, ${box.y}px)`;
    element.style.width = `${box.width}px`;
    element.style.height = `${box.height}px`;
  }

  function drawEdges(region, project) {
    const byId = new Map(project.nodes.map((node) => [node.id, node]));
    region.edges.setAttribute('width', project.width);
    region.edges.setAttribute('height', project.height);
    region.edges.replaceChildren(...project.edges.map((edge) => svg('path', {
      d: edgePath(byId.get(edge.from), byId.get(edge.to), edge.returning),
      class: `edge ${edge.returning ? 'returning' : ''} ${edge.active ? 'active' : ''}`,
      'marker-end': 'url(#wd-arrow)',
    })));
  }

  function render() {
    const visible = activeOnly ? onlyActive(agents) : agents;
    const byId = new Map(visible.map((agent) => [agent.id, agent]));
    const ratio = viewport.clientHeight ? viewport.clientWidth / viewport.clientHeight : 1.6;
    layout = layoutBoard(visible, { expanded, ratio });

    empty.hidden = visible.length > 0;
    empty.textContent = t('agentsEmpty');
    viewport.hidden = visible.length === 0;

    const shownCards = new Set();
    for (const project of layout.projects) {
      const region = regionFor(project.key);
      region.element.dataset.status = project.status;
      place(region.element, project);
      fillHeader(region, project);
      for (const node of project.nodes) {
        if (node.id === 'you') {
          region.you.replaceChildren(icon('user'), h('small', {}, t('you')));
          place(region.you, node);
          continue;
        }
        const agent = byId.get(node.id);
        const parent = byId.get(agent.parentId);
        const card = cardFor(agent);
        card.project = projectKey(agent);
        shownCards.add(agent.id);
        fill(card, agent, parent ? parent.title || parent.type : t('you'));
        place(card.element, node);
        // Moving a node restarts its animations, so only do it when it really changed region.
        if (card.element.parentNode !== region.element) region.element.append(card.element);
      }
      drawEdges(region, project);
    }

    for (const [id, card] of cards) {
      if (shownCards.has(id)) continue;
      card.element.remove();
      cards.delete(id);
    }
    const keys = new Set(layout.projects.map((project) => project.key));
    for (const [key, region] of regions) {
      if (keys.has(key)) continue;
      region.element.remove();
      regions.delete(key);
      if (framing === key) framing = 'all';
    }

    board.style.width = `${layout.width}px`;
    board.style.height = `${layout.height}px`;
    // Reframe only when something moved, so the camera never drifts on a plain status update.
    const signature = JSON.stringify([layout.width, layout.height, layout.projects.map((p) => [p.key, p.x, p.y, p.width, p.height])]);
    if (signature !== frameSignature) {
      frameSignature = signature;
      frame();
    }
  }

  // Also covers the first time the tab is shown, when the hidden viewport finally gets a size.
  new ResizeObserver(() => {
    frameSignature = '';
    render();
  }).observe(viewport);

  renderTools();

  return {
    update(next) {
      agents = next;
      render();
    },
    setActiveOnly(value) {
      activeOnly = value;
      framing = 'all';
      render();
    },
    /** Returns false when everything was already on screen. */
    overview() {
      if (framing === 'all') return false;
      focus('all');
      return true;
    },
    render() {
      renderTools();
      render();
    },
  };
}
