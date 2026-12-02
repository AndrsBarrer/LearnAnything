import { app, setCrumbs } from '../main';
import { api, followJob, type JobEvent } from '../api';
import { h, errorBox, spinner, ring, fmtMinutes, stagger } from '../util';
import { icon } from '../icons';
import { renderGraph, type GraphApi } from '../graph';
import { usagePanel } from '../usage';
import { computeStates, currentNode } from '../../../server/state';
import type { CourseMeta, Progress, Tree, TreeNode, NodeState } from '../../../server/types';

interface CourseData { meta: CourseMeta; tree: Tree | null; progress: Progress; jobId: string | null; dueCount: number; asYouGo?: boolean;
  firstLesson: { nodeId: string; title: string; ready: boolean; jobId: string | null } | null }

const STATE_LABEL: Record<NodeState, string> = { locked: 'Locked', available: 'Ready to start', 'in-progress': 'In progress', mastered: 'Mastered' };
const domain = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

export function verificationBadge(n: TreeNode, onDemand = false) {
  const s = n.verification.status;
  if (s === 'pending' && onDemand) return h('span', { class: 'badge badge-pending', title: 'Each step is checked against two sources when you reach it' }, icon('shield', 13), 'Not checked yet');
  if (s === 'verified') return h('span', { class: 'badge badge-verified', title: `${n.sources.length} independent sources that loaded` }, icon('shieldCheck', 13), `Verified · ${n.sources.length} sources`);
  if (s === 'pending') return h('span', { class: 'badge badge-pending' }, 'Checking…');
  return h('span', { class: 'badge badge-unverified', title: 'Not confirmed by 2 independent sources that loaded' }, icon('alert', 13), 'Unverified');
}
export const stateBadge = (s: NodeState) => h('span', { class: `badge badge-${s}` }, STATE_LABEL[s]);

export function sourcesList(n: TreeNode) {
  return h('ol', { class: 'sources' },
    ...n.sources.map(s => h('li', {},
      h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.title || s.url),
      h('div', { class: 'domain' }, domain(s.url), s.publisher ? h('span', {}, `· ${s.publisher}`) : '', h('span', {}, `· ${s.kind.replace('-', ' ')}`)),
      s.supports ? h('div', { class: 'supports' }, s.supports) : '')),
    ...(n.verification.droppedSources ?? []).map(d => h('li', { class: 'dropped' },
      h('span', {}, domain(d.url)), h('div', { class: 'domain' }, `Dropped: it did not load (${d.reason})`))));
}

