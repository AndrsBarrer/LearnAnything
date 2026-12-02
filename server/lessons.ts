import fs from 'node:fs';
import { runAgent } from './agent.js';
import { makeDiagram } from './diagrams.js';
import { CONCURRENCY } from './config.js';
import { currentMode } from './usage.js';
import type { JobCtx } from './jobs.js';
import { courseContext } from './planner.js';
import { coursePath, store, writeText } from './store.js';
import type { Lesson, TreeNode, Visual } from './types.js';
import { checkUrl, pMap, siteOf, cachedPageText } from './urlcheck.js';
import { contributeFrom, takeLesson } from './library.js';

const KINDS = new Set(['svg', 'svg-interactive', 'mermaid']);

/** Up to 4 validated sources with readable text (from the link-check cache, or fetched now). */
async function sourceExcerpts(node: TreeNode) {
  const out: { n: number; url: string; text: string }[] = [];
  await pMap(node.sources.slice(0, 5).map((s, i) => ({ s, n: i + 1 })), 5, async ({ s, n }) => {
    let text = cachedPageText(s.url);
    if (!text) { await checkUrl(s.url); text = cachedPageText(s.url); }
    if (text && text.length > 500) out.push({ n, url: s.url, text: text.slice(0, 9000) });
  });
  return out.sort((a, b) => a.n - b.n).slice(0, 4);
}

export function nodeContext(slug: string, node: TreeNode) {
  const tree = store.tree(slug)!;
  const byId = new Map(tree.nodes.map(n => [n.id, n]));
  const next = tree.nodes.filter(n => n.prerequisites.includes(node.id)).map(n => n.title);
  return [
    `Node: ${node.title}`,
    `Summary: ${node.summary}`,
    `Key concepts: ${node.keyConcepts.join('; ')}`,
    `Already mastered prerequisites: ${node.prerequisites.map(p => byId.get(p)?.title ?? p).join('; ') || 'none'}`,
    `This prepares the learner for: ${next.join('; ') || (node.isGoal ? '(this is the goal)' : 'the later steps of the course')}`,
    `Verification status of this node: ${node.verification.status}${node.verification.status === 'unverified' ? ' (tell the learner this topic could not be fully verified against 2 independent sources)' : ''}`,
    node.verification.corrections?.length ? `A fact-checker asked for these corrections to this step; follow them (scope, naming, emphasis):\n- ${node.verification.corrections.join('\n- ')}` : '',
  ].join('\n');
}

export function sourcesBlock(node: TreeNode) {
  return node.sources.map((s, i) => `${i + 1}. ${s.title || s.url} (${s.publisher ?? s.kind}): ${s.url}\n   Supports: ${s.supports}`).join('\n') || '(no validated sources; say so in the lesson and be extra careful)';
}

