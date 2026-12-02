import dagre from '@dagrejs/dagre';
import { app, setCrumbs } from '../main';
import { api } from '../api';
import { h, errorBox, spinner, toast, fmtMinutes, stagger } from '../util';
import { icon } from '../icons';
import { profilePanel } from '../sliders';

interface LibraryMatch { id: string; title: string; goalStatement: string; nodeCount: number; verified: number; lessons: number; level: string; mode: string }
interface PlanUsage { plan: { label: string }; newCourses: { used: number; limit: number | null } }

const SUGGESTIONS = ['How transformers work', 'Bayesian statistics', 'The French Revolution', 'Music theory for guitar', 'Rust ownership & borrowing', 'How vaccines train immunity'];
const STATE_COLOR: Record<string, string> = { mastered: 'var(--sage)', 'in-progress': 'var(--ochre)', available: 'var(--sky)', locked: 'var(--line-2)' };

/** A tiny map of the course: the same layout algorithm as the real one, drawn as dots and curves. */
function thumbnail(nodes: { id: string; p: string[]; s: string; g: boolean }[]) {
  const box = h('div', { class: 'thumb' });
  if (!nodes.length) return box;
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'LR', nodesep: 16, ranksep: 26, marginx: 18, marginy: 22 });
  g.setDefaultEdgeLabel(() => ({}));
  nodes.forEach(n => g.setNode(n.id, { width: 12, height: 12 }));
  nodes.forEach(n => n.p.forEach(p => g.hasNode(p) && g.setEdge(p, n.id)));
  dagre.layout(g);
  const W = g.graph().width!, H = g.graph().height!;
  const edges = g.edges().map(e => {
    const a = g.node(e.v), b = g.node(e.w); const mx = (a.x + b.x) / 2;
    const done = nodes.find(n => n.id === e.v)?.s === 'mastered';
    return `<path pathLength="1" class="thumb-edge" d="M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}" style="--d:${Math.round((a.x / W) * 500) + 300}ms;fill:none;stroke:${done ? 'var(--sage)' : 'var(--line-2)'};stroke-width:1.6"/>`;
  }).join('');
  const dots = nodes.map(n => {
    const p = g.node(n.id);
    if (n.g) return `<circle cx="${p.x}" cy="${p.y}" r="7" style="fill:var(--card);stroke:var(--heather);stroke-width:2"/><circle cx="${p.x}" cy="${p.y}" r="2.5" style="fill:var(--heather)"/>`;
    const filled = n.s !== 'locked';
    return `<circle class="thumb-dot" cx="${p.x}" cy="${p.y}" r="6" style="--d:${Math.round((p.x / W) * 500) + 200}ms;fill:${filled ? STATE_COLOR[n.s] : 'var(--card)'};stroke:${STATE_COLOR[n.s]};stroke-width:1.5"/>`;
  }).join('');
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet">${edges}${dots}</svg>`;
  return box;
}

