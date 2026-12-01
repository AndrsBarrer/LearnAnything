import { z } from 'zod';
import { runAgent, parseJson } from './agent.js';
import type { JobCtx } from './jobs.js';
import { courseContext } from './planner.js';
import { newId, store } from './store.js';
import { sourcesBlock } from './lessons.js';
import type { Progress, Quiz, QuizAttempt, QuizQuestion, Thread } from './types.js';

export const PASS_MARK = 0.7;
const BOX_DAYS = [0, 1, 3, 7, 16, 35];

const Q = z.object({
  id: z.string().catch(''),
  type: z.enum(['mcq', 'short', 'predict']).catch('short'),
  concept: z.string().catch(''),
  question: z.string().min(5),
  options: z.array(z.string()).optional(),
  correctIndex: z.coerce.number().optional(),
  rubric: z.string().optional(),
  modelAnswer: z.string().optional(),
  explanation: z.string().catch(''),
  source: z.object({ section: z.string().catch(''), url: z.string().optional().catch('') }).catch({ section: '' }),
  nodeId: z.string().optional(),
});

function cleanQuestions(raw: unknown, concepts: string[], fallbackNode?: string): QuizQuestion[] {
  const parsed = z.object({ questions: z.array(z.any()) }).parse(raw).questions;
  const out: QuizQuestion[] = [];
  for (const [i, r] of parsed.entries()) {
    const q = Q.safeParse(r);
    if (!q.success) continue;
    const v = q.data as QuizQuestion;
    if (v.type === 'mcq' && (!v.options || v.options.length < 2 || v.correctIndex == null || v.correctIndex < 0 || v.correctIndex >= v.options.length)) continue;
    if (v.type !== 'mcq' && !v.rubric && !v.modelAnswer) continue;
    // Snap concept to the node's key concepts so weak-spot tracking stays consistent.
    const exact = concepts.find(c => c.toLowerCase() === v.concept.toLowerCase());
    v.concept = exact ?? concepts.find(c => v.concept.toLowerCase().includes(c.toLowerCase()) || c.toLowerCase().includes(v.concept.toLowerCase())) ?? concepts[0] ?? v.concept;
    v.id = `q${i + 1}`;
    if (fallbackNode && !v.nodeId) v.nodeId = fallbackNode;
    out.push(v);
  }
  return out;
}

async function askQuizAgent(prompt: string, ctx: JobCtx) {
  let last = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await runAgent({ role: 'quiz', prompt: prompt + (last ? `\n\nPrevious reply was invalid (${last}). Reply with JSON only.` : ''), signal: ctx.signal });
    try { return parseJson(r.text); } catch (e) { last = (e as Error).message; }
  }
  throw new Error('Quiz writer did not return valid JSON.');
}

function lessonFor(slug: string, nodeId: string) {
  const lesson = store.lesson(slug, nodeId);
  if (!lesson) throw Object.assign(new Error('Open the lesson first: quizzes are written from it.'), { status: 400 });
  return lesson;
}

export async function generateNodeQuiz(slug: string, nodeId: string, ctx: JobCtx): Promise<Quiz> {
  const node = store.tree(slug)!.nodes.find(n => n.id === nodeId)!;
  const lesson = lessonFor(slug, nodeId);
  const weak = Object.values(store.progress(slug).concepts).filter(c => c.nodeId === nodeId && c.box === 0).map(c => c.concept);
  ctx.emit({ t: 'progress', phase: 'writing-quiz' });
  const raw = await askQuizAgent(
    `Course context:\n${courseContext(store.meta(slug)!)}\n\nNode: ${node.title}\nKey concepts (use these exact strings for "concept"): ${JSON.stringify(node.keyConcepts)}\n` +
    (weak.length ? `The learner was previously weak on: ${weak.join('; ')}. Include at least one question on each.\n` : '') +
    `\nWrite 6 questions: 2 mcq, 2 short, 2 predict. Cover different key concepts.\n\nSources:\n${sourcesBlock(node)}\n\nLESSON:\n${lesson.markdown}`, ctx);
  const questions = cleanQuestions(raw, node.keyConcepts, nodeId);
  if (questions.length < 4) throw new Error(`Quiz writer produced only ${questions.length} usable questions; retry.`);
  const quiz: Quiz = { id: newId(`quiz-${nodeId}`), nodeId, kind: 'node', questions: questions.slice(0, 8), createdAt: new Date().toISOString() };
  store.saveQuiz(slug, quiz);
  return quiz;
}

