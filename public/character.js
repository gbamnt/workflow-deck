// The little worker in each card. Original artwork, drawn in SVG.
// Each one keeps its own look and rhythm, and every activity has two ways of being acted out.
import { lookOf } from './looks.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children);
  return element;
}

const path = (d, className) => svg('path', { d, class: className });
const circle = (cx, cy, r, className) => svg('circle', { cx, cy, r, class: className });
const rect = (x, y, width, height, rx, className) => svg('rect', { x, y, width, height, rx, class: className });
const group = (className, ...children) => svg('g', { class: className }, ...children);
const text = (x, y, content, className) => {
  const node = svg('text', { x, y, class: className });
  node.textContent = content;
  return node;
};
/** A moving part: `motion` names the animation in agents.css, (x, y) is what it turns around. */
function move(motion, x, y, ...children) {
  const node = group(`m m-${motion}`, ...children);
  node.style.transformOrigin = `${x}px ${y}px`;
  return node;
}

export function seedFor(name) {
  let hash = 2166136261;
  for (const char of String(name)) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return hash >>> 0;
}

/* ---------- who they are ---------- */

const ROLES = [
  ['glasses', /research|pesquis|radar|explor|lookup|analy|analis|miner/],
  ['headphones', /anim|som\b|sound|audio|editor|music/],
  ['beret', /design|art|brand|diretor|writ|roteir|author|conceito/],
  ['monocle', /critic|cr[ií]tico|review|revisor|qa|test|audit/],
  ['visor', /secur|segur|juridic|legal/],
  ['tie', /chief|chefe|produtor|lead|plan|manager|gerente|architect|arquitet/],
  ['cap', /dev|build|code|engineer|model|resolver|tecnico/],
];

// A main session is not a role: it keeps its own hair instead of everyone wearing the same cap.
export const roleFor = (type) => (type === 'Claude Code' ? '' : ROLES.find(([, pattern]) => pattern.test(String(type).toLowerCase()))?.[0] ?? '');

const SHIRTS = ['#8d5b4c', '#4f6d7a', '#6b7f57', '#7a5c7e', '#a0793d', '#5a6172', '#3f7a6b', '#94565f'];
const SKINS = ['#f0d9bd', '#e2bd97', '#c8956d', '#a9764f'];
const HAIRS = ['#2f2620', '#5a3d2b', '#8a6a45', '#b9b2a6'];

const HAIR_STYLES = [
  () => [path('M54 37q1-17 17-17t15 14q-8-8-16-7-10 1-16 10z', 'hair')],
  () => [path('M53 44q-4-25 17-25t17 25l-5-2q1-13-12-14-13 1-12 14z', 'hair')],
  () => [path('M55 34q3-13 15-13t15 13q-15-6-30 0z', 'hair'), circle(70, 18, 6, 'hair')],
  () => [path('M62 24q2-8 8-9-2 4 1 5 4-4 8-2-4 2-4 6z', 'hair')],
  () => [path('M55 37q1-15 15-15t15 15q-8-9-15-8t-15 8z', 'hair'), path('M54 34q-5 14-2 28 6 2 9-2-5-12-3-24zM86 34q5 14 2 28-6 2-9-2 5-12 3-24z', 'hair')],
  () => [circle(56, 34, 6, 'hair'), circle(61, 26, 7, 'hair'), circle(70, 22, 8, 'hair'), circle(79, 26, 7, 'hair'), circle(84, 34, 6, 'hair')],
];
const HAIR_NAMES = ['short', 'round', 'bun', 'tuft', 'long', 'curly'];
// The first styles are the ones given out on their own; long and curly hair are chosen by the person.
const AUTO_HAIRS = 4;

const OUTFITS = {
  shirt: () => [],
  tie: () => ACCESSORIES.tie(),
  hoodie: () => [path('M57 62q13 13 26 0', 'gear line'), path('M66 68v9M74 68v9', 'gear line')],
  jacket: () => [path('M70 76l-10-18 -4 4zM70 76l10-18 4 4z', 'gear'), path('M70 76v12', 'gear line')],
};

