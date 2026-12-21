// Pan and zoom for the agents board. Only transforms change, so it stays smooth with animations running.
const MIN_SCALE = 0.16;
const MAX_SCALE = 1.4;
const DRAG_THRESHOLD = 5;
const MARGIN = 28;
const WHEEL_SPEED = 0.0015;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export function createCamera(viewport, world, { onChange = () => {} } = {}) {
  let view = { x: 0, y: 0, scale: 1 };
  let drag = null;
  let dragged = false;

  function apply(next, animate = false) {
    view = next;
    world.classList.toggle('gliding', animate);
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    onChange(view);
  }

  /** Zoom keeping the point under (px, py) where it is. */
  function zoomAt(factor, px, py, animate) {
    const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
    const ratio = scale / view.scale;
    apply({ scale, x: px - (px - view.x) * ratio, y: py - (py - view.y) * ratio }, animate);
  }

  viewport.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('.camera-tools')) return;
    dragged = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: view };
  });

  viewport.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!dragged) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragged = true;
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add('dragging');
      api.onUserMove();
    }
    apply({ ...drag.from, x: drag.from.x + dx, y: drag.from.y + dy });
  });

  const release = () => {
    drag = null;
    viewport.classList.remove('dragging');
  };
  viewport.addEventListener('pointerup', release);
  viewport.addEventListener('pointercancel', release);
  // A drag that ends over a card must not count as a click on it.
  viewport.addEventListener('click', (event) => {
    if (!dragged) return;
    dragged = false;
    event.stopPropagation();
  }, true);

  viewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    const box = viewport.getBoundingClientRect();
    api.onUserMove();
    zoomAt(Math.exp(-event.deltaY * WHEEL_SPEED), event.clientX - box.left, event.clientY - box.top, false);
  }, { passive: false });

  // Focusing a card must not scroll the clipped viewport behind the camera's back.
  viewport.addEventListener('scroll', () => {
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
  });

  const api = {
    onUserMove: () => {},
    /** Brings a rectangle of the board into view. */
    fit(rect, { animate = false, min = MIN_SCALE, max = 1 } = {}) {
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (!width || !height || !rect.width) return;
      const scale = clamp(Math.min((width - MARGIN * 2) / rect.width, (height - MARGIN * 2) / rect.height), min, max);
      // Centred when it fits, otherwise its top left corner is what shows.
      const offset = (space, start, size) => (size * scale + MARGIN * 2 <= space ? (space - size * scale) / 2 : MARGIN) - start * scale;
      apply({ scale, x: offset(width, rect.x, rect.width), y: offset(height, rect.y, rect.height) }, animate);
    },
    zoomBy(factor) {
      api.onUserMove();
      zoomAt(factor, viewport.clientWidth / 2, viewport.clientHeight / 2, true);
    },
    scale: () => view.scale,
  };
  return api;
}
