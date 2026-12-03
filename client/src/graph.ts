import dagre from '@dagrejs/dagre';
import type { NodeState, Tree } from '../../server/types';

const NS = 'http://www.w3.org/2000/svg';
const W = 244, H = 80;

// Colors come from CSS variables (docs/style-guide.md) so the map follows light/dark themes.
const STATE: Record<NodeState, { rule: string; label: string }> = {
  locked: { rule: 'var(--line-2)', label: 'Locked' },
  available: { rule: 'var(--sky)', label: 'Ready' },
  'in-progress': { rule: 'var(--ochre)', label: 'In progress' },
  mastered: { rule: 'var(--sage)', label: 'Mastered' },
};

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}

const measureCtx = document.createElement('canvas').getContext('2d')!;
/** Wrap a title to at most two lines by rendered pixel width (serif, 15.5px). */
function wrap(text: string, maxPx = W - 18 - 40): string[] {
  measureCtx.font = `500 15.5px ${getComputedStyle(document.documentElement).getPropertyValue('--serif') || 'serif'}`;
  const fits = (t: string) => measureCtx.measureText(t).width <= maxPx;
  const words = text.split(/\s+/); const lines: string[] = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    const next = (cur + ' ' + w).trim();
    if (!fits(next) && cur) lines.push(w); else lines[lines.length - 1] = next;
  }
  if (lines.length > 2) { lines.length = 2; lines[1] += '…'; }
  while (!fits(lines[lines.length - 1]) && lines[lines.length - 1].length > 2) lines[lines.length - 1] = lines[lines.length - 1].replace(/.…?$/, '').trimEnd() + '…';
  return lines;
}

/** Small status glyph in the node's top-right corner. */
function glyph(state: NodeState): SVGGElement {
  const g = el('g', { transform: `translate(${W - 30},12)` });
  if (state === 'mastered') {
    g.append(el('circle', { cx: 9, cy: 9, r: 9, style: 'fill:var(--sage)' }));
    g.append(el('path', { d: 'M5 9.3l2.6 2.6L13 6.6', style: 'fill:none;stroke:var(--card);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round' }));
  } else if (state === 'locked') {
    g.append(el('path', { d: 'M6 8.5V6.5a3 3 0 016 0v2M5 8.5h8v6H5z', style: 'fill:none;stroke:var(--faint);stroke-width:1.4;stroke-linejoin:round' }));
  } else if (state === 'in-progress') {
    g.append(el('circle', { cx: 9, cy: 9, r: 7.5, style: 'fill:none;stroke:var(--ochre);stroke-width:1.6' }));
    g.append(el('path', { d: 'M9 1.5A7.5 7.5 0 019 16.5z', style: 'fill:var(--ochre)' }));
  } else {
    g.append(el('circle', { cx: 9, cy: 9, r: 7.5, style: 'fill:none;stroke:var(--sky);stroke-width:1.6' }));
  }
  return g;
}

export interface GraphApi { select(id: string | null): void; fit(): void; focus(id: string): void; zoom(f: number): void; destroy(): void }

