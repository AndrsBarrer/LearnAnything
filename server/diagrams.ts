import fs from 'node:fs';
import path from 'node:path';
import { runAgent } from './agent.js';
import { getBrowser } from './browser.js';
import { AGENT_CWD, ROOT } from './config.js';
import type { Visual } from './types.js';
import { mark } from './diag.js';
import { currentMode } from './usage.js';

const MAX_FIX_PASSES = 2;
const fontFile = (w: number) => path.join(ROOT, 'node_modules/@fontsource/inter/files', `inter-latin-${w}-normal.woff2`);
let fontCss: string | null = null;
function fonts() {
  if (!fontCss) fontCss = [400, 500, 600].map(w =>
    `@font-face{font-family:Inter;font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(fontFile(w)).toString('base64')}) format('woff2')}`).join('\n');
  return fontCss;
}

// tsx/esbuild wraps functions in __name(); define it inside the page so page.evaluate(fn) works.
const SHIM = 'window.__name = window.__name || ((f) => f)';

export interface CheckResult { issues: string[]; png: string; width: number; height: number }

/** Strip anything that could reach outside the diagram. */
export function cleanSvg(svg: string): string {
  return svg
    .replace(/<\?xml[^>]*>/g, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s(xlink:)?href\s*=\s*"(?!#)[^"]*"/gi, '')
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, m => (/onclick|oninput|onchange|onpointer|onmouse|onkey/i.test(m) ? m : '')) // keep UI handlers for interactive diagrams
    .trim();
}

export function extractBlock(text: string, lang: 'svg' | 'mermaid'): string | null {
  const m = text.match(new RegExp('```' + lang + '\\s*([\\s\\S]*?)```', 'i'));
  if (m) return m[1].trim();
  if (lang === 'svg') { const s = text.match(/<svg[\s\S]*<\/svg>/i); if (s) return s[0]; }
  return null;
}

/** Render Mermaid to SVG in headless Chrome with the style-guide palette. */
export async function mermaidToSvg(src: string): Promise<string> {
  const b = await getBrowser();
  const page = await b.newPage();
  try {
    await page.setContent(`<html><head><style>${fonts()}</style></head><body></body></html>`);
    await page.addScriptTag({ path: path.join(ROOT, 'node_modules/mermaid/dist/mermaid.min.js') });
    await page.evaluate(SHIM);
    const svg = await page.evaluate(async (code: string) => {
      const m = (window as any).mermaid;
      m.initialize({
        startOnLoad: false, theme: 'base', securityLevel: 'strict', fontFamily: 'Inter, system-ui, sans-serif',
        // Plain SVG <text> labels: foreignObject (HTML labels) is stripped for safety.
        htmlLabels: false, flowchart: { htmlLabels: false }, class: { htmlLabels: false }, state: { htmlLabels: false } as any,
        themeVariables: {
          fontFamily: 'Inter, system-ui, sans-serif', fontSize: '14px', background: '#FFFFFF',
          primaryColor: '#E3EAF2', primaryBorderColor: '#2F5779', primaryTextColor: '#1F1E1B',
          secondaryColor: '#E5ECDF', secondaryBorderColor: '#46613C', secondaryTextColor: '#1F1E1B',
          tertiaryColor: '#F5EAD2', tertiaryBorderColor: '#7D5810', tertiaryTextColor: '#1F1E1B',
          lineColor: '#66645C', textColor: '#1F1E1B', noteBkgColor: '#EAE5F3', noteBorderColor: '#574687',
          actorBkg: '#E3EAF2', actorBorder: '#2F5779', signalColor: '#66645C', labelBackground: '#FFFFFF',
        },
      });
      const { svg } = await m.render('d' + Math.random().toString(36).slice(2), code);
      return svg as string;
    }, src);
    // Mermaid sets max-width inline and no background; add the paper background.
    return svg.replace(/<svg([^>]*)>/, (_m, a) => `<svg${a.replace(/style="[^"]*"/, '')}><rect width="100%" height="100%" fill="#FFFFFF"/>`);
  } finally { await page.close(); }
}

