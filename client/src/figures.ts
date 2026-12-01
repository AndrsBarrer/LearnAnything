import { h, sanitizeSvg, md } from './util';

let figSeq = 0;

/** Give every id in an SVG a unique prefix so several inline diagrams can't clash. */
function namespaceIds(svg: string): string {
  const p = `f${++figSeq}-`;
  const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  let out = svg;
  for (const id of new Set(ids)) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`id="${esc}"`, 'g'), `id="${p}${id}"`)
      .replace(new RegExp(`url\\(#${esc}\\)`, 'g'), `url(#${p}${id})`)
      .replace(new RegExp(`href="#${esc}"`, 'g'), `href="#${p}${id}"`)
      .replace(new RegExp(`#${esc}([\\s{,.:>])`, 'g'), `#${p}${id}$1`); // CSS selectors in <style>
  }
  return out;
}

/** Draw a diagram's strokes in (and fade its labels) the first time it scrolls into view. */
function revealOnView(box: HTMLElement) {
  const io = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting)) return;
    io.disconnect();
    const shapes = [...box.querySelectorAll<SVGGeometryElement>('path, line, polyline, polygon, circle, ellipse, rect')]
      .filter(el => el.getAttribute('width') !== '100%' && !el.closest('marker, defs'));
    const animated: SVGGeometryElement[] = [];
    shapes.forEach((el, i) => {
      const cs = getComputedStyle(el);
      const stroked = cs.stroke !== 'none' && parseFloat(cs.strokeWidth) > 0;
      const delay = Math.min(i * 18, 700);
      if (stroked && (cs.strokeDasharray === 'none' || !cs.strokeDasharray) && typeof el.getTotalLength === 'function') {
        let len = 0; try { len = el.getTotalLength(); } catch {}
        if (len > 0) {
          el.style.strokeDasharray = `${len}`; el.style.strokeDashoffset = `${len}`;
          el.style.transition = `stroke-dashoffset .9s cubic-bezier(.2,.7,.2,1) ${delay}ms, fill-opacity .6s ease ${delay + 300}ms`;
          if (cs.fill !== 'none') el.style.fillOpacity = '0';
          animated.push(el); return;
        }
      }
      el.style.opacity = '0'; el.style.transition = `opacity .6s ease ${delay}ms`; animated.push(el);
    });
    requestAnimationFrame(() => requestAnimationFrame(() => {
      box.classList.remove('pre-reveal'); box.classList.add('revealing');
      animated.forEach(el => { el.style.strokeDashoffset = '0'; el.style.fillOpacity = ''; el.style.opacity = ''; });
      // Restore the original stroke styles once drawn, so dashes/hover stay exact.
      setTimeout(() => animated.forEach(el => { el.style.strokeDasharray = ''; el.style.strokeDashoffset = ''; el.style.transition = ''; }), 2000);
    }));
  }, { threshold: 0.25 });
  io.observe(box);
}

/** Load a diagram file and render it: inline when static, sandboxed iframe when it has a script. */
export async function renderDiagram(url: string): Promise<HTMLElement> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Diagram failed to load (${res.status})`);
  const svg = await res.text();
  if (/<script[\s>]/i.test(svg)) {
    const vb = svg.match(/viewBox="[\d.\s-]*?([\d.]+)\s+([\d.]+)"/);
    const ratio = vb ? +vb[2] / +vb[1] : 0.6;
    const frame = h('iframe', { sandbox: 'allow-scripts', title: 'Interactive diagram', loading: 'lazy' }) as HTMLIFrameElement;
    frame.srcdoc = `<!doctype html><html><head><style>html,body{margin:0;background:#fff;font-family:Inter,system-ui,sans-serif}svg{width:100%;height:auto;display:block}</style></head><body>${svg}</body></html>`;
    const fit = () => (frame.style.height = `${Math.round(frame.clientWidth * ratio) + 4}px`);
    requestAnimationFrame(fit); new ResizeObserver(fit).observe(frame);
    return h('div', { class: 'frame' }, frame);
  }
  const box = h('div', { class: 'frame zoomable pre-reveal', title: 'Click to enlarge' });
  box.innerHTML = sanitizeSvg(namespaceIds(svg));
  revealOnView(box);
  box.addEventListener('click', () => {
    if (window.getSelection()?.toString()) return;
    const big = h('div', { class: 'frame' }); big.innerHTML = sanitizeSvg(namespaceIds(svg));
    const overlay = h('div', { class: 'lightbox', role: 'dialog', 'aria-label': 'Diagram', onclick: () => overlay.remove() }, big);
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { overlay.remove(); document.removeEventListener('keydown', esc); } };
    document.addEventListener('keydown', esc);
    document.body.append(overlay);
  });
  return box;
}

export function figure(caption: string, body: Node, note?: string, actions?: Node, label?: string) {
  return h('figure', { class: 'figure' }, body,
    h('div', { class: 'cap' },
      h('figcaption', { 'data-origin': 'caption', html: (label ? `<span class="fig-n">${label}</span>` : '') + md(caption).replace(/^<p>|<\/p>\s*$/g, '') }),
      actions ?? null),
    note ? h('div', { class: 'stat', style: 'font-size:12px;padding:4px 12px 0' }, note) : null);
}