export function renderGraph(container: HTMLElement, tree: Tree, states: Record<string, NodeState>, opts: {
  current: string | null; onSelect: (id: string) => void; selected?: string | null;
}): GraphApi {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 32, ranksep: 88, marginx: 60, marginy: 72 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of tree.nodes) g.setNode(n.id, { width: W, height: H });
  for (const e of tree.edges) if (g.hasNode(e.from) && g.hasNode(e.to)) g.setEdge(e.from, e.to);
  dagre.layout(g);
  const gw = g.graph().width ?? 800, gh = g.graph().height ?? 600;

  const svg = el('svg', { class: 'map', role: 'img', 'aria-label': 'Learning map' });
  const defs = el('defs');
  for (const [id, color] of [['arrow', 'var(--line-2)'], ['arrow-done', 'var(--sage)']]) {
    const m = el('marker', { id, viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' });
    m.append(el('path', { d: 'M0,0.5 L8,4 L0,7.5 z', style: `fill:${color}` }));
    defs.append(m);
  }
  svg.append(defs);
  const view = el('g');
  svg.append(view);

  // Edges: smooth curves from the right edge of the prerequisite to the left edge of the dependent.
  for (const e of g.edges()) {
    const a = g.node(e.v), b = g.node(e.w);
    const x1 = a.x + W / 2, y1 = a.y, x2 = b.x - W / 2 - 3, y2 = b.y;
    const c = Math.max(40, (x2 - x1) * 0.5);
    const done = states[e.v] === 'mastered';
    const edge = el('path', { d: `M${x1},${y1} C${x1 + c},${y1} ${x2 - c},${y2} ${x2},${y2}`, pathLength: 1, class: `gedge enter${done ? ' done' : ''}`, 'marker-end': `url(#${done ? 'arrow-done' : 'arrow'})` });
    edge.style.setProperty('--d', `${Math.round((a.x / gw) * 700) + 250}ms`);
    edge.addEventListener('animationend', () => { edge.classList.remove('enter'); edge.removeAttribute('pathLength'); }, { once: true });
    view.append(edge);
  }

  // Nodes
  const nodeEls = new Map<string, SVGGElement>();
  for (const n of tree.nodes) {
    const { x, y } = g.node(n.id);
    const state = states[n.id];
    const st = STATE[state];
    const locked = state === 'locked';
    const grp = el('g', { class: 'gnode', transform: `translate(${x - W / 2},${y - H / 2})`, tabindex: 0, role: 'button', 'aria-label': `${n.title}, ${st.label}` });
    grp.append(el('title', {}, `${n.title}: ${n.summary}`));
    // Nodes cascade in from foundations (left) to goal (right).
    const enter = el('g', { class: 'enter' });
    enter.style.setProperty('--d', `${Math.round((x / gw) * 700)}ms`);
    const lift = el('g', { class: 'lift' });
    enter.append(lift);
    grp.append(enter);

    if (n.id === opts.current) {
      lift.append(el('rect', { x: -5, y: -5, width: W + 10, height: H + 10, rx: 18, style: 'fill:none;stroke:var(--accent);stroke-width:2' }));
    }
    lift.append(el('rect', { class: 'shadow', x: 0, y: 3, width: W, height: H, rx: 14, style: 'fill:var(--ink);opacity:.05' }));
    lift.append(el('rect', { class: 'box', width: W, height: H, rx: 14,
      style: `fill:${locked ? 'var(--sunk)' : 'var(--card)'};stroke:${n.isGoal ? 'var(--heather)' : 'var(--line)'};stroke-width:${n.isGoal ? 1.5 : 1}` }));
    if (!locked) lift.append(el('rect', { x: 0, y: 18, width: 3, height: H - 36, rx: 1.5, style: `fill:${st.rule}` }));
    lift.append(glyph(state));

    const lines = wrap(n.title);
    const ty = lines.length === 1 ? 33 : 26;
    lines.forEach((ln, i) => lift.append(el('text', { x: 18, y: ty + i * 19,
      style: `font-family:var(--serif);font-size:15.5px;font-weight:500;letter-spacing:-.005em;fill:${locked ? 'var(--muted)' : 'var(--ink)'}` }, ln)));

    const v = n.verification.status;
    const foot = el('g', { transform: `translate(18,${H - 15})` });
    foot.append(el('text', { x: 0, y: 0, style: 'font-family:var(--sans);font-size:11.5px;fill:var(--muted)' }, `${n.estimatedMinutes} min`));
    const vx = String(n.estimatedMinutes).length * 7 + 38;
    foot.append(el('circle', { cx: vx, cy: -4, r: 3, style: `fill:${v === 'verified' ? 'var(--sage)' : v === 'pending' ? 'var(--faint)' : 'var(--ochre)'}` }));
    foot.append(el('text', { x: vx + 8, y: 0, style: `font-family:var(--sans);font-size:11.5px;fill:${v === 'verified' ? 'var(--muted)' : v === 'pending' ? 'var(--faint)' : 'var(--ochre)'}` },
      v === 'verified' ? 'Verified' : v === 'pending' ? (tree.validation?.mode === 'on-demand' ? 'Not checked yet' : 'Checking…') : 'Unverified'));
    lift.append(foot);

    if (n.isGoal) {
      const tag = el('g', { transform: `translate(14,-12)` });
      tag.append(el('rect', { width: 52, height: 22, rx: 11, style: 'fill:var(--heather)' }));
      tag.append(el('text', { x: 26, y: 15, 'text-anchor': 'middle', style: 'font-family:var(--sans);font-size:11px;font-weight:600;letter-spacing:.08em;fill:var(--card)' }, 'GOAL'));
      lift.append(tag);
    }
    if (n.id === opts.current) {
      const pin = el('g', { transform: `translate(${n.isGoal ? 74 : 14},-17)` });
      pin.append(el('rect', { width: 100, height: 24, rx: 12, style: 'fill:var(--accent)' }));
      pin.append(el('text', { x: 50, y: 16, 'text-anchor': 'middle', style: 'font-family:var(--sans);font-size:11.5px;font-weight:600;fill:var(--on-accent)' }, 'You are here'));
      lift.append(pin);
    }
    grp.addEventListener('click', () => opts.onSelect(n.id));
    grp.addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Enter') opts.onSelect(n.id); });
    nodeEls.set(n.id, grp);
    view.append(grp);
  }
  container.prepend(svg);

  // Pan & zoom
  let k = 1, tx = 0, ty = 0;
  const apply = () => view.setAttribute('transform', `translate(${tx},${ty}) scale(${k})`);
  const fit = () => {
    const r = container.getBoundingClientRect();
    k = Math.min(1.2, Math.max(0.25, Math.min(r.width / gw, r.height / gh)));
    tx = (r.width - gw * k) / 2; ty = (r.height - gh * k) / 2; apply();
  };
  const focus = (id: string) => {
    const r = container.getBoundingClientRect(); const p = g.node(id); if (!p) return;
    k = 1; tx = Math.min(r.width / 2, r.width / 3 + W / 2) - p.x * k; ty = r.height / 2 - p.y * k; apply();
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const r = svg.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    // A trackpad pinch arrives as a ctrl+wheel with small deltas (scale = e^(-deltaY/100)),
    // so it gets a bigger factor than scrolling to follow the fingers. Line/page modes are Firefox mice.
    const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1);
    const step = Math.max(-0.3, Math.min(0.3, -dy * (e.ctrlKey ? 0.01 : 0.0015)));
    const nk = Math.min(2.5, Math.max(0.2, k * Math.exp(step)));
    tx = mx - ((mx - tx) * nk) / k; ty = my - ((my - ty) * nk) / k; k = nk; apply();
  };
  let drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
  const down = (e: PointerEvent) => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, tx, ty, moved: false }; };
  const move = (e: PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true; container.classList.add('dragging');
    tx = drag.tx + dx; ty = drag.ty + dy; apply();
  };
  const up = () => { if (drag?.moved) suppressClick = true; drag = null; container.classList.remove('dragging'); setTimeout(() => (suppressClick = false)); };
  let suppressClick = false;
  svg.addEventListener('click', e => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, true);
  svg.addEventListener('wheel', onWheel, { passive: false });
  svg.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  // Fit everything if it stays readable; otherwise start at "you are here" at full size.
  requestAnimationFrame(() => { fit(); if (opts.current && k < 0.7) focus(opts.current); });

  const select = (id: string | null) => nodeEls.forEach((g, nid) => g.classList.toggle('selected', nid === id));
  if (opts.selected) select(opts.selected);
  return {
    select, fit, focus,
    zoom(f: number) {
      const r = container.getBoundingClientRect(); const cx = r.width / 2, cy = r.height / 2;
      const nk = Math.min(2.5, Math.max(0.2, k * f)); tx = cx - ((cx - tx) * nk) / k; ty = cy - ((cy - ty) * nk) / k; k = nk;
      view.style.transition = 'transform .25s cubic-bezier(.2,.7,.2,1)'; apply(); setTimeout(() => (view.style.transition = ''), 260);
    },
    destroy() { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); svg.remove(); },
  };
}
