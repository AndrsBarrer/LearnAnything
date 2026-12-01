import { app, setCrumbs } from '../main';
import { api, followJob, type JobEvent } from '../api';
import { h, md, errorBox, spinner, toast, streamRender, skeletonLines, stagger } from '../util';
import { icon } from '../icons';
import { renderDiagram, figure } from '../figures';
import { verificationBadge, stateBadge, sourcesList } from './course';
import { computeStates } from '../../../server/state';
import { initHighlight } from '../highlight';
import { renderNodeQuiz } from './quiz';
import type { CourseMeta, Lesson, Note, Progress, Tree, Visual } from '../../../server/types';

/** Turn [n] citations into links to the nth source in the lesson's Sources list. */
function linkCitations(html: string, sources: string[]): string {
  return html.split(/(<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>|<a [\s\S]*?<\/a>)/).map((part, i) => i % 2 ? part :
    part.replace(/(?<!\w)\[(\d{1,2})\](?!\()/g, (m, n) => {
      const url = sources[+n - 1];
      return url ? `<a class="cite" href="${url}" target="_blank" rel="noopener" title="${url}">${n}</a>` : m;
    })).join('');
}

export function lessonHtml(markdown: string): { html: string; sources: string[] } {
  const src = markdown.replace(/^\s*\[\[visual:([\w-]+)\]\]\s*$/gm, (_m, k) => `\n<div data-visual="${k}"></div>\n`);
  const sec = markdown.split(/^## Sources\s*$/m)[1] ?? '';
  const sources = [...sec.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map(x => x[1]);
  return { html: linkCitations(md(src), sources), sources };
}

export async function renderLesson(slug: string, nodeId: string, openQuiz = false) {
  let stopped = false;
  const course = await api<{ meta: CourseMeta; tree: Tree; progress: Progress }>(`/courses/${slug}`).catch(e => { app.append(errorBox(e.message)); return null; });
  if (!course?.tree) return;
  const node = course.tree.nodes.find(n => n.id === nodeId);
  if (!node) { app.append(errorBox('This step no longer exists in the path.')); return; }
  setCrumbs([course.meta.topic, `#/c/${slug}`], [node.title]);

  const states = computeStates(course.tree, course.progress);
  const idx = course.tree.nodes.findIndex(n => n.id === nodeId) + 1;
  const prose = h('div', { class: 'prose', 'data-origin': 'lesson' });
  const status = h('div');
  const notesBox = h('div', { class: 'notes' });
  const quizBox = h('div', { id: 'quiz' });
  const toc = h('nav', { class: 'toc', 'aria-label': 'Contents' });
  const progressBar = h('div', { class: 'read-progress' });
  const article = h('article', { class: 'lesson' },
    h('div', { class: 'lesson-top' },
      h('a', { class: 'back', href: `#/c/${slug}` }, icon('arrowLeft', 15), 'Learning path'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn btn-small btn-ghost', onclick: () => hl.open(), title: 'Your questions and answers about this lesson' }, icon('sparkle', 15), 'Explanations')),
    h('div', { class: 'lesson-eyebrow' }, h('span', { class: 'eyebrow accent' }, course.tree.stage === 'validated' ? `Step ${idx} of ${course.tree.nodes.length}` : `Step ${idx}`), stateBadge(states[nodeId])),
    status, prose,
    h('div', { class: 'end-card' },
      h('div', {}, h('h3', {}, 'Ready to check yourself?'), h('p', {}, '6 questions · 70% to unlock the next step')),
      h('button', { class: 'btn btn-accent btn-large', onclick: () => showQuiz() }, 'Start the quiz', icon('arrowRight', 16))),
    h('div', { class: 'end-actions' },
      h('button', { class: 'btn btn-small btn-ghost', onclick: () => { if (confirm('Rewrite this lesson? The current version and its diagrams will be replaced.')) generate(true); } }, icon('refresh', 14), 'Rewrite lesson')),
    quizBox, notesBox,
    h('div', { class: 'sources-block' },
      h('details', { class: 'quiet' }, h('summary', {}, `Validated sources for this step (${node.sources.length})`), sourcesList(node))));
  const scroll = h('div', { class: 'lesson-scroll' }, h('div', { class: 'lesson-grid' }, toc, article, h('div')));
  const layout = h('div', { class: 'lesson-layout' }, scroll);
  app.append(layout, progressBar);

  // Meta line right under the title (inserted after h1 once the lesson renders)
  const metaLine = () => h('div', { class: 'lesson-meta' },
    h('span', {}, icon('clock', 15), `${node.estimatedMinutes} min`),
    verificationBadge(node, course.tree.validation?.mode === 'on-demand'));

  const hl = initHighlight({ slug, nodeId, layout, scroll, onNotesChanged: () => loadNotes() });

  // Reading progress + table-of-contents scroll spy
  const onScroll = () => {
    const max = scroll.scrollHeight - scroll.clientHeight;
    progressBar.style.width = `${max > 0 ? (100 * scroll.scrollTop) / max : 0}%`;
    const hs = [...prose.querySelectorAll('h2')];
    let active = hs[0];
    for (const x of hs) if (x.getBoundingClientRect().top < 160) active = x;
    toc.querySelectorAll('a').forEach(a => a.classList.toggle('on', a.getAttribute('data-id') === active?.id));
  };
  scroll.addEventListener('scroll', onScroll, { passive: true });

  function buildToc() {
    const hs = [...prose.querySelectorAll('h2')];
    hs.forEach((x, i) => { x.id = `s-${i}`; if (/^sources$/i.test(x.textContent?.trim() ?? '')) x.classList.add('sources-heading'); });
    toc.replaceChildren(h('div', { class: 'eyebrow' }, 'In this lesson'),
      ...hs.map(x => h('a', { href: '#', 'data-id': x.id, onclick: (e: Event) => { e.preventDefault(); x.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, x.textContent ?? '')));
    onScroll();
  }

  let lessonRef: Lesson | null = null;
  function fillVisuals(lesson: Lesson) {
    lessonRef = lesson;
    lesson.visuals.forEach((v, i) => {
      const slot = prose.querySelector<HTMLElement>(`[data-visual="${v.key}"]`);
      if (!slot || slot.dataset.state === v.status) return;
      slot.dataset.state = v.status;
      const label = `Figure ${i + 1}.`;
      const redraw = h('button', { class: 'icon-btn', title: 'Draw this diagram again', onclick: async () => {
        try { const { jobId } = await api(`/courses/${slug}/nodes/${nodeId}/visuals/${v.key}/redraw`, { body: {} }); v.status = 'pending'; fillVisuals(lessonRef!); follow(jobId); }
        catch (e) { toast((e as Error).message, 'error'); }
      } }, icon('refresh', 15));
      if (v.status === 'ready') {
        renderDiagram(`/api/courses/${slug}/diagrams/${v.file}?v=${Date.now()}`)
          .then(el => slot.replaceChildren(figure(v.caption, el, reviewNote(v), redraw, label)))
          .catch(e => slot.replaceChildren(figure(v.caption, errorBox(e.message), undefined, redraw, label)));
      } else if (v.status === 'failed') {
        slot.replaceChildren(figure(v.caption, h('div', { class: 'pending' }, `This diagram couldn’t be drawn: ${v.error ?? 'unknown error'}`), undefined, redraw, label));
      } else {
        slot.replaceChildren(figure(v.caption, h('div', { class: 'pending' }, spinner(`Drawing: ${v.idea}`)), undefined, undefined, label));
      }
    });
  }
  const reviewNote = (v: Visual) => v.review?.finalIssues.length ? `Render check still flags: ${v.review.finalIssues.slice(0, 2).join(' ')}` : undefined;

  function showLesson(lesson: Lesson, animate = false) {
    prose.classList.remove('caret');
    prose.innerHTML = lessonHtml(lesson.markdown).html;
    if (animate) { prose.classList.remove('appear'); void prose.offsetWidth; prose.classList.add('appear'); }
    prose.querySelectorAll('a[href^="http"]').forEach(a => a.setAttribute('target', '_blank'));
    prose.querySelector('h1')?.after(metaLine());
    if (node!.verification.status !== 'verified') {
      prose.querySelector('.lesson-meta')?.after(h('div', { class: 'callout warn' }, icon('alert', 18),
        h('span', {}, 'Not fully verified. Read critically.')));
    }
    fillVisuals(lesson);
    buildToc();
  }

  async function generate(regenerate = false) {
    status.replaceChildren(h('div', { class: 'writing-status' }, spinner(regenerate ? 'Rewriting the lesson…' : 'Reading the sources and writing your lesson…')));
    try {
      const { jobId } = await api(`/courses/${slug}/nodes/${nodeId}/lesson`, { body: { regenerate } });
      await follow(jobId);
    } catch (e) { status.replaceChildren(errorBox((e as Error).message, () => generate(regenerate))); }
  }

  async function follow(jobId: string) {
    let text = ''; let raf = 0; let lesson: Lesson | null = lessonRef;
    const label = h('span', {}, 'Reading sources…');
    const reads = h('div', { class: 'reads' });
    const box = h('div', { class: 'writing-status' }, h('div', { class: 'loading' }, h('span', { class: 'spin' }), label), reads);
    if (lesson) label.textContent = 'Redrawing diagrams…';
    status.replaceChildren(box);
    if (!lesson) prose.replaceChildren(skeletonLines(9));
    const onEvent = (e: JobEvent) => {
      if (stopped) return;
      if (e.t === 'progress' && e.phase === 'checking') label.textContent = 'Checking this step against real sources first…';
      if (e.t === 'progress' && e.phase === 'paused') label.textContent = `Usage limit reached. Paused until ${new Date(e.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then continuing automatically.`;
      if (e.t === 'tool') { if (!lesson && !prose.querySelector('.skeleton-lines') && !text) prose.replaceChildren(skeletonLines(9)); let d = e.detail; try { d = new URL(e.detail).hostname.replace(/^www\./, ''); } catch {} reads.append(h('span', {}, icon('file', 12), d)); }
      if (e.t === 'text' && e.stream === 'lesson') {
        text += e.d;
        if (!raf) raf = requestAnimationFrame(() => {
          raf = 0;
          const start = text.search(/^# /m);
          if (start < 0) return;
          if (prose.querySelector('.skeleton-lines')) prose.replaceChildren();
          streamRender(prose, md(text.slice(start).split('```visuals')[0].replace(/^\s*\[\[visual:[\w-]+\]\]\s*$/gm, '')));
          label.textContent = 'Writing…';
        });
      }
      if (e.t === 'progress' && e.phase === 'lesson-saved') {
        lesson = e.lesson; cancelAnimationFrame(raf); showLesson(lesson!);
        if (lesson!.visuals.length) { label.textContent = `Drawing ${lesson!.visuals.length} diagrams. They’ll appear as each one passes its render check.`; reads.replaceChildren(); }
        else status.replaceChildren();
      }
      if (e.t === 'progress' && e.phase === 'visual-status' && lesson) {
        const slot = prose.querySelector(`[data-visual="${e.key}"] .pending .loading span:last-child`);
        const v = lesson.visuals.find(x => x.key === e.key);
        if (slot && v) slot.textContent = `${e.status[0].toUpperCase()}${e.status.slice(1)}: ${v.idea}`;
      }
      if (e.t === 'progress' && e.phase === 'visual-done' && lesson) {
        const i = lesson.visuals.findIndex(v => v.key === e.visual.key);
        if (i >= 0) lesson.visuals[i] = e.visual;
        fillVisuals(lesson);
      }
    };
    const final = await followJob(jobId, onEvent);
    if (stopped) return;
    status.replaceChildren();
    showLesson(final);
  }

  async function loadNotes() {
    const { notes } = await api<{ notes: Note[] }>(`/courses/${slug}/nodes/${nodeId}/lesson`);
    notesBox.replaceChildren();
    if (!notes.length) return;
    notesBox.append(h('div', { class: 'notes-head appear' }, h('h3', {}, 'Your notes'), h('span', { class: 'stat' }, String(notes.length))));
    for (const n of notes) {
      notesBox.append(h('div', { class: 'note', 'data-origin': 'note' },
        h('div', { class: 'sel' }, h('b', {}, n.action), `“${n.selection.slice(0, 140)}${n.selection.length > 140 ? '…' : ''}”`),
        h('div', { html: md(n.content) }),
        h('button', { class: 'icon-btn del', title: 'Delete note', onclick: async () => {
          try { await api(`/courses/${slug}/nodes/${nodeId}/notes/${n.id}`, { method: 'DELETE' }); loadNotes(); }
          catch (e) { toast((e as Error).message, 'error'); }
        } }, icon('trash', 15))));
    }
  }

  function showQuiz() {
    renderNodeQuiz(quizBox, slug, nodeId);
    setTimeout(() => quizBox.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  }

  // Initial load
  try {
    const { lesson, jobId } = await api<{ lesson: Lesson | null; jobId: string | null }>(`/courses/${slug}/nodes/${nodeId}/lesson`);
    loadNotes();
    if (jobId) {
      if (lesson) showLesson(lesson); // e.g. a diagram is being redrawn: show the text meanwhile
      follow(jobId).catch(e => status.replaceChildren(errorBox(e.message, () => generate())));
    }
    else if (!lesson || lesson.visuals.some(v => v.status === 'pending')) {
      if (lesson) showLesson(lesson);
      generate();
    } else {
      showLesson(lesson, true);
      if (states[nodeId] !== 'mastered' && states[nodeId] !== 'in-progress') api(`/courses/${slug}/nodes/${nodeId}/start`, { body: {} }).catch(() => {});
    }
    if (openQuiz) showQuiz();
  } catch (e) { status.replaceChildren(errorBox((e as Error).message, () => location.reload())); }

  return () => { stopped = true; hl.destroy(); progressBar.remove(); };
}