const ACCESSORIES = {
  glasses: () => [group('gear line', circle(63, 40, 5, ''), circle(77, 40, 5, ''), path('M68 40h4', ''))],
  headphones: () => [path('M52 41q-1-22 18-22t18 22', 'gear line thick'), rect(49, 36, 7, 12, 3, 'gear'), rect(84, 36, 7, 12, 3, 'gear')],
  beret: () => [path('M52 29q4-15 24-12 15 3 12 12-18-5-36 0z', 'gear accent'), circle(72, 15, 2.5, 'gear accent')],
  monocle: () => [group('gear line', circle(77, 40, 6, ''), path('M82 44q4 8 1 14', ''))],
  visor: () => [path('M53 33q17-9 34 0v-6q-17-12-34 0z', 'gear'), rect(66, 24, 8, 6, 1, 'gear accent')],
  tie: () => [path('M70 58l-4 4 4 16 4-16z', 'gear accent')],
  cap: () => [path('M53 33q1-15 17-15t17 15z', 'gear'), path('M80 31q14-1 16 4-8 1-16 0z', 'gear')],
};

/* ---------- what they do ---------- */

const desk = () => [path('M14 86h112', 'desk'), path('M24 88v18M116 88v18', 'desk thin')];
const chair = () => [path('M46 60v30', 'desk thin')];

// Hands rest on the desk unless the gesture says otherwise. [elbow, hand, things held]
const REST_L = [[46, 76], [56, 84]];
const REST_R = [[94, 76], [84, 84]];

const book = () => [move('flip', 70, 80, path('M70 70l18-4v16l-18 4z', 'paper')), path('M52 66l18 4v16l-18-4z', 'paper'), path('M56 72l10 2M56 76l10 2', 'ink')];
const keyboard = () => [rect(46, 81, 48, 6, 2, 'dark'), path('M50 84h40', 'keys')];
const monitor = (content) => [rect(96, 52, 34, 26, 2, 'dark'), rect(99, 55, 28, 20, 1, 'screen'), path('M113 78v7', 'desk thin'), ...content];
const paperSheet = (x, y) => [rect(x, y, 26, 8, 1, 'paper'), path(`M${x + 4} ${y + 3}h16`, 'ink')];
const cup = (x, y) => [rect(x, y, 11, 12, 2, 'paper'), path(`M${x + 11} ${y + 3}q6 3 0 6`, 'ink')];
const steam = (x, y) => [move('rise', x, y, path(`M${x} ${y}q-4-4 0-8t0-8`, 'ink soft'))];
const zzz = (x, y) => [move('rise', x, y, text(x, y, 'z', 'mark')), move('rise late', x + 10, y - 10, text(x + 10, y - 10, 'z', 'mark big'))];
const thoughts = () => [move('pop', 96, 34, circle(96, 34, 2.5, 'dot')), move('pop later', 105, 25, circle(105, 25, 4, 'dot')), move('pop late', 118, 14, circle(118, 14, 6, 'dot'))];

