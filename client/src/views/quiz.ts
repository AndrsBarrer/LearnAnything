import { api, followJob } from '../api';
import { h, md, errorBox, spinner, ring, stagger } from '../util';
import { icon } from '../icons';
import type { Quiz, QuizAttempt, QuizQuestion } from '../../../server/types';

type PublicQuiz = Quiz; // answers stripped server-side until submitted
const TYPE_LABEL = { mcq: 'Multiple choice', short: 'Short answer', predict: 'Predict / apply' } as const;

interface QuizOpts { slug: string; compact?: boolean; onGraded?: (r: GradeResult) => void; retake?: () => void }
interface GradeResult { attempt: QuizAttempt; unlocked: { id: string; title: string }[]; quiz: Quiz }

/** Render an interactive quiz form; on submit, grade and show feedback in place. */
export function quizForm(box: HTMLElement, quiz: PublicQuiz, o: QuizOpts) {
  const inputs = new Map<string, () => string | number | undefined>();
  const qEls = new Map<string, HTMLElement>();
  const list = h('div');
  quiz.questions.forEach((q, i) => {
    const main = h('div', {},
      h('div', { class: 'qhead' }, h('span', {}, TYPE_LABEL[q.type]), h('span', { class: 'concept' }, q.concept)),
      h('div', { class: 'qtext', 'data-origin': 'quiz', html: md(q.question) }));
    const el = h('div', { class: 'q' }, h('div', { class: 'num' }, String(i + 1).padStart(2, '0')), main);
    if (q.type === 'mcq') {
      const name = `${quiz.id}-${q.id}`;
      const opts = h('div', { class: 'opts' }, ...q.options!.map((opt, oi) => {
        const radio = h('input', { type: 'radio', name, value: String(oi) }) as HTMLInputElement;
        const lab = h('label', { class: 'opt' }, radio, h('span', { class: 'letter' }, 'ABCDEFG'[oi]), h('span', { html: md(opt).replace(/^<p>|<\/p>\s*$/g, '') }));
        radio.addEventListener('change', () => opts.querySelectorAll('.opt').forEach(x => x.classList.toggle('picked', x === lab)));
        return lab;
      }));
      main.append(opts);
      inputs.set(q.id, () => { const c = opts.querySelector<HTMLInputElement>('input:checked'); return c ? Number(c.value) : undefined; });
    } else {
      const ta = h('textarea', { rows: q.type === 'predict' ? 4 : 3, placeholder: q.type === 'predict' ? 'What happens, and why?' : 'Your answer…' }) as HTMLTextAreaElement;
      main.append(ta);
      inputs.set(q.id, () => ta.value);
    }
    qEls.set(q.id, el);
    list.append(el);
  });
  const submit = h('button', { class: 'btn btn-primary btn-large' }, 'Submit answers', icon('arrowRight', 16));
  const status = h('div');
  box.replaceChildren(stagger(list), h('div', { class: 'quiz-submit appear', style: `animation-delay:${quiz.questions.length * 70}ms` }, submit, status));

  submit.addEventListener('click', async () => {
    const answers: Record<string, string | number> = {};
    for (const [id, get] of inputs) { const v = get(); if (v !== undefined && v !== '') answers[id] = v; }
    const missing = quiz.questions.length - Object.keys(answers).length;
    if (missing && !confirm(`${missing} question(s) unanswered. Submit anyway?`)) return;
    submit.setAttribute('disabled', '');
    box.querySelectorAll('input, textarea').forEach(x => x.setAttribute('disabled', ''));
    status.replaceChildren(spinner('Grading…'));
    try {
      const { jobId } = await api(`/courses/${o.slug}/quizzes/${quiz.id}/submit`, { body: { answers } });
      const r: GradeResult = await followJob(jobId, e => {
        if (e.t === 'progress' && e.phase === 'grading') status.replaceChildren(spinner(`Grading ${e.count} written answer${e.count === 1 ? '' : 's'}…`));
      });
      status.replaceChildren();
      submit.remove();
      showFeedback(r.quiz, r.attempt, qEls, o.slug);
      o.onGraded?.(r);
    } catch (e) {
      submit.removeAttribute('disabled');
      box.querySelectorAll('input, textarea').forEach(x => x.removeAttribute('disabled'));
      status.replaceChildren(errorBox((e as Error).message));
    }
  });
}

