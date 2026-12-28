'use strict';

function mountNetworkMap(previous) {
  const svg = document.querySelector('.network-graph');
  if (!svg) return {};
  const filter = document.getElementById('graph-category');
  const nodes = [...svg.querySelectorAll('[data-node]')];
  const edges = [...svg.querySelectorAll('[data-from]')];
  const incident = new Map(nodes.map(node => [node.dataset.node, []]));
  for (const edge of edges) {
    incident.get(edge.dataset.from).push([edge, '1']);
    incident.get(edge.dataset.to).push([edge, '2']);
  }
  const moved = new Map();
  function moveNode(node, x, y) {
    const id = node.dataset.node;
    moved.set(id, { x, y });
    node.setAttribute('transform', `translate(${x} ${y})`);
    for (const [edge, end] of incident.get(id)) {
      edge.setAttribute('x' + end, x);
      edge.setAttribute('y' + end, y);
    }
  }
  for (const node of nodes) {
    const point = previous?.moved?.get(node.dataset.node);
    if (point) moveNode(node, point.x, point.y);
  }
  let box;
  function position(next) {
    box = next;
    svg.setAttribute('viewBox', [box.x, box.y, box.w, box.h].join(' '));
  }
  function filtered(fit) {
    const ids = new Set();
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const node of nodes) {
      const visible = !filter.value || node.dataset.category === filter.value;
      node.classList.toggle('graph-hidden', !visible);
      if (!visible) continue;
      ids.add(node.dataset.node);
      const { e: x, f: y } = node.transform.baseVal.getItem(0).matrix;
      left = Math.min(left, x - 95); right = Math.max(right, x + 95);
      top = Math.min(top, y - 40); bottom = Math.max(bottom, y + 70);
    }
    for (const e of edges) e.classList.toggle('graph-hidden', !ids.has(e.dataset.from) || !ids.has(e.dataset.to));
    document.querySelector('[data-visible-count]').textContent = ids.size;
    if (fit && ids.size) {
      const w = Math.max(500, right - left), h = Math.max(160, bottom - top);
      position({ x: (left + right - w) / 2, y: (top + bottom - h) / 2, w, h });
    }
  }
  if (previous && [...filter.options].some(o => o.value === previous.category)) filter.value = previous.category;
  filtered(true);
  if (previous?.box && previous.category === filter.value) position(previous.box);
  filter.addEventListener('change', () => filtered(true));
  function zoom(factor, point = { x: box.x + box.w / 2, y: box.y + box.h / 2 }) {
    const w = Math.max(130, Math.min(1000000, box.w * factor));
    const scale = w / box.w;
    position({ x: point.x + (box.x - point.x) * scale, y: point.y + (box.y - point.y) * scale, w, h: box.h * scale });
  }
  for (const button of document.querySelectorAll('[data-zoom]')) {
    button.addEventListener('click', () => {
      if (button.dataset.zoom === 'fit') filtered(true);
      else zoom(button.dataset.zoom === 'in' ? 0.8 : 1.25);
    });
  }
  function world(event) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
  }
  svg.addEventListener('wheel', e => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15, world(e)); }, { passive: false });
  let drag, suppressClick = false;
  svg.addEventListener('dragstart', e => e.preventDefault());
  svg.addEventListener('pointerdown', e => {
    if (e.button !== 0 || drag) return;
    suppressClick = false;
    const node = e.target.closest('[data-node]');
    const origin = node?.transform.baseVal.getItem(0).matrix;
    drag = { id: e.pointerId, node, start: world(e), x: origin?.e, y: origin?.f, clientX: e.clientX, clientY: e.clientY };
    e.target.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    const pt = world(e);
    if (drag.node) {
      if (!suppressClick && Math.hypot(e.clientX - drag.clientX, e.clientY - drag.clientY) < 4) return;
      suppressClick = true;
      moveNode(drag.node, drag.x + pt.x - drag.start.x, drag.y + pt.y - drag.start.y);
    } else {
      position({ ...box, x: box.x + drag.start.x - pt.x, y: box.y + drag.start.y - pt.y });
    }
  });
  svg.addEventListener('lostpointercapture', e => { if (drag?.id === e.pointerId) drag = null; });
  svg.addEventListener('click', e => {
    if (suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); }
    suppressClick = false;
  }, true);
  svg.addEventListener('keydown', e => {
    const step = { ArrowRight: [1,0], ArrowLeft: [-1,0], ArrowDown: [0,1], ArrowUp: [0,-1] }[e.key];
    if (step) { e.preventDefault(); position({ ...box, x: box.x + step[0] * box.w / 10, y: box.y + step[1] * box.h / 10 }); }
  });
  return { state: () => ({ box, category: filter.value, moved }) };
}