const SCENES = {
  reading: [
    () => ({ front: book(), l: [[45, 78], [54, 78]], r: [[95, 78], [86, 78]], head: 'scan' }),
    () => ({ front: [rect(56, 64, 28, 21, 3, 'dark'), rect(59, 67, 22, 15, 1, 'screen'), move('scroll', 70, 74, path('M62 70h16M62 74h12M62 78h15', 'lines'))], l: [[46, 76], [57, 80]], r: [[96, 72], [80, 74], 'swipe'], head: 'nod' }),
  ],
  writing: [
    () => ({ front: keyboard(), l: [REST_L[0], [58, 82], 'tap'], r: [REST_R[0], [82, 82], 'tap2'], head: 'nod' }),
    () => ({ front: [...paperSheet(64, 78), move('draw', 76, 82, path('M70 81q4-4 7 0t8 0', 'accent-line'))], l: REST_L, r: [[96, 74], [82, 79], 'scribble', [path('M82 79l9-12', 'pencil')]], head: 'tilt' }),
  ],
  running: [
    () => ({ back: monitor([move('blink', 104, 70, rect(102, 69, 6, 3, 0, 'light')), move('scroll', 113, 64, path('M102 59h14M102 63h20M102 67h9', 'lines'))]), front: keyboard(), l: [REST_L[0], [58, 82], 'tap'], r: [REST_R[0], [82, 82], 'tap2'], head: 'peek' }),
    () => ({ front: [rect(98, 70, 22, 16, 2, 'dark'), move('spin', 109, 68, circle(109, 68, 11, 'ring'), path('M109 57v22M98 68h22', 'ink'))], l: REST_L, r: [[98, 60], [107, 66], 'crank'], head: 'nod' }),
  ],
  searching: [
    () => ({ front: paperSheet(40, 80), l: REST_L, r: [[99, 74], [94, 66], 'sweep', [circle(99, 56, 10, 'ring lens'), path('M95 65l-2 4', 'pencil')]], head: 'scan' }),
    () => ({ front: [rect(92, 62, 30, 26, 2, 'dark'), move('drawer', 107, 72, rect(95, 66, 24, 10, 1, 'paper'), path('M99 66v-6h6v6M108 66v-9h7v9', 'ink')), path('M102 82h10', 'keys')], l: REST_L, r: [[96, 72], [96, 68], 'rummage'], head: 'peek' }),
  ],
  web: [
    () => ({ front: [circle(108, 62, 15, 'ring lens'), path('M93 62h30', 'ink'), move('globe', 108, 62, path('M108 47c-10 8-10 22 0 30M108 47c10 8 10 22 0 30', 'ink')), path('M108 77v9', 'desk thin'), ...keyboard()], l: [REST_L[0], [58, 82], 'tap'], r: REST_R, head: 'peek' }),
    () => ({ front: [path('M100 62q6 16 22 12z', 'paper'), path('M110 72l-4 14', 'desk thin'), move('wave', 100, 62, path('M96 56a10 10 0 0 1 4-8', 'accent-line')), move('wave late', 100, 62, path('M89 53a18 18 0 0 1 8-15', 'accent-line'))], l: REST_L, r: [[96, 74], [88, 84], 'tap'], head: 'scan' }),
  ],
  delegating: [
    () => ({ front: [move('fly', 104, 50, path('M96 52l24-10-10 22-4-9z', 'paper'), path('M106 55l14-13', 'ink'))], l: REST_L, r: [[98, 66], [100, 52], 'throw'], head: 'follow', mouth: 'open' }),
    () => ({ front: [move('slide', 100, 79, rect(94, 72, 26, 17, 1, 'paper'), path('M94 73l13 9 13-9', 'ink'))], l: REST_L, r: [[96, 76], [96, 80], 'push'], head: 'nod' }),
  ],
  thinking: [
    () => ({ back: thoughts(), l: REST_L, r: [[92, 72], [76, 54], 'rub'], head: 'ponder', mouth: 'flat' }),
    () => ({ pose: 'stand', back: thoughts(), l: [[47, 74], [52, 84]], r: [[94, 74], [76, 55], 'rub'], body: 'pace', head: 'ponder', mouth: 'flat' }),
  ],
  planning: [
    () => ({ back: [rect(98, 34, 30, 40, 2, 'paper'), move('tick1', 106, 44, path('M103 44l3 3 5-6', 'accent-line')), move('tick2', 106, 55, path('M103 55l3 3 5-6', 'accent-line')), move('tick3', 106, 66, path('M103 66l3 3 5-6', 'accent-line')), path('M115 45h9M115 56h9M115 67h9', 'ink')], l: REST_L, r: [[97, 66], [99, 56], 'mark'], head: 'follow' }),
    () => ({ back: [rect(10, 26, 14, 14, 1, 'note'), rect(28, 30, 14, 14, 1, 'paper'), move('place', 113, 40, rect(106, 32, 15, 15, 1, 'note'))], l: REST_L, r: [[99, 60], [106, 46], 'mark'], head: 'follow' }),
  ],
  skill: [
    () => ({ front: [rect(92, 72, 32, 15, 2, 'dark'), move('lid', 92, 72, rect(92, 66, 32, 6, 2, 'dark'), path('M102 66v-4h12v4', 'ink')), move('pop', 108, 56, path('M108 46l3 8 8 3-8 3-3 8-3-8-8-3 8-3z', 'light'))], l: REST_L, r: [[96, 74], [95, 72], 'push'], head: 'peek', mouth: 'open' }),
    () => ({ back: [move('spin', 110, 44, circle(110, 44, 10, 'cog'), circle(110, 44, 3, 'paper')), move('unspin', 28, 36, circle(28, 36, 7, 'cog'), circle(28, 36, 2, 'paper'))], front: keyboard(), l: [REST_L[0], [58, 82], 'tap'], r: [REST_R[0], [82, 82], 'tap2'], head: 'nod' }),
  ],
  mcp: [
    () => ({ front: [rect(114, 62, 12, 24, 2, 'dark'), path('M117 70h4M117 76h4', 'keys'), move('plugin', 102, 72, path('M84 82q8 0 12-10h6', 'cable'), rect(101, 67, 9, 10, 1, 'note'))], l: REST_L, r: [[96, 80], [86, 82], 'push'], head: 'peek' }),
    () => ({ front: [path('M14 76q28 20 56 6t56-18', 'cable'), move('pulse', 14, 76, circle(14, 76, 4, 'light')), ...keyboard()], l: [REST_L[0], [58, 82], 'tap'], r: [REST_R[0], [82, 82], 'tap2'], head: 'nod' }),
  ],
  asking: [
    () => ({ back: [move('bob', 112, 26, text(106, 34, '?', 'mark huge'))], l: REST_L, r: [[104, 56], [106, 34], 'wave-hand'], head: 'tilt', mouth: 'open' }),
    () => ({ front: [move('bob', 70, 74, rect(54, 62, 32, 24, 2, 'note'), text(64, 80, '?', 'mark dark-mark'))], l: [[44, 74], [54, 72]], r: [[96, 74], [86, 72]], head: 'tilt' }),
  ],
  scheduled: [
    () => ({ back: [circle(112, 34, 13, 'ring'), move('spin', 112, 34, path('M112 34v-9', 'ink')), path('M112 34h6', 'ink')], front: cup(98, 74), l: REST_L, r: REST_R, head: 'glance' }),
    () => ({ back: [rect(96, 26, 30, 30, 2, 'paper'), path('M96 36h30', 'ink'), move('blink', 111, 46, rect(106, 42, 9, 8, 1, 'note'))], l: REST_L, r: [[96, 74], [86, 82], 'drum'], head: 'nod' }),
  ],
  waiting: [
    () => ({ front: [...steam(56, 66)], l: REST_L, r: [[98, 72], [90, 74], 'sip', [...cup(80, 68)]], head: 'sip-head' }),
    () => ({ front: [rect(98, 74, 14, 12, 2, 'paper'), path('M112 77q6 3 0 6', 'ink')], l: [[44, 66], [62, 64], 'still', [circle(62, 64, 5, 'dark'), path('M62 61v3h2', 'keys')]], r: [REST_R[0], [84, 84], 'drum'], head: 'glance', mouth: 'flat' }),
  ],
  done: [
    () => ({ pose: 'stand', back: [move('pop', 30, 32, path('M30 24l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', 'light')), move('pop late', 114, 40, path('M114 33l2 5 5 2-5 2-2 5-2-5-5-2 5-2z', 'light'))], l: [[40, 58], [34, 38]], r: [[100, 58], [106, 38]], body: 'jump', mouth: 'open', eyes: 'happy' }),
    () => ({ front: cup(100, 74), l: [[40, 46], [58, 32]], r: [[100, 46], [82, 32]], body: 'recline', eyes: 'happy' }),
  ],
  idle: [
    () => ({ back: zzz(98, 42), l: [[44, 80], [66, 84]], r: [[96, 80], [74, 84]], body: 'slump', head: 'sleep', eyes: 'closed', mouth: 'flat' }),
    () => ({ back: zzz(94, 30), front: cup(100, 74), l: [[48, 76], [62, 80]], r: [[92, 76], [78, 80]], body: 'recline', head: 'snore', eyes: 'closed', mouth: 'open' }),
  ],
  working: [
    () => ({ front: keyboard(), l: [REST_L[0], [58, 82], 'tap'], r: [REST_R[0], [82, 82], 'tap2'] }),
    () => ({ front: paperSheet(58, 80), l: REST_L, r: [REST_R[0], [80, 82], 'scribble'] }),
  ],
};