function sourceLine(q: QuizQuestion) {
  return h('div', { class: 'src' }, icon('book', 13), 'Source: ', q.source?.section ? `lesson section “${q.source.section}”` : 'lesson',
    q.source?.url ? h('span', {}, ' · ', h('a', { href: q.source.url, target: '_blank', rel: 'noopener' }, new URL(q.source.url).hostname)) : '');
}

export function showFeedback(quiz: Quiz, attempt: QuizAttempt, qEls: Map<string, HTMLElement>, _slug: string) {
  for (const q of quiz.questions) {
    const el = qEls.get(q.id)?.lastElementChild as HTMLElement | undefined; if (!el) continue;
    const a = attempt.answers.find(x => x.id === q.id);
    const score = a?.score ?? 0;
    if (q.type === 'mcq') {
      el.querySelectorAll('.opt').forEach((opt, i) => {
        opt.classList.remove('picked');
        if (i === q.correctIndex) opt.classList.add('right');
        else if (a && Number(a.answer) === i) opt.classList.add('wrong');
      });
    }
    el.append(h('div', { class: `feedback ${score >= 0.75 ? 'ok' : 'bad'}`, 'data-origin': 'quiz-explanation' },
      h('div', { class: 'verdict' }, icon(score >= 0.75 ? 'check' : 'x', 15), score >= 1 ? 'Correct' : score > 0 ? `Partly right (${score} credit)` : 'Not quite'),
      q.type !== 'mcq' && a?.feedback ? h('p', {}, a.feedback) : '',
      h('div', { html: md(q.explanation) }),
      q.type !== 'mcq' && q.modelAnswer ? h('details', {}, h('summary', {}, 'Model answer'), h('div', { html: md(q.modelAnswer) })) : '',
      sourceLine(q)));
  }
}