export async function renderHome() {
  setCrumbs();
  const topic = h('textarea', { class: 'topic', rows: 1, placeholder: 'e.g. PostgreSQL, music theory, the Roman Empire…', 'aria-label': 'What do you want to learn?' }) as HTMLTextAreaElement;
  const fields = {
    note: h('input', { type: 'text', placeholder: 'e.g. I want to read ML papers; I learn best from code' }) as HTMLInputElement,
    time: h('input', { type: 'text', placeholder: 'e.g. 5 hours a week for a month' }) as HTMLInputElement,
  };
  const details = h('div', { class: 'details two', hidden: true },
    h('div', {}, h('label', {}, 'Anything else the tutor should know'), fields.note),
    h('div', {}, h('label', {}, 'Time you have'), fields.time));
  const chipFor = (key: keyof typeof fields, label: string, ic: string) => {
    const text = h('span', {}, label);
    const chip = h('button', { type: 'button', class: 'detail-chip', onclick: () => { details.hidden = false; fields[key].focus(); } }, icon(ic, 14), text);
    fields[key].addEventListener('input', () => { const v = fields[key].value.trim(); chip.classList.toggle('set', !!v); text.textContent = v || label; });
    return chip;
  };

  // Sliders tailored to the topic, generated when the learner pauses typing.
  const panel = profilePanel();
  let dimsFor = '', dimsTimer = 0, dimsReq = 0;
  // Clarifying questions are fetched in the background once the sliders are up, so Begin is instant.
  let prefetch: { topic: string; p: Promise<any[]> } | null = null;
  const prefetchClarify = () => {
    const t = topic.value.trim();
    if (!t || prefetch?.topic === t) return;
    const p = api('/clarify', { body: { topic: t, profile: panel.profile(), goal: fields.note.value, timeAvailable: fields.time.value } }).then(r => r.questions).catch(() => null);
    prefetch = { topic: t, p: p as Promise<any[]> };
  };
  const loadDims = async () => {
    const t = topic.value.trim();
    if (t.length < 3 || t === dimsFor) return;
    dimsFor = t; const my = ++dimsReq;
    panel.loading(t);
    try {
      const { dimensions } = await api('/dimensions', { body: { topic: t } });
      if (my === dimsReq) { panel.setDims(dimensions); prefetchClarify(); }
    } catch (e) { if (my === dimsReq) { dimsFor = ''; panel.error((e as Error).message, loadDims); } }
  };
  const go = h('button', { class: 'btn btn-accent', type: 'submit' }, 'Begin', icon('arrowRight', 16));
  const status = h('div', { class: 'home-status' });
  const clarifyBox = h('div');

  let questions: { id: string; question: string; options?: string[] }[] | null = null;
  const answers: Record<string, HTMLInputElement> = {};
  // Shared library: offer a ready-made course for this topic and level before building one.
  let custom = false;

  const autosize = () => { topic.style.height = 'auto'; topic.style.height = `${topic.scrollHeight}px`; };
  topic.addEventListener('input', () => {
    autosize();
    clearTimeout(dimsTimer); dimsTimer = window.setTimeout(loadDims, 900);
    if (questions || custom) { questions = null; custom = false; clarifyBox.replaceChildren(); go.replaceChildren('Begin', icon('arrowRight', 16)); }
  });
  topic.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  // While a library course is offered, don't start the sliders on blur: they'd load above the
  // offer and move its button out from under the click.
  topic.addEventListener('blur', () => { clearTimeout(dimsTimer); if (!custom) loadDims(); });

  const form = h('form', {
    class: 'composer',
    onsubmit: async (e: Event) => {
      e.preventDefault();
      if (!topic.value.trim()) return topic.focus();
      go.setAttribute('disabled', '');
      clearTimeout(dimsTimer);
      const base = { topic: topic.value, goal: fields.note.value, timeAvailable: fields.time.value, profile: panel.profile() };
      try {
        if (!custom && questions === null) {
          const { matches } = await api<{ matches: LibraryMatch[] }>('/library/match', { body: base }).catch(() => ({ matches: [] as LibraryMatch[] }));
          if (matches.length) {
            renderLibrary(matches, base);
            go.replaceChildren('Build one just for me', icon('arrowRight', 16));
            go.removeAttribute('disabled');
            custom = true;
            return;
          }
        }
        if (questions === null) {
          status.replaceChildren(spinner('One moment…'));
          const pre = prefetch?.topic === topic.value.trim() ? await prefetch.p : null;
          questions = pre ?? (await api('/clarify', { body: base })).questions;
          status.replaceChildren();
          if (questions!.length) {
            renderQuestions();
            go.replaceChildren('Build my path', icon('arrowRight', 16));
            go.removeAttribute('disabled');
            return;
          }
        }
        status.replaceChildren(spinner('Creating course…'));
        const clarifications = (questions ?? []).map(q => ({ question: q.question, answer: answers[q.id]?.value ?? '' }));
        const { slug } = await api('/courses', { body: { ...base, clarifications } });
        location.hash = `#/c/${slug}`;
      } catch (err) {
        status.replaceChildren(errorBox((err as Error).message, () => form.requestSubmit()));
        go.removeAttribute('disabled');
      }
    },
  },
    topic,
    panel.el,
    details,
    clarifyBox,
    h('div', { class: 'composer-row' },
      chipFor('time', 'Time', 'clock'), chipFor('note', 'Add a note', 'pen'),
      h('span', { class: 'spacer' }), go));

  function renderLibrary(matches: LibraryMatch[], base: Record<string, unknown>) {
    const start = (m: LibraryMatch) => async (e: Event) => {
      const b = e.currentTarget as HTMLButtonElement; b.disabled = true; go.setAttribute('disabled', '');
      try {
        const { slug } = await api('/courses', { body: { ...base, libraryId: m.id } });
        location.hash = `#/c/${slug}`;
      } catch (err) { b.disabled = false; go.removeAttribute('disabled'); status.replaceChildren(errorBox((err as Error).message)); }
    };
    const box = h('div', { class: 'clarify' },
      h('div', { class: 'intro' }, 'A fact-checked course for this already exists'),
      ...matches.map(m => h('div', { class: 'library-match' },
        h('div', { class: 'eyebrow' }, `${m.nodeCount} steps · ${m.verified} verified · ${m.lessons} lesson${m.lessons === 1 ? '' : 's'} ready · ${m.level.replace(/-/g, ' ')}`),
        h('h3', {}, m.title),
        m.goalStatement ? h('div', { class: 'goal' }, m.goalStatement) : '',
        h('button', { type: 'button', class: 'btn btn-primary', onclick: start(m) }, 'Start this course, ready now', icon('arrowRight', 16)))),
      h('p', { class: 'stat' }, 'Shared courses open instantly and don’t count toward your plan. Or build one around your own answers and goals.'));
    clarifyBox.replaceChildren(stagger(box));
    requestAnimationFrame(() => form.scrollIntoView({ behavior: 'smooth', block: 'end' }));
  }

  function renderQuestions() {
    const box = h('div', { class: 'clarify' }, h('div', { class: 'intro' }, 'Quick questions (optional)'));
    for (const q of questions!) {
      const input = h('input', { type: 'text', placeholder: 'Your answer' }) as HTMLInputElement;
      answers[q.id] = input;
      const chips = q.options?.length ? h('div', { class: 'chips' }, ...q.options.map(o => h('button', {
        type: 'button', class: 'chip', onclick: (e: Event) => {
          input.value = o;
          chips!.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c === e.currentTarget));
          // Only one question: picking an answer is enough to start.
          if (questions!.length === 1) form.requestSubmit();
        },
      }, o))) : null;
      box.append(h('div', {}, h('div', { class: 'q-label' }, q.question), chips, input));
    }
    clarifyBox.replaceChildren(stagger(box));
    requestAnimationFrame(() => form.scrollIntoView({ behavior: 'smooth', block: 'end' }));
  }

  const suggest = stagger(h('div', { class: 'suggest' }, ...SUGGESTIONS.map(s => h('button', { type: 'button', class: 'chip', onclick: () => { topic.value = s; topic.dispatchEvent(new Event('input')); clearTimeout(dimsTimer); loadDims(); topic.focus(); } }, s))), 6);
  const grid = h('div', { class: 'course-grid' }, spinner('Loading your courses…'));
  const shelf = h('section', { class: 'shelf' },
    h('div', { class: 'shelf-head' }, h('h2', {}, 'Continue learning'), h('span', { class: 'stat' })), grid);

  const hero = h('section', { class: 'hero' },
    h('h1', { class: 'display', html: 'What do you want to <em>learn</em>?' }),
    form, status, suggest);
  // Once a topic is typed, the headline and suggestions step aside so the sliders fit on screen.
  const syncEngaged = () => hero.classList.toggle('engaged', topic.value.trim().length > 0);
  topic.addEventListener('input', syncEngaged);
  app.append(h('div', { class: 'home-scroll' }, h('div', { class: 'home' },
    hero,
    shelf)));
  requestAnimationFrame(() => topic.focus());

  const loadCourses = async () => {
    try {
      const courses = await api<any[]>('/courses');
      const plan = await api<PlanUsage>('/plan').catch(() => null);
      const limit = plan?.newCourses.limit;
      shelf.querySelector('.shelf-head .stat')!.textContent = [
        courses.length ? `${courses.length} course${courses.length > 1 ? 's' : ''}` : '',
        plan && limit != null ? `${plan.plan.label}: ${Math.max(0, limit - plan.newCourses.used)} of ${limit} new courses left this month` : '',
      ].filter(Boolean).join(' · ');
      if (!courses.length) return grid.replaceChildren(h('div', { class: 'empty', style: 'grid-column:1/-1' }, 'Your courses will live here.'));
      grid.replaceChildren(...courses.map(c => {
        const pct = c.nodeCount ? c.mastered / c.nodeCount : 0;
        const ready = c.stage === 'validated';
        const del = h('button', { class: 'icon-btn menu', title: 'Delete course', onclick: async (e: Event) => {
          e.preventDefault(); e.stopPropagation();
          if (!confirm(`Delete “${c.topic}” and all its lessons, notes and progress?`)) return;
          try { await api(`/courses/${c.slug}`, { method: 'DELETE' }); toast('Course deleted'); loadCourses(); }
          catch (err) { toast((err as Error).message, 'error'); }
        } }, icon('trash', 15));
        return h('a', { class: 'course-card', href: `#/c/${c.slug}` },
          thumbnail(c.thumb ?? []), del,
          h('div', { class: 'body' },
            h('div', { class: 'eyebrow' }, ready ? `${c.nodeCount} steps · ${c.verified} verified` : c.stage ? 'Checking sources…' : 'Planning…'),
            h('h3', {}, c.title ?? c.topic),
            h('div', { class: 'goal' }, c.goalStatement ?? c.goal ?? ''),
            h('div', { class: 'foot' },
              h('div', { class: 'bar' }, h('span', { style: `width:${Math.round(pct * 100)}%` })),
              h('span', {}, ready ? (c.mastered ? `${c.mastered} of ${c.nodeCount}` : `${fmtMinutes(c.minutesLeft)}`) : ''))));
      }));
      stagger(grid);
    } catch (e) { grid.replaceChildren(errorBox((e as Error).message, loadCourses)); }
  };
  loadCourses();
}