function arm(side, [elbow, hand, motion = 'still', held = []]) {
  const shoulder = side === 'l' ? [56, 66] : [84, 66];
  return move(motion, shoulder[0], shoulder[1],
    ...held,
    path(`M${shoulder} Q${elbow} ${hand}`, 'sleeve'),
    circle(hand[0], hand[1], 4.5, 'skin'));
}

const EYES = {
  open: () => [move('blink-eye', 70, 40, circle(64, 40, 2.2, 'eye'), circle(76, 40, 2.2, 'eye'))],
  closed: () => [path('M61 41h6M73 41h6', 'face')],
  happy: () => [path('M61 41q3-4 6 0M73 41q3-4 6 0', 'face')],
};
const MOUTHS = {
  smile: () => path('M65 48q5 4 10 0', 'face'),
  flat: () => path('M66 49h8', 'face'),
  open: () => path('M66 47q4 8 8 0z', 'mouth-open'),
};

/** `who` gives the worker a stable look: { id, type }. */
export function character(activity, who = {}) {
  const seed = seedFor(who.id ?? who.type ?? activity);
  const variants = SCENES[activity] ?? SCENES.working;
  const scene = variants[(seed >>> 3) % variants.length]();
  const look = who.look ?? lookOf(who.type) ?? {};
  const auto = roleFor(who.type);
  const chosen = look.accessory === 'none' ? '' : look.accessory;
  const role = look.accessory ? chosen : (auto === 'tie' ? '' : auto);
  const outfit = look.outfit ?? (auto === 'tie' ? 'tie' : 'shirt');
  const hairStyle = look.hair ? HAIR_NAMES.indexOf(look.hair) : (seed >>> 9) % AUTO_HAIRS;
  const standing = scene.pose === 'stand';
  const covered = role === 'cap' || role === 'beret' || role === 'visor';

  const head = move(scene.head ?? 'still', 70, 56,
    move('life', 70, 56,
      circle(70, 40, 17, 'skin'),
      ...(covered || hairStyle < 0 ? [] : HAIR_STYLES[hairStyle]()),
      ...EYES[scene.eyes ?? 'open'](),
      MOUTHS[scene.mouth ?? 'smile'](),
      ...(role ? ACCESSORIES[role]() : []),
    ));

  const figure = svg('svg', { viewBox: '0 0 140 112', class: `character ${activity} v${(seed >>> 3) % variants.length}`, 'aria-hidden': 'true' },
    svg('ellipse', { cx: 70, cy: 107, rx: 44, ry: 3.5, class: 'shadow' }),
    ...(standing ? [] : chair()),
    ...(scene.back ?? []),
    move(scene.body ?? 'breathe', 70, 90,
      standing ? move('still', 70, 86, path('M63 84v20M77 84v20', 'legs')) : group(''),
      path('M52 88V68q0-11 18-11t18 11v20z', 'shirt'),
      ...OUTFITS[outfit](),
      head,
      ...(standing ? [arm('l', scene.l), arm('r', scene.r)] : []),
    ),
    ...(standing ? [] : desk()),
    ...(scene.front ?? []),
    ...(standing ? [] : [move(scene.body ?? 'breathe', 70, 90, arm('l', scene.l), arm('r', scene.r))]),
  );

  figure.style.setProperty('--shirt', look.clothes ?? SHIRTS[seed % SHIRTS.length]);
  figure.style.setProperty('--skin', look.skin ?? SKINS[(seed >>> 6) % SKINS.length]);
  figure.style.setProperty('--hair', look.hairColor ?? HAIRS[(seed >>> 12) % HAIRS.length]);
  figure.style.setProperty('--tempo', String(0.82 + ((seed >>> 5) % 9) * 0.05));
  figure.style.setProperty('--delay', `-${((seed >>> 8) % 4000) / 1000}s`);
  return figure;
}