export async function generateSelectionQuiz(slug: string, t: Thread, ctx: JobCtx): Promise<Quiz> {
  const node = store.tree(slug)!.nodes.find(n => n.id === t.nodeId)!;
  const lesson = store.lesson(slug, t.nodeId);
  const raw = await askQuizAgent(
    `Node: ${node.title}\nKey concepts (pick the closest for "concept"): ${JSON.stringify(node.keyConcepts)}\n\nWrite exactly 3 questions testing ONLY this selected text (use the context to make them precise): 1 mcq, 1 short, 1 predict.\n\nSelected text:\n"""${t.selection}"""\n\nContext:\n"""${t.context}"""\n\n${lesson ? `Lesson (for grounding; do not test other parts):\n${lesson.markdown.slice(0, 12000)}` : ''}`, ctx);
  const questions = cleanQuestions(raw, node.keyConcepts, t.nodeId).slice(0, 3);
  if (!questions.length) throw new Error('Could not write questions for this selection.');
  const quiz: Quiz = { id: newId('quiz-sel'), nodeId: t.nodeId, kind: 'selection', questions, createdAt: new Date().toISOString(), selection: t.selection.slice(0, 500) };
  store.saveQuiz(slug, quiz);
  return quiz;
}

export function dueConcepts(slug: string, now = new Date()) {
  const prog = store.progress(slug);
  return Object.values(prog.concepts)
    .filter(c => new Date(c.due) <= now && (prog.nodes[c.nodeId]?.state === 'mastered' || c.box === 0))
    .sort((a, b) => a.box - b.box || a.due.localeCompare(b.due));
}

export async function generateReviewQuiz(slug: string, ctx: JobCtx): Promise<Quiz> {
  const tree = store.tree(slug)!;
  const due = dueConcepts(slug).slice(0, 6);
  if (!due.length) throw Object.assign(new Error('Nothing is due for review right now.'), { status: 400 });
  const byNode = new Map<string, string[]>();
  for (const c of due) byNode.set(c.nodeId, [...(byNode.get(c.nodeId) ?? []), c.concept]);
  const parts = [...byNode.entries()].map(([nid, cs]) => {
    const n = tree.nodes.find(x => x.id === nid);
    const l = store.lesson(slug, nid);
    return n && l ? `=== NODE ${nid}: ${n.title}\nConcepts to review (use exact strings): ${JSON.stringify(cs)}\nLESSON:\n${l.markdown.slice(0, 9000)}` : '';
  }).filter(Boolean);
  ctx.emit({ t: 'progress', phase: 'writing-quiz' });
  const raw = await askQuizAgent(
    `This is a spaced-review quiz across several nodes. Write one question per concept listed (${due.length} total), mixing mcq, short and predict. Set "nodeId" on each question to the node id it comes from. Prefer apply-it questions over recall.\n\n${parts.join('\n\n')}`, ctx);
  const allConcepts = due.map(c => c.concept);
  const questions = cleanQuestions(raw, allConcepts).filter(q => q.nodeId && byNode.has(q.nodeId));
  if (!questions.length) throw new Error('Review quiz could not be generated; retry.');
  const quiz: Quiz = { id: newId('quiz-review'), nodeId: null, kind: 'review', questions, createdAt: new Date().toISOString() };
  store.saveQuiz(slug, quiz);
  return quiz;
}