/** Split the lesson markdown and its ```visuals spec block. */
function parseLesson(text: string): { markdown: string; visuals: Visual[] } {
  let markdown = text;
  let specs: any[] = [];
  const m = text.match(/```visuals\s*([\s\S]*?)```/);
  if (m) {
    markdown = text.replace(m[0], '').trim();
    try { specs = JSON.parse(m[1]); } catch { specs = []; }
  }
  // Drop any preamble before the first heading (e.g. "I'll read the sources first").
  const h1 = markdown.search(/^# /m);
  if (h1 > 0) markdown = markdown.slice(h1);
  const markers = new Set([...markdown.matchAll(/\[\[visual:([\w-]+)\]\]/g)].map(x => x[1]));
  const visuals: Visual[] = specs
    .filter(s => s && markers.has(s.key) && s.idea)
    .slice(0, 5)
    .map(s => ({ key: String(s.key), idea: String(s.idea), content: String(s.content ?? s.idea), kind: KINDS.has(s.kind) ? s.kind : 'svg', caption: String(s.caption ?? ''), status: 'pending' as const }));
  const keep = new Set(visuals.map(v => v.key));
  markdown = markdown.replace(/^\s*\[\[visual:([\w-]+)\]\]\s*$/gm, (all, k) => (keep.has(k) ? `[[visual:${k}]]` : ''));
  return { markdown, visuals };
}

/** Check the lesson's cited links load; mark any that don't instead of hiding the fact. */
async function checkLessonLinks(markdown: string, node: TreeNode, ctx: JobCtx) {
  const sec = markdown.split(/^## Sources\s*$/m)[1] ?? '';
  const links = [...sec.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map(x => x[1]);
  const validated = new Set(node.sources.map(s => s.url));
  const validatedSites = new Set(node.sources.map(s => siteOf(s.url)));
  const results = await pMap(links, 4, async url => ({ url, check: validated.has(url) ? { ok: true } : await checkUrl(url) }));
  let out = markdown;
  for (const { url, check } of results) {
    if (!check.ok) {
      ctx.log(`Lesson cites a link that did not load: ${url}`, 'warn');
      out = out.replace(`](${url})`, `](${url}) *(this link did not load when checked)*`);
    } else if (!validated.has(url) && !validatedSites.has(siteOf(url))) {
      ctx.log(`Lesson cites a source outside the validated set: ${url}`, 'warn');
    }
  }
  return { markdown: out, sourcesUsed: links };
}

export async function generateLesson(slug: string, nodeId: string, ctx: JobCtx, opts: { regenerate?: boolean } = {}): Promise<Lesson> {
  const meta = store.meta(slug)!;
  const tree = store.tree(slug)!;
  const node = tree.nodes.find(n => n.id === nodeId);
  if (!node) throw new Error('Node not found');

  let lesson = opts.regenerate ? null : store.lesson(slug, nodeId);
  if (!lesson && node.verification.status === 'pending') {
    // Steps are checked as you go: this one hasn't been yet. Check it before writing from its sources.
    const { checkNode } = await import('./validate.js');
    const checked = await checkNode(slug, nodeId, ctx, { urgent: true });
    if (checked) Object.assign(node, { verification: checked.verification, sources: checked.sources });
  }
  // A course from the shared library takes the step's lesson from it instead of writing one
  // (its fact-check, just above, came from the library too).
  if (!lesson && !opts.regenerate) {
    lesson = takeLesson(slug, nodeId);
    if (lesson) {
      ctx.log('This lesson was already written for the shared library: copied, no new writing needed.');
      ctx.emit({ t: 'progress', phase: 'lesson-saved', lesson });
    }
  }
  if (!lesson) {
    ctx.emit({ t: 'progress', phase: 'writing' });
    // Fast path: use the text of source pages the app already downloaded while checking links,
    // so the writer can start immediately instead of fetching pages itself.
    const excerpts = await sourceExcerpts(node);
    const fast = excerpts.length >= 2;
    ctx.log(fast ? `Using ${excerpts.length} source texts already on hand.` : 'Source texts not cached; the writer will fetch them.');
    const mode = currentMode();
    const r = await runAgent({
      role: 'lesson',
      systemExtra: mode === 'lean' ? 'VISUALS: choose exactly 1 visual (the single most valuable idea), or 0 if nothing truly benefits.'
        : mode === 'balanced' ? 'VISUALS: choose 1 to 3 visuals.' : undefined,
      tools: fast ? [] : ['WebFetch'],
      maxTurns: fast ? 3 : 20,
      prompt: `Course context:\n${courseContext(meta)}\n\n${nodeContext(slug, node)}\n\nValidated sources for this node:\n${sourcesBlock(node)}\n\n` +
        (fast
          ? `SOURCE TEXTS (extracted from the pages above; ground the lesson in these and cite them by number):\n${excerpts.map(e => `<source n="${e.n}" url="${e.url}">\n${e.text}\n</source>`).join('\n\n')}\n\nYou already have the source texts; do not fetch anything. `
          : 'Read at least 2 of the sources with WebFetch before writing. ') +
        `Write the lesson now. Start immediately with the "# " title line. Output only the lesson Markdown followed by the visuals block.`,
      onText: d => ctx.emit({ t: 'text', d, stream: 'lesson' }),
      onTool: (name, input: any) => ctx.emit({ t: 'tool', name, detail: String(input?.url ?? '').slice(0, 160) }),
      signal: ctx.signal,
    });
    const parsed = parseLesson(r.text);
    if (parsed.markdown.length < 400) throw new Error('Lesson writer returned too little content.');
    const fetched = r.toolCalls.filter(c => c.name === 'WebFetch').length;
    if (fetched < 1) ctx.log('Warning: the lesson writer did not open any source pages.', 'warn');
    const checked = await checkLessonLinks(parsed.markdown, node, ctx);
    lesson = { nodeId, markdown: checked.markdown, visuals: parsed.visuals, sourcesUsed: checked.sourcesUsed, createdAt: new Date().toISOString() };
    store.saveLesson(slug, lesson);
    ctx.emit({ t: 'progress', phase: 'lesson-saved', lesson });
  }

  // Diagrams (resume any that are still pending or failed). Redraw requests that arrive while
  // this runs are written to disk as 'pending', so re-read between passes and merge on save.
  const saveVisual = (v: Visual) => {
    const onDisk = store.lesson(slug, nodeId) ?? lesson!;
    const i = onDisk.visuals.findIndex(x => x.key === v.key);
    if (i >= 0) onDisk.visuals[i] = v;
    store.saveLesson(slug, onDisk);
    lesson = onDisk;
  };
  const started = new Set<string>();
  for (let pass = 0; pass < 4; pass++) {
    const current = store.lesson(slug, nodeId) ?? lesson;
    const todo = current.visuals.filter(v => v.status === 'pending' || (v.status === 'failed' && !started.has(v.key)));
    if (!todo.length) break;
    ctx.log(`Drawing ${todo.length} diagram(s)…`);
    await pMap(todo, CONCURRENCY[currentMode()].diagrams, async v => {
      started.add(v.key);
      const id = `${nodeId}-${v.key}`;
      try {
        const out = await makeDiagram(v, current.markdown, { id: `${slug}-${id}`, signal: ctx.signal, onStatus: s => ctx.emit({ t: 'progress', phase: 'visual-status', key: v.key, status: s }) });
        const file = `${id}.svg`;
        writeText(coursePath(slug, 'diagrams', file), out.svg);
        Object.assign(v, { status: 'ready', file, review: out.review, error: undefined });
      } catch (e) {
        Object.assign(v, { status: 'failed', error: (e as Error).message });
        ctx.log(`Diagram "${v.idea}" failed: ${(e as Error).message}`, 'warn');
      }
      saveVisual(v);
      ctx.emit({ t: 'progress', phase: 'visual-done', visual: v });
    });
  }
  lesson = store.lesson(slug, nodeId) ?? lesson;
  contributeFrom(slug);
  return lesson;
}

export function diagramFile(slug: string, file: string) {
  const p = coursePath(slug, 'diagrams', file);
  return fs.existsSync(p) ? p : null;
}