/** Render an SVG at its natural size, screenshot it, and run automated layout checks. */
export async function renderAndCheck(svg: string, pngPath: string): Promise<CheckResult> {
  mark(`render-check ${svg.length}b`);
  const b = await getBrowser();
  const page = await b.newPage({ viewport: { width: 900, height: 700 }, deviceScaleFactor: 2 });
  try {
    await page.setContent(`<!doctype html><html><head><style>${fonts()} body{margin:0;background:#fff} #wrap{display:inline-block} #wrap svg{display:block}</style></head><body><div id="wrap">${svg}</div></body></html>`);
    await page.waitForTimeout(150);
    await page.evaluate(SHIM);
    const result = await page.evaluate(() => {
      const issues: string[] = [];
      const svgEl = document.querySelector('#wrap svg') as SVGSVGElement | null;
      if (!svgEl) return { issues: ['No <svg> root element.'], width: 0, height: 0 };
      const vb = svgEl.viewBox.baseVal;
      const natW = vb && vb.width ? vb.width : svgEl.getBoundingClientRect().width || 720;
      const natH = vb && vb.height ? vb.height : svgEl.getBoundingClientRect().height || 480;
      if (!vb || !vb.width) issues.push('Root <svg> has no viewBox.');
      if (natW > 960 || natH > 720) issues.push(`viewBox ${natW}×${natH} is larger than the 720×480 guideline.`);
      // Show it at natural size so 1 user unit = 1 CSS px.
      svgEl.setAttribute('width', String(Math.min(natW, 880))); svgEl.setAttribute('height', String(natH * Math.min(1, 880 / natW)));
      const scale = Math.min(1, 880 / natW);
      const box = svgEl.getBoundingClientRect();

      const texts = Array.from(svgEl.querySelectorAll('text')).filter(t => (t.textContent ?? '').trim());
      const rects = texts.map(t => ({ t, r: t.getBoundingClientRect(), label: (t.textContent ?? '').trim().slice(0, 40) }));

      // Tiny text
      for (const { t, label } of rects) {
        const px = parseFloat(getComputedStyle(t).fontSize) * scale;
        if (px < 11.5) issues.push(`Text "${label}" renders at ${px.toFixed(1)}px (minimum 12).`);
      }
      // Clipping
      const all = Array.from(svgEl.querySelectorAll('text, rect, circle, ellipse, path, line, polygon, polyline'))
        .filter(e => !(e.tagName === 'rect' && e.getAttribute('width') === '100%'));
      for (const e of all) {
        const r = e.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        const over = Math.max(box.left - r.left, box.top - r.top, r.right - box.right, r.bottom - box.bottom);
        if (over > 1.5) issues.push(`<${e.tagName}${e.tagName === 'text' ? ` "${(e.textContent ?? '').trim().slice(0, 30)}"` : ''}> is clipped by the viewBox edge (${over.toFixed(0)}px outside).`);
      }
      // Overlapping labels
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i].r, b2 = rects[j].r;
        const w = Math.min(a.right, b2.right) - Math.max(a.left, b2.left);
        const h = Math.min(a.bottom, b2.bottom) - Math.max(a.top, b2.top);
        if (w > 1 && h > 1) {
          const frac = (w * h) / Math.min(a.width * a.height, b2.width * b2.height);
          if (frac > 0.12) issues.push(`Labels "${rects[i].label}" and "${rects[j].label}" overlap.`);
        }
      }
      // Contrast: compare text fill with the filled shape behind its center.
      const lum = (c: string) => {
        const m = c.match(/\d+(\.\d+)?/g); if (!m) return null;
        const [r, g, b] = m.slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      for (const { t, r, label } of rects) {
        const fill = getComputedStyle(t.querySelector('tspan') ?? t).fill; // visible color lives on the tspan if present
        if (!fill || fill === 'none') continue;
        const under = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          .find(e => svgEl.contains(e) && /^(rect|circle|ellipse|polygon|path)$/.test(e.tagName)
            && getComputedStyle(e).fill !== 'none' && parseFloat(getComputedStyle(e).fillOpacity || '1') > 0.3) as Element | undefined;
        const bg = under ? getComputedStyle(under).fill : 'rgb(255, 255, 255)';
        const l1 = lum(fill), l2 = lum(bg);
        if (l1 == null || l2 == null) continue;
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        if (ratio < 4.5) issues.push(`Text "${label}" has low contrast (${ratio.toFixed(1)}:1, needs 4.5:1).`);
      }
      return { issues: [...new Set(issues)].slice(0, 25), width: natW, height: natH };
    });
    fs.mkdirSync(path.dirname(pngPath), { recursive: true });
    const elh = await page.$('#wrap svg');
    if (elh) await elh.screenshot({ path: pngPath });
    return { ...result, png: pngPath };
  } finally { await page.close(); }
}