/** Grade answers (MCQ locally, written answers by Claude), update progress, unlock, schedule review. */
export async function gradeQuiz(slug: string, quizId: string, answers: Record<string, string | number>, ctx: JobCtx) {
  const quiz = store.quiz(slug, quizId);
  if (!quiz) throw new Error('Quiz not found');
  const graded: QuizAttempt['answers'] = [];
  const written = quiz.questions.filter(q => q.type !== 'mcq' && String(answers[q.id] ?? '').trim());

  let llmGrades = new Map<string, { score: number; feedback: string }>();
  if (written.length) {
    ctx.emit({ t: 'progress', phase: 'grading', count: written.length });
    const r = await runAgent({
      role: 'grader',
      prompt: JSON.stringify(written.map(q => ({ id: q.id, question: q.question, rubric: q.rubric, modelAnswer: q.modelAnswer, learnerAnswer: String(answers[q.id]).slice(0, 3000) })), null, 1),
      signal: ctx.signal,
    });
    const out = z.object({ grades: z.array(z.object({ id: z.string(), score: z.coerce.number(), feedback: z.string().catch('') })) }).parse(parseJson(r.text));
    llmGrades = new Map(out.grades.map(g => [g.id, { score: Math.max(0, Math.min(1, g.score)), feedback: g.feedback }]));
  }

  for (const q of quiz.questions) {
    const a = answers[q.id];
    let score = 0, feedback = '';
    if (q.type === 'mcq') {
      score = Number(a) === q.correctIndex ? 1 : 0;
      feedback = score ? 'Correct.' : a == null || a === '' ? 'Not answered.' : `The answer is: ${q.options![q.correctIndex!]}`;
    } else if (!String(a ?? '').trim()) {
      feedback = 'Not answered.';
    } else {
      const g = llmGrades.get(q.id);
      score = g?.score ?? 0; feedback = g?.feedback ?? 'Could not be graded.';
    }
    graded.push({ id: q.id, answer: a ?? '', score, feedback, concept: q.concept, nodeId: q.nodeId ?? quiz.nodeId ?? undefined });
  }

  const score = graded.reduce((s, g) => s + g.score, 0) / Math.max(1, graded.length);
  const byConcept = new Map<string, number[]>();
  for (const g of graded) byConcept.set(`${g.nodeId}::${g.concept}`, [...(byConcept.get(`${g.nodeId}::${g.concept}`) ?? []), g.score]);
  const weak = [...byConcept.entries()].filter(([, s]) => s.reduce((a, b) => a + b, 0) / s.length < 0.6).map(([k]) => k.split('::')[1]);

  const passed = quiz.kind === 'node' ? score >= PASS_MARK : score >= 0.6;
  const attempt: QuizAttempt = { quizId, nodeId: quiz.nodeId, kind: quiz.kind, at: new Date().toISOString(), score, passed, answers: graded, weakConcepts: [...new Set(weak)] };
  store.saveHistory(slug, [...store.history(slug), attempt]);

  // Progress + spaced repetition
  const prog: Progress = store.progress(slug);
  const tree = store.tree(slug)!;
  let unlocked: string[] = [];
  if (quiz.kind === 'node' && quiz.nodeId) {
    const before = new Set(tree.nodes.filter(n => n.prerequisites.every(p => prog.nodes[p]?.state === 'mastered')).map(n => n.id));
    const cur = prog.nodes[quiz.nodeId] ?? { state: 'in-progress' as const };
    cur.bestScore = Math.max(cur.bestScore ?? 0, score);
    if (passed) { cur.state = 'mastered'; cur.masteredAt = cur.masteredAt ?? attempt.at; }
    else if (cur.state !== 'mastered') cur.state = 'in-progress';
    prog.nodes[quiz.nodeId] = cur;
    unlocked = tree.nodes.filter(n => !before.has(n.id) && n.prerequisites.every(p => prog.nodes[p]?.state === 'mastered')).map(n => n.id);
  }
  const now = Date.now();
  for (const [key, scores] of byConcept) {
    const [nodeId, concept] = key.split('::');
    if (!nodeId || nodeId === 'undefined') continue;
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const rec = prog.concepts[key] ?? { nodeId, concept, correct: 0, wrong: 0, box: 0, due: attempt.at, lastSeen: attempt.at };
    if (avg >= 0.75) { rec.correct++; rec.box = Math.min(BOX_DAYS.length - 1, rec.box + 1); }
    else { rec.wrong++; rec.box = 0; }
    rec.due = new Date(now + BOX_DAYS[rec.box] * 86400_000 + (rec.box === 0 ? 10 * 60_000 : 0)).toISOString();
    rec.lastSeen = attempt.at;
    prog.concepts[key] = rec;
  }
  store.saveProgress(slug, prog);
  store.touch(slug);
  return { attempt, unlocked: unlocked.map(id => ({ id, title: tree.nodes.find(n => n.id === id)!.title })) };
}

export async function remediate(slug: string, nodeId: string, attempt: QuizAttempt, ctx: JobCtx) {
  const quiz = store.quiz(slug, attempt.quizId)!;
  const node = store.tree(slug)!.nodes.find(n => n.id === nodeId)!;
  const lesson = lessonFor(slug, nodeId);
  const missed = attempt.answers.filter(a => a.score < 1).map(a => {
    const q = quiz.questions.find(x => x.id === a.id)!;
    return { question: q.question, concept: q.concept, learnerAnswer: q.type === 'mcq' && typeof a.answer === 'number' ? q.options?.[a.answer] : a.answer, correct: q.type === 'mcq' ? q.options?.[q.correctIndex!] : q.modelAnswer, feedback: a.feedback };
  });
  const r = await runAgent({
    role: 'remediation',
    prompt: `Node: ${node.title}\nWeak concepts: ${attempt.weakConcepts.join('; ') || 'see missed questions'}\n\nMissed questions:\n${JSON.stringify(missed, null, 1)}\n\nSources:\n${sourcesBlock(node)}\n\nLESSON:\n${lesson.markdown}`,
    onText: d => ctx.emit({ t: 'text', d }),
    signal: ctx.signal,
  });
  const notes = store.notes(slug, nodeId);
  store.saveNotes(slug, nodeId, [{ id: newId('note'), threadId: '', action: 'Re-explanation after quiz', selection: attempt.weakConcepts.join(', '), content: r.text.trim(), at: new Date().toISOString() }, ...notes]);
  return { markdown: r.text.trim() };
}