export async function renderCourse(slug: string) {
  let graph: GraphApi | null = null;
  let selected: string | null = null;
  let data: CourseData;
  let stopped = false;

  const root = h('div', { class: 'course' });
  app.append(root);
  root.append(h('div', { class: 'course-head' }, spinner('Loading course…')));

  async function load() {
    try { [data] = await Promise.all([api<CourseData>(`/courses/${slug}`), document.fonts.load('500 15.5px "Source Serif 4 Variable"').catch(() => null)]); }
    catch (e) { root.replaceChildren(h('div', { style: 'padding:32px' }, errorBox((e as Error).message, load))); return; }
    setCrumbs([data.meta.topic, `#/c/${slug}`]);
    if (data.jobId) return showPipeline(data.jobId);
    if (!data.tree || data.tree.stage !== 'validated') return showResume();
    showTree();
  }

  function head(extra: Node[] = []) {
    const t = data.tree;
    const states = t ? computeStates(t, data.progress) : {};
    const total = t?.nodes.length ?? 0;
    const mastered = Object.values(states).filter(s => s === 'mastered').length;
    const verified = t?.nodes.filter(n => n.verification.status === 'verified').length ?? 0;
    const minutesLeft = t?.nodes.filter(n => states[n.id] !== 'mastered').reduce((a, n) => a + n.estimatedMinutes, 0) ?? 0;
    return h('div', { class: 'course-head' },
      h('div', { class: 'titles' },
        h('div', { class: 'eyebrow' }, 'Learning path'),
        h('h1', {}, t?.title ?? data.meta.topic),
        t?.goalStatement ? h('div', { class: 'goal' }, t.goalStatement) : ''),
      t && t.stage === 'validated' ? h('div', { class: 'metrics' },
        ring(total ? mastered / total : 0, 52, 4),
        h('div', { class: 'metric' }, h('span', { class: 'v' }, `${mastered}/${total}`), h('span', { class: 'k' }, 'mastered')),
        h('div', { class: 'metric-sep' }),
        h('div', { class: 'metric' }, h('span', { class: 'v' }, fmtMinutes(minutesLeft)), h('span', { class: 'k' }, 'remaining')),
        h('div', { class: 'metric-sep' }),
        h('div', { class: 'metric' }, h('span', { class: 'v' }, `${verified}/${total}`), h('span', { class: 'k' }, 'steps verified'))) : '',
      ...extra);
  }

  function showTree() {
    const tree = data.tree!;
    const states = computeStates(tree, data.progress);
    const cur = currentNode(tree, data.progress, states);
    const graphWrap = h('div', { class: 'graph-wrap' },
      h('div', { class: 'legend' },
        h('span', {}, h('i', { style: 'background:var(--sky)' }), 'Ready'),
        h('span', {}, h('i', { style: 'background:var(--ochre)' }), 'In progress'),
        h('span', {}, h('i', { style: 'background:var(--sage)' }), 'Mastered'),
        h('span', {}, h('i', { style: 'background:var(--line-2)' }), 'Locked'),
        h('span', {}, h('i', { style: 'background:var(--heather)' }), 'Goal')),
      h('div', { class: 'map-tools' },
        h('button', { class: 'icon-btn', title: 'Zoom out', onclick: () => graph?.zoom(1 / 1.25) }, icon('minus', 16)),
        h('button', { class: 'icon-btn', title: 'Zoom in', onclick: () => graph?.zoom(1.25) }, icon('plus', 16)),
        h('button', { class: 'icon-btn', title: 'Show the whole map', onclick: () => graph?.fit() }, icon('fit', 16)),
        cur ? h('button', { class: 'icon-btn', title: 'Go to where you are', onclick: () => graph?.focus(cur) }, icon('target', 16)) : ''));
    const side = h('aside', { class: 'side' });
    const reviewBtn = h('a', { class: `btn${data.dueCount ? ' btn-accent' : ''}`, href: `#/c/${slug}/review` }, icon('repeat', 15), data.dueCount ? `Review · ${data.dueCount} due` : 'Review');
    const usageBtn = h('button', { class: 'btn btn-ghost', title: 'Usage and mode for this course', onclick: async () => {
      selected = null; graph?.select(null);
      side.replaceChildren(spinner('Loading usage…'));
      try { side.replaceChildren(await usagePanel(slug, m => { data.meta.mode = m; })); } catch (e) { side.replaceChildren(errorBox((e as Error).message)); }
    } }, icon('clock', 15), 'Usage');
    root.replaceChildren(head([usageBtn, reviewBtn]), graphWrap, side);
    graph?.destroy();
    graph = renderGraph(graphWrap, tree, states, {
      current: cur, selected,
      onSelect: id => { selected = id; graph!.select(id); showNode(side, id, states); },
    });
    if (selected && tree.nodes.some(n => n.id === selected)) showNode(side, selected, states);
    else if (cur) { selected = cur; graph.select(cur); showNode(side, cur, states); }
    else showValidationSummary(side);
  }

  function showNode(side: HTMLElement, id: string, states: Record<string, NodeState>) {
    const tree = data.tree!;
    const n = tree.nodes.find(x => x.id === id)!;
    const st = states[id];
    const byId = new Map(tree.nodes.map(x => [x.id, x]));
    const blocking = n.prerequisites.filter(p => states[p] !== 'mastered');
    const best = data.progress.nodes[id]?.bestScore;
    const goTo = (p: string) => (e: Event) => { e.preventDefault(); selected = p; graph!.select(p); graph!.focus(p); showNode(side, p, states); };
    const idx = tree.nodes.findIndex(x => x.id === id) + 1;
    const onDemand = tree.validation?.mode === 'on-demand';
    side.replaceChildren(
      h('div', { class: 'meta' }, h('span', { class: 'eyebrow', style: 'margin-right:6px' }, `Step ${idx} of ${tree.nodes.length}`), stateBadge(st), n.isGoal ? h('span', { class: 'badge badge-goal' }, icon('flag', 13), 'Goal') : ''),
      h('h2', {}, n.title),
      h('p', { class: 'summary' }, n.summary),
      h('div', { class: 'facts' },
        h('span', {}, icon('clock', 15), `${n.estimatedMinutes} min`),
        h('span', { title: `Difficulty ${n.difficulty} of 5` }, h('span', { class: 'dots' }, ...[1, 2, 3, 4, 5].map(i => h('i', { class: i <= n.difficulty ? 'on' : '' }))), 'Difficulty'),
        best != null ? h('span', {}, icon('check', 15), `Best quiz ${Math.round(best * 100)}%`) : ''),
      st === 'locked'
        ? h('div', {},
            h('div', { class: 'cta' },
              h('a', { class: 'btn btn-large', href: `#/c/${slug}/n/${id}` }, icon('book', 16), 'Preview lesson')),
            h('div', { class: 'lock-note' }, icon('lock', 16), h('span', {}, 'Unlocks after you master ', ...blocking.flatMap((p, i) => [i ? (i === blocking.length - 1 ? ' and ' : ', ') : '', h('a', { href: '#', onclick: goTo(p) }, byId.get(p)?.title ?? p)]), '.')))
        : h('div', { class: 'cta' },
            h('a', { class: 'btn btn-primary btn-large', href: `#/c/${slug}/n/${id}` }, st === 'mastered' ? 'Revisit lesson' : st === 'in-progress' ? 'Continue lesson' : 'Start lesson', icon('arrowRight', 16)),
            h('a', { class: 'btn btn-large', href: `#/c/${slug}/n/${id}/quiz`, title: 'Take the quiz' }, icon('quiz', 16), 'Quiz')),
      h('div', { class: 'meta', style: 'margin-top:20px' }, verificationBadge(n, onDemand),
        onDemand && (n.verification.status === 'pending' || n.verification.status === 'unverified') ? h('button', { class: 'btn btn-small', onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement; b.disabled = true; b.replaceChildren(h('span', { class: 'spin' }), 'Checking…');
          const { jobId } = await api(`/courses/${slug}/nodes/${id}/check`, { body: {} });
          if (jobId) await followJob(jobId, () => {}).catch(() => {});
          await load();
        } }, n.verification.status === 'pending' ? 'Check now' : 'Check again') : ''),
      h('div', { class: 'section-title' }, 'You will learn'),
      stagger(h('div', { class: 'kc' }, ...n.keyConcepts.map(c => h('span', {}, c))), 4),
      h('div', { class: 'section-title' }, `Sources`),
      n.sources.length ? stagger(sourcesList(n), 6) : h('p', { class: 'stat' }, 'No sources that loaded were found for this step.'),
      h('details', { class: 'quiet', style: 'margin-top:24px' }, h('summary', {}, 'How this step was checked'),
        h('div', { class: 'notes-list' }, ...n.verification.notes.map(t => h('p', {}, t)))),
      h('div', { style: 'margin-top:12px' }, h('a', { href: '#', class: 'stat', onclick: (e: Event) => { e.preventDefault(); selected = null; graph!.select(null); showValidationSummary(side); } }, 'Validation report for the whole path →')));
    side.scrollTop = 0;
  }

  function showValidationSummary(side: HTMLElement) {
    const t = data.tree!;
    const v = t.validation;
    const unverified = t.nodes.filter(n => n.verification.status !== 'verified');
    if (v?.mode === 'on-demand') {
      const checked = t.nodes.filter(n => n.verification.status !== 'pending');
      side.replaceChildren(
        h('div', { class: 'eyebrow' }, 'Fact-check · as you go'),
        h('h2', {}, 'Checked as you go'),
        h('p', { class: 'summary' }, `${checked.filter(n => n.verification.status === 'verified').length} verified · ${t.nodes.length - checked.length} not checked yet.`),
        h('p', { class: 'stat' }, 'Each step is checked against two independent sources when you reach it, and the next steps are checked while you study. Steps you never open aren’t checked, and the overall structure isn’t cross-checked until you check the whole path.'),
        h('div', { style: 'margin-top:20px' }, h('button', { class: 'btn', onclick: async () => {
          if (!confirm('Check every step now? This uses noticeably more of your plan.')) return;
          const { jobId } = await api(`/courses/${slug}/pipeline`, { body: { full: true } }); showPipeline(jobId);
        } }, icon('shieldCheck', 15), 'Check the whole path now')));
      return;
    }
    side.replaceChildren(
      h('div', { class: 'eyebrow' }, 'Fact-check'),
      h('h2', {}, 'Validation report'),
      h('p', { class: 'summary' }, `${t.nodes.length - unverified.length} of ${t.nodes.length} steps verified by 2+ sources.`),
      unverified.length ? h('div', {}, h('div', { class: 'section-title' }, 'Not verified'), h('ul', { class: 'notes-list' }, ...unverified.map(n => h('li', {}, n.title)))) : '',
      v?.changeLog.length ? h('details', { class: 'quiet', style: 'margin-top:24px' }, h('summary', {}, `${v.changeLog.length} corrections made by the reconciler`), h('ul', { class: 'notes-list' }, ...v.changeLog.map(c => h('li', {}, c)))) : '',
      h('div', { style: 'margin-top:24px' }, h('button', { class: 'btn', onclick: async () => {
        if (!confirm('Re-run validation for unverified steps? It uses web search and takes a few minutes.')) return;
        const { jobId } = await api(`/courses/${slug}/pipeline`, { body: {} }); showPipeline(jobId);
      } }, icon('refresh', 15), 'Re-check unverified steps')));
  }

  function showResume() {
    root.replaceChildren(head(), h('div', { class: 'pipeline' }, h('div', { class: 'pipeline-inner' },
      h('div', { class: 'eyebrow accent' }, 'Paused'),
      h('h2', {}, data.tree ? 'Fact-checking didn’t finish' : 'Planning didn’t finish'),

      h('div', { style: 'margin-top:24px' }, h('button', { class: 'btn btn-accent btn-large', onclick: async () => {
        const { jobId } = await api(`/courses/${slug}/pipeline`, { body: {} }); showPipeline(jobId);
      } }, data.tree ? 'Resume fact-checking' : 'Plan again', icon('arrowRight', 16))))));
  }

  /** Live view of planning + validation. */
  function showPipeline(jobId: string) {
    const asYouGo = data.tree?.validation ? data.tree.validation.mode === 'on-demand' : data.asYouGo !== false;
    const steps = (asYouGo ? [['Draft', 'Map the steps'], ['Verify step 1', 'Check its sources'], ['Ready', 'Later steps checked as you go']]
      : [['Draft', 'Map the steps'], ['Verify', 'Check sources'], ['Correct', 'Fix issues'], ['Ready', '']]) as readonly (readonly [string, string])[];
    const stepEls = steps.map(([t, d]) => h('div', { class: 'step' }, h('b', {}, t), d));
    const setStep = (i: number) => stepEls.forEach((s, j) => { s.classList.toggle('done', j < i); s.classList.toggle('active', j === i); });
    setStep(data.tree ? 1 : 0);
    const status = h('div', { class: 'status-line' }, h('span', { class: 'spin' }), data.tree ? 'Checking each step against real sources…' : 'Drafting the map of everything you’ll need…');
    const validators = h('div', { class: 'vgrid' });
    const log = h('div', { class: 'log' });
    const planner = h('div', { class: 'stream', style: 'display:none' });
    // Lesson 1 is written as soon as its step is verified, so learning can start before checking ends.
    const firstCard = h('div', { class: 'first-lesson', hidden: true });
    let followingFirst = false;
    const showFirst = (fl: { nodeId: string; title: string; ready: boolean; jobId?: string | null }) => {
      firstCard.hidden = false;
      if (fl.ready) {
        firstCard.className = 'first-lesson ready';
        firstCard.replaceChildren(
          h('div', { class: 'fl-icon' }, icon('book', 20)),
          h('div', { class: 'fl-text' }, h('div', { class: 'eyebrow accent' }, 'Ready now'), h('b', {}, fl.title), h('span', {}, 'Start learning while the rest is checked.')),
          h('a', { class: 'btn btn-accent btn-large', href: `#/c/${slug}/n/${fl.nodeId}` }, 'Start lesson 1', icon('arrowRight', 16)));
        return;
      }
      firstCard.className = 'first-lesson ready';
      firstCard.replaceChildren(
        h('div', { class: 'fl-icon' }, h('span', { class: 'spin' })),
        h('div', { class: 'fl-text' }, h('div', { class: 'eyebrow accent' }, 'Lesson 1 · being written'), h('b', {}, fl.title), h('span', {}, 'Open it now and read as it’s written.')),
        h('a', { class: 'btn btn-accent btn-large', href: `#/c/${slug}/n/${fl.nodeId}` }, 'Start reading', icon('arrowRight', 16)));
      if (fl.jobId && !followingFirst) {
        followingFirst = true;
        followJob(fl.jobId, e => { if (!stopped && e.t === 'progress' && e.phase === 'lesson-saved') showFirst({ ...fl, ready: true }); })
          .then(() => { if (!stopped) showFirst({ ...fl, ready: true }); })
          .catch(() => { followingFirst = false; firstCard.hidden = true; });
      }
    };
    if (data.firstLesson && (data.firstLesson.ready || data.firstLesson.jobId)) showFirst(data.firstLesson);
    const vBoxes = new Map<string, HTMLElement>();
    const titles = new Map((data.tree?.nodes ?? []).map(n => [n.id, n.title]));
    root.replaceChildren(head(), h('div', { class: 'pipeline' }, h('div', { class: 'pipeline-inner' },
      h('h2', {}, 'Building your path'),
      h('p', { class: 'lede' }, 'Lesson 1 is usually ready in about 2 minutes. The rest of the path finishes in the background.'),
      h('div', { class: 'stepper' }, ...stepEls),
      firstCard, status, planner,
      h('div', { class: 'two-col', style: 'margin-top:32px' },
        h('div', {}, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Checkers'), validators),
        h('div', {}, h('div', { class: 'section-title', style: 'margin-top:0' }, 'Activity'), log)))));
    const setStatus = (t: string) => status.replaceChildren(h('span', { class: 'spin' }), t);
    let plannerText = '';
    const onEvent = (e: JobEvent) => {
      if (stopped) return;
      if (e.t === 'text' && e.stream === 'planner') {
        // Show step names as the planner writes them, not raw JSON.
        plannerText += e.d;
        const names = [...plannerText.matchAll(/"title"\s*:\s*"([^"]+)"/g)].map(m => m[1]).slice(1);
        if (names.length) {
          planner.style.display = '';
          planner.className = 'draft-steps';
          while (planner.children.length < names.length) planner.append(h('span', { class: 'appear' }, names[planner.children.length]));
        }
      } else if (e.t === 'text' && e.stream === 'reconciler') {
        setStep(2); setStatus('Applying the checkers’ corrections…');
      } else if (e.t === 'log') {
        log.prepend(h('div', { class: `appear ${e.level ?? ''}` }, e.msg));
      } else if (e.t === 'tool' && e.stream) {
        const b = vBoxes.get(e.stream);
        if (b) {
          const n = b.querySelector<HTMLElement>('.count')!; n.textContent = String(Number(n.textContent) + 1);
          n.classList.remove('bump'); void n.offsetWidth; n.classList.add('bump');
          b.querySelector('.now')!.replaceChildren(icon(e.name === 'WebSearch' ? 'search' : 'file', 13), e.name === 'WebSearch' ? `“${e.detail}”` : domain(e.detail));
        }
      } else if (e.t === 'progress') {
        if (e.phase === 'paused') status.replaceChildren(h('div', { class: 'callout warn', style: 'width:100%' }, icon('clock', 18), h('span', {}, `Your Claude usage limit was reached. Paused until ${new Date(e.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}; it will continue automatically. You can close this page.`)));
        if (e.phase === 'resumed') setStatus('Resumed…');
        if (e.phase === 'first-lesson') showFirst({ nodeId: e.nodeId, title: e.title, ready: false, jobId: e.jobId });
        if (e.phase === 'planned') { planner.style.display = 'none'; setStep(1); setStatus(asYouGo ? `Drafted ${e.nodes} steps. Checking step 1 against real sources…` : `Drafted ${e.nodes} steps. Now checking each one against real sources…`); }
        if (e.phase === 'round') {
          setStep(1); setStatus(e.round > 1 ? `Re-checking what changed (round ${e.round})…` : 'Checking each step against real sources…');
          for (const v of e.validators) {
            const b = h('div', { class: 'vcard' },
              h('div', { class: 'top' }, h('span', { class: 'spin st' }), h('span', {}, `Checker ${v.label.replace('validator ', '')}`), h('span', { class: 'count' }, '0'), h('span', {}, 'lookups')),
              h('div', { class: 'nodes' }, (v.titles ?? v.nodes.map((id: string) => titles.get(id) ?? id)).join(' · ')),
              h('div', { class: 'now' }, 'Starting…'));
            b.style.setProperty('--i', String(validators.children.length)); vBoxes.set(v.label, b); validators.append(b);
          }
        }
        if (e.phase === 'validator-done' || e.phase === 'validator-failed') {
          const b = vBoxes.get(e.validator);
          b?.querySelector('.st')?.replaceWith(e.phase === 'validator-done' ? h('span', { style: 'color:var(--sage);display:inline-flex' }, icon('check', 15)) : h('span', { style: 'color:var(--clay);display:inline-flex' }, icon('alert', 15)));
          if (b) b.querySelector('.now')!.textContent = e.phase === 'validator-done' ? 'Finished' : 'Failed; these steps stay unverified';
        }
      }
    };
    followJob(jobId, onEvent)
      .then(() => { if (!stopped) { setStep(steps.length); load(); } })
      .catch(err => { if (!stopped) status.replaceChildren(errorBox(err.message, async () => {
        const { jobId } = await api(`/courses/${slug}/pipeline`, { body: {} }); showPipeline(jobId);
      })); });
  }

  await load();
  return () => { stopped = true; graph?.destroy(); };
}
