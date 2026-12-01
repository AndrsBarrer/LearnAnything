import { app, setCrumbs } from '../main';
import { api, followJob } from '../api';
import { h, errorBox, spinner, ring } from '../util';
import { icon } from '../icons';
import { quizForm } from './quiz';
import type { ConceptRecord, QuizAttempt } from '../../../server/types';

type C = ConceptRecord & { nodeTitle: string };

export async function renderReview(slug: string) {
  const wrap = h('div', { class: 'page' }, spinner('Loading review…'));
  app.append(h('div', { class: 'page-scroll' }, wrap));
  const course = await api(`/courses/${slug}`).catch(() => null);
  setCrumbs([course?.meta.topic ?? slug, `#/c/${slug}`], ['Spaced review']);

  async function load() {
    try {
      const { due, all, history } = await api<{ due: C[]; all: C[]; history: QuizAttempt[] }>(`/courses/${slug}/review`);
      const weak = all.filter(c => c.box === 0).sort((a, b) => b.wrong - a.wrong);
      const upcoming = all.filter(c => new Date(c.due) > new Date()).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 8);
      const startBtn = h('button', { class: 'btn btn-accent btn-large', disabled: !due.length }, due.length ? `Start review` : 'Nothing due', due.length ? icon('arrowRight', 16) : '');
      const quizBox = h('div', { class: 'quiz-wrap', style: 'margin-top:32px' });
      const section = (title: string, ...kids: (Node | string)[]) => h('div', {}, h('div', { class: 'section-title', style: 'margin-top:48px' }, title), ...kids);
      wrap.replaceChildren(
        h('div', { class: 'eyebrow accent' }, 'Spaced review'),
        h('h1', {}, 'Review'),

        h('div', { class: 'due-card' },
          h('div', { style: 'display:flex;align-items:center;gap:24px;flex-wrap:wrap' },
            h('div', {}, h('div', { class: 'count' }, String(due.length)), h('div', { class: 'stat' }, due.length === 1 ? 'concept due now' : 'concepts due now')),
            h('span', { class: 'spacer' }), startBtn),
          due.length ? h('ul', { class: 'concept-list' }, ...due.slice(0, 12).map(c => h('li', {}, c.box === 0 ? h('span', { class: 'badge badge-unverified' }, 'Weak') : h('span', { class: 'badge badge-pending' }, `Box ${c.box}`), h('b', { style: 'font-weight:500' }, c.concept), h('span', { class: 'where' }, c.nodeTitle))))
            : h('p', { class: 'stat', style: 'margin-top:16px' }, all.length ? 'All caught up.' : 'Nothing yet. Take a quiz first.')),
        quizBox,
        weak.length ? section('Weak concepts', h('ul', { class: 'concept-list' }, ...weak.map(c => h('li', {}, h('span', {}, c.concept), h('span', { class: 'where' }, `${c.nodeTitle} · ${c.correct} right, ${c.wrong} missed`))))) : '',
        upcoming.length ? section('Coming up', h('ul', { class: 'concept-list' }, ...upcoming.map(c => h('li', {}, h('span', {}, c.concept), h('span', { class: 'where' }, new Date(c.due).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })))))) : '',
        history.length ? section('Recent attempts', h('ul', { class: 'history' }, ...history.map(a => h('li', {}, `${new Date(a.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${a.kind === 'node' ? 'Step quiz' : a.kind === 'review' ? 'Review' : 'Selection quiz'} · ${Math.round(a.score * 100)}%${a.passed ? ' ✓' : ''}`)))) : '');
      startBtn.addEventListener('click', async () => {
        startBtn.setAttribute('disabled', '');
        quizBox.replaceChildren(spinner('Writing review questions from your earlier lessons…'));
        try {
          const { jobId } = await api(`/courses/${slug}/review`, { body: {} });
          const quiz = await followJob(jobId, () => {});
          quizForm(quizBox, quiz, { slug, onGraded: ({ attempt }) => quizBox.append(h('div', { class: 'result' },
            ring(attempt.score, 112, 6, attempt.score >= 0.6 ? 'var(--sage)' : 'var(--accent)'),
            h('div', {}, h('h3', {}, 'Review complete'), h('p', {}, 'Your schedule has been updated.'), h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary', onclick: load }, 'Done'))))) });
        } catch (e) { quizBox.replaceChildren(errorBox((e as Error).message, () => startBtn.click())); startBtn.removeAttribute('disabled'); }
      });
    } catch (e) { wrap.replaceChildren(errorBox((e as Error).message, load)); }
  }
  await load();
}