export interface DiagramOutcome { svg: string; review: NonNullable<Visual['review']> }

/** Generate → render → look → fix (≤2 passes). Returns final SVG. */
export async function makeDiagram(spec: Pick<Visual, 'idea' | 'content' | 'kind' | 'caption'>, context: string, opts: {
  id: string; signal?: AbortSignal; onStatus?: (s: string) => void;
}): Promise<DiagramOutcome> {
  const kind = spec.kind;
  const lang = kind === 'mermaid' ? 'mermaid' : 'svg';
  opts.onStatus?.('drawing');
  let src: string | null = null;
  for (let attempt = 0; attempt < 2 && !src; attempt++) {
    const r = await runAgent({
      role: 'diagram',
      prompt: `Kind: ${kind}\nIdea (the ONE thing this diagram shows): ${spec.idea}\nWhat to draw: ${spec.content}\nCaption (shown under it, outside the SVG): ${spec.caption}\n\nLesson context:\n${context.slice(0, 3000)}${attempt ? `\n\nReturn a single \`\`\`${lang} fenced block.` : ''}`,
      signal: opts.signal,
    });
    src = extractBlock(r.text, lang);
  }
  if (!src) throw new Error('Diagram agent returned no diagram.');

  const toSvg = async (s: string) => {
    const raw = kind === 'mermaid' ? await mermaidToSvg(s) : s;
    if (/<foreignObject/i.test(raw)) throw new Error('Diagram used HTML labels (foreignObject), which are not allowed.');
    return cleanSvg(raw);
  };
  let svg = await toSvg(src);
  const renders = path.join(AGENT_CWD, 'renders');
  let passes = 0; let firstIssues: string[] = []; let check: CheckResult;

  for (let pass = 0; ; pass++) {
    opts.onStatus?.(pass ? `checking fix ${pass}` : 'rendering & checking');
    check = await renderAndCheck(svg, path.join(renders, `${opts.id}-${pass}.png`));
    if (pass === 0) firstIssues = check.issues;
    const mode = currentMode();
    if (pass >= (mode === 'lean' ? 1 : MAX_FIX_PASSES)) break;
    // Looking at the screenshot is the expensive part: in lean/balanced, only do it when the
    // automatic checks found a problem.
    if (mode !== 'full' && !check.issues.length) break;
    opts.onStatus?.('reviewing render');
    const r = await runAgent({
      role: 'diagram-review',
      tools: ['Read'],
      maxTurns: 4,
      prompt: `Rendered PNG (look at it with the Read tool): ${check.png}\n\nIntended idea: ${spec.idea}\n\nAutomated check found ${check.issues.length} issue(s):\n${check.issues.map(i => `- ${i}`).join('\n') || '- none'}\n\nSource (${lang}):\n\`\`\`${lang}\n${src}\n\`\`\`${lang === 'mermaid' ? '\n\nThis is Mermaid: if it needs fixing, reply with corrected Mermaid in a ```mermaid block instead of SVG.' : ''}`,
      signal: opts.signal,
    });
    if (/^\s*OK\s*$/i.test(r.text)) break;
    const fixed = extractBlock(r.text, lang);
    if (!fixed) break;
    try { const nsvg = await toSvg(fixed); src = fixed; svg = nsvg; passes++; }
    catch { break; } // a fix that fails to render is discarded
  }
  return { svg, review: { passes, issues: firstIssues, finalIssues: check.issues } };
}