/** Node quiz at the bottom of a lesson: mastery, unlocking, re-explanation on failure. */
export async function renderNodeQuiz(box: HTMLElement, slug: string, nodeId: string, fresh = false) {
  const head = (sub: Node | string) => h('div', { class: 'quiz-head' },
    h('div', { class: 'eyebrow accent' }, 'Quiz'), h('h2', {}, 'Check your understanding'), h('div', { class: 'stat' }, sub));
  box.className = 'quiz-wrap';
  box.replaceChildren(head(spinner('Writing questions from this lesson…')));
  try {
    const r = await api<{ quiz?: PublicQuiz; jobId?: string }>(`/courses/${slug}/nodes/${nodeId}/quiz`, { body: { fresh } });
    const quiz = r.quiz ?? await followJob(r.jobId!, () => {});
    const body = h('div');
    const result = h('div');
    const retry = h('div');
    box.replaceChildren(head(`${quiz.questions.length} questions · pass at 70%`), body, result, retry);
    // Same questions, answers cleared; "New questions" writes a fresh quiz instead.
    const start = () => {
      result.replaceChildren(); retry.replaceChildren();
      quizForm(body, quiz, { slug, onGraded });
    };
    const onGraded = ({ attempt, unlocked }: GradeResult) => {
      result.replaceChildren(h('div', { class: 'result' },
        ring(attempt.score, 112, 6, attempt.passed ? 'var(--sage)' : 'var(--accent)'),
        h('div', {},
          h('h3', {}, attempt.passed ? 'Mastered.' : 'Not quite there yet.'),
          h('p', {}, attempt.passed ? 'It’ll come back in review so it sticks.' : 'Weak spots saved for review.'),
          unlocked.length ? h('p', {}, 'Unlocked: ', ...unlocked.flatMap((u, i) => [i ? ', ' : '', h('a', { href: `#/c/${slug}/n/${u.id}` }, u.title)])) : '',
          attempt.weakConcepts.length ? h('div', { class: 'kc', style: 'margin-top:8px' }, ...attempt.weakConcepts.map(c => h('span', {}, c))) : '',
          h('div', { class: 'actions' },
            !attempt.passed ? h('button', { class: 'btn btn-accent', onclick: (e: Event) => { (e.currentTarget as HTMLElement).remove(); explainAgain(result, slug, attempt.quizId); } }, icon('sparkle', 15), 'Re-explain what I missed') : '',
            unlocked[0] ? h('a', { class: 'btn btn-primary', href: `#/c/${slug}/n/${unlocked[0].id}` }, 'Next step', icon('arrowRight', 15)) : '',
            h('a', { class: 'btn btn-ghost', href: `#/c/${slug}` }, 'Back to map')))));
      // After the answers have been reviewed, the last thing on the page asks to try again.
      retry.replaceChildren(h('div', { class: 'quiz-retry appear' },
        h('div', { class: 'ask' }, h('h3', {}, 'Want to try again?'), h('p', {}, 'Retake these questions with your answers cleared, or get a new set.')),
        h('button', { class: `btn ${attempt.passed ? '' : 'btn-primary'}`, onclick: () => { start(); box.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, icon('refresh', 15), 'Try again'),
        h('button', { class: 'btn', onclick: () => renderNodeQuiz(box, slug, nodeId, true) }, 'New questions')));
      result.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    start();
  } catch (e) {
    box.replaceChildren(head(''), errorBox((e as Error).message, () => renderNodeQuiz(box, slug, nodeId, fresh)));
  }
}

async function explainAgain(into: HTMLElement, slug: string, quizId: string) {
  const out = h('div', { class: 'remediation prose', 'data-origin': 'remediation' }, spinner('Writing an explanation of what you missed…'));
  into.append(out);
  try {
    const { jobId } = await api(`/courses/${slug}/quizzes/${quizId}/remediate`, { body: {} });
    let text = '';
    await followJob(jobId, e => { if (e.t === 'text') { text += e.d; out.innerHTML = md(text); } });
    out.append(h('p', { class: 'stat' }, 'Saved to your notes for this step.'));
  } catch (e) { out.replaceChildren(errorBox((e as Error).message, () => { out.remove(); explainAgain(into, slug, quizId); })); }
}

/** Compact 3-question quiz inside a side-panel thread ("Quiz me on this"). */
export async function renderInlineQuiz(box: HTMLElement, slug: string, quizId: string) {
  try {
    const { quiz, attempt } = await api<{ quiz: Quiz; attempt: QuizAttempt | null }>(`/courses/${slug}/quizzes/${quizId}`);
    const body = h('div');
    box.replaceChildren(body);
    quizForm(body, quiz, {
      slug, compact: true,
      onGraded: ({ attempt }) => body.append(h('p', { class: 'stat' }, `Score: ${Math.round(attempt.score * 100)}%`)),
    });
    if (attempt) {
      // Already answered: show the answers + feedback read-only.
      const qEls = new Map<string, HTMLElement>();
      body.querySelectorAll<HTMLElement>('.q').forEach((el, i) => qEls.set(quiz.questions[i].id, el));
      body.querySelectorAll('input, textarea, button').forEach(x => x.setAttribute('disabled', ''));
      attempt.answers.forEach(a => {
        const q = quiz.questions.find(x => x.id === a.id); const el = qEls.get(a.id);
        if (!q || !el) return;
        if (q.type === 'mcq') el.querySelectorAll<HTMLInputElement>('input')[Number(a.answer)]?.setAttribute('checked', '');
        else { const ta = el.querySelector('textarea'); if (ta) ta.value = String(a.answer); }
      });
      body.querySelector('.btn-primary')?.parentElement?.remove();
      showFeedback(quiz, attempt, qEls, slug);
      body.append(h('p', { class: 'stat' }, `Score: ${Math.round(attempt.score * 100)}%`));
    }
  } catch (e) { box.replaceChildren(errorBox((e as Error).message)); }
}
