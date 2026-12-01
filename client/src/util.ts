import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';
import 'katex/dist/katex.min.css';

// Math: $$…$$ / \[…\] blocks and $…$ / \(…\) inline, rendered with KaTeX.
const tex = (src: string, displayMode: boolean) => katex.renderToString(src, { displayMode, throwOnError: false, output: 'html' });
marked.use({
  extensions: [
    { name: 'mathBlock', level: 'block',
      start: (s: string) => s.match(/\$\$|\\\[/)?.index,
      tokenizer(s: string) { const m = s.match(/^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])/); if (m) return { type: 'mathBlock', raw: m[0], text: (m[1] ?? m[2]).trim() }; },
      renderer: (t: any) => `<div class="math">${tex(t.text, true)}</div>` },
    { name: 'mathInline', level: 'inline',
      start: (s: string) => s.match(/\$|\\\(/)?.index,
      // $…$ must not start/end with a space and must not be followed by a digit (so "$5 and $10" stays text).
      tokenizer(s: string) { const m = s.match(/^(?:\$\$([^$]+?)\$\$|\$(?=\S)([^$\n]+?)(?<=\S)\$(?!\d)|\\\(([\s\S]+?)\\\))/); if (m) return { type: 'mathInline', raw: m[0], text: m[1] ?? m[2] ?? m[3], display: !!m[1] }; },
      renderer: (t: any) => tex(t.text, t.display) },
  ],
});

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids) if (kid != null && kid !== false) el.append(kid as any);
  return el;
}

export function md(src: string): string {
  const html = marked.parse(src, { async: false, gfm: true }) as string;
  return DOMPurify.sanitize(html, { ADD_TAGS: ['details', 'summary'], ADD_ATTR: ['target', 'aria-hidden'] });
}

export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
}

export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function toast(msg: string, kind: 'info' | 'error' = 'info') {
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 8000 : 3500);
}

export function spinner(label: string) {
  return h('div', { class: 'loading' }, h('span', { class: 'spin' }), h('span', {}, label));
}

/** Render an error box with an optional retry button. */
export function errorBox(message: string, retry?: () => void) {
  return h('div', { class: 'error-box' },
    h('strong', {}, 'Something went wrong. '), h('span', {}, message),
    retry ? h('button', { class: 'btn btn-small', onclick: retry }, 'Retry') : null);
}

/** Circular progress ring. */
export function ring(frac: number, size = 52, stroke = 4, color = 'var(--sage)', label?: string) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const target = Math.max(0, Math.min(1, frac));
  const wrap = h('div', { class: 'ring', style: `width:${size}px;height:${size}px` });
  wrap.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" style="fill:none;stroke:var(--line);stroke-width:${stroke}px"/><circle class="arc" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c}" style="fill:none;stroke:${color};stroke-width:${stroke}px;transition:stroke-dashoffset 1.1s cubic-bezier(.2,.7,.2,1) .15s"/></svg>`;
  const pct = h('span', { class: 'pct' }, label ?? '0%');
  wrap.append(pct);
  // Animate in once attached: arc sweeps, number counts up.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    wrap.querySelector<SVGCircleElement>('.arc')!.style.strokeDashoffset = String(c * (1 - target));
    if (label) return;
    const t0 = performance.now() + 150, end = Math.round(target * 100);
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 1100)); const e = 1 - Math.pow(1 - k, 3);
      pct.textContent = `${Math.round(end * e)}%`;
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
  return wrap;
}

export const fmtMinutes = (m: number) => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;

/** Give each child a --i index so `.stagger` children animate in one after another. */
export function stagger<T extends HTMLElement>(el: T, start = 0): T {
  el.classList.add('stagger');
  [...el.children].forEach((c, i) => (c as HTMLElement).style.setProperty('--i', String(start + i)));
  return el;
}

/**
 * Re-render streamed Markdown without flicker: blocks that already existed keep their DOM
 * state, newly arrived blocks fade/blur in, and a caret follows the end of the text.
 */
export function streamRender(el: HTMLElement, html: string, done = false) {
  const before = el.children.length;
  el.innerHTML = html;
  [...el.children].forEach((c, i) => { if (i >= Math.max(0, before - 1) && i >= before) c.classList.add('stream-new'); });
  // Put the typing caret on the deepest last text element (inside lists, quotes, etc.).
  el.classList.remove('caret');
  if (done) return;
  let last: Element | null = el.lastElementChild;
  while (last?.lastElementChild && !/^(PRE|TABLE|svg|CODE|STRONG|EM|A|SPAN)$/i.test(last.lastElementChild.tagName)) last = last.lastElementChild;
  if (last && !/^(PRE|TABLE)$/.test(last.tagName)) last.classList.add('caret-inline');
}

export function skeletonLines(n = 7) {
  const widths = [96, 100, 88, 100, 72, 94, 60, 100, 83];
  return h('div', { class: 'skeleton-lines' }, h('div', { class: 'skeleton h' }),
    ...Array.from({ length: n }, (_, i) => h('div', { class: 'skeleton', style: `width:${widths[i % widths.length]}%;animation-delay:0s,${i * 60}ms` })));
}

export const thinking = () => h('span', { class: 'thinking', 'aria-label': 'Working' }, h('i'), h('i'), h('i'));
