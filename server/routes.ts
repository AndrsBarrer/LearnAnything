import express from 'express';
import { runAgent } from './agent.js';
import { startJob, streamJob, cancelJob } from './jobs.js';
import { store } from './store.js';

export const api = express.Router();
const wrap = (fn: express.RequestHandler): express.RequestHandler => async (req, res, next) => {
  try { await fn(req, res, next); } catch (e) { console.error(e); res.status((e as any).status ?? 500).json({ error: (e as Error).message }); }
};

api.get('/health', (_req, res) => {
  res.json({ ok: true, apiKeyEnvSet: !!process.env.ANTHROPIC_API_KEY });
});

/** Streaming check that the SDK works with the Claude Code login. */
api.post('/smoke', (_req, res) => {
  const id = startJob('smoke', `smoke-${Date.now()}`, async ctx => {
    const r = await runAgent({ role: 'smoke', prompt: 'Say hello in one sentence.', onText: d => ctx.emit({ t: 'text', d }), signal: ctx.signal });
    return { apiKeySource: r.apiKeySource, model: r.model };
  });
  res.json({ jobId: id });
});

api.get('/jobs/:id/events', (req, res) => streamJob((req.params.id as string), res));
api.post('/jobs/:id/cancel', (req, res) => { cancelJob((req.params.id as string)); res.json({ ok: true }); });

api.get('/courses', wrap((_req, res) => { res.json(store.listCourses()); }));

import { clarify, suggestDimensions } from './planner.js';
import { startPipeline, firstNodeId, checkAhead } from './pipeline.js';
import { getSettings, saveSettings, getLimits, readUsage, summarize, type Mode } from './usage.js';
import { runningJob, cancelCourseJobs } from './jobs.js';
import type { CourseMeta } from './types.js';
import { VERIFY_UPFRONT } from './config.js';
import { findMatches, instantiate } from './library.js';
import { allowedMode, assertCanAsk, assertCanCreateCourse, assertMode, recordAsk, recordCourseCreated, usage as planUsage } from './plans.js';

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Sanitize a learner profile coming from the browser. */
function parseProfile(p: any): CourseMeta['profile'] | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const n = (v: unknown) => Math.max(0, Math.min(4, Math.round(Number(v) || 0)));
  const dims = (Array.isArray(p.dims) ? p.dims : []).slice(0, 6).filter((d: any) => d && typeof d.label === 'string' && Array.isArray(d.levels))
    .map((d: any) => ({ id: str(d.id, 60), label: str(d.label, 40), description: str(d.description, 140), levels: d.levels.slice(0, 5).map((l: unknown) => str(l, 48)), now: n(d.now), goal: Math.max(n(d.now), n(d.goal)), unsure: !!d.unsure, note: str(d.note, 300) || undefined }));
  return { dims, style: { rigor: n(p.style?.rigor ?? 2), handsOn: n(p.style?.handsOn ?? 2) } };
}

api.post('/dimensions', wrap(async (req, res) => {
  const topic = str(req.body.topic, 300);
  if (topic.length < 3) return res.status(400).json({ error: 'Topic too short' });
  res.json({ dimensions: await suggestDimensions(topic) });
}));

api.post('/clarify', wrap(async (req, res) => {
  const topic = str(req.body.topic, 300);
  if (!topic) return res.status(400).json({ error: 'Tell me what you want to learn.' });
  const questions = await clarify({ topic, level: str(req.body.level), goal: str(req.body.goal), timeAvailable: str(req.body.timeAvailable), profile: parseProfile(req.body.profile) });
  res.json({ questions });
}));

/** Ready-made courses in the shared library that match this request. */
api.post('/library/match', wrap((req, res) => {
  const topic = str(req.body.topic, 300);
  if (topic.length < 3) return res.json({ matches: [] });
  const mode = allowedMode((['lean', 'balanced', 'full'].includes(req.body.mode) ? req.body.mode : getSettings().mode) as Mode);
  // Only what the chooser shows: never the publishing course's slug or original wording.
  res.json({ matches: findMatches(topic, parseProfile(req.body.profile), mode).slice(0, 3)
    .map(({ id, title, goalStatement, nodeCount, verified, lessons, level, mode, uses }) => ({ id, title, goalStatement, nodeCount, verified, lessons, level, mode, uses })) });
}));

api.post('/courses', wrap((req, res) => {
  const topic = str(req.body.topic, 300);
  if (!topic) return res.status(400).json({ error: 'Topic is required.' });
  const now = new Date().toISOString();
  const base = {
    topic,
    level: str(req.body.level), goal: str(req.body.goal), timeAvailable: str(req.body.timeAvailable),
    profile: parseProfile(req.body.profile),
    mode: allowedMode((['lean', 'balanced', 'full'].includes(req.body.mode) ? req.body.mode : getSettings().mode) as Mode),
    clarifications: Array.isArray(req.body.clarifications)
      ? req.body.clarifications.slice(0, 3).map((c: any) => ({ question: str(c.question), answer: str(c.answer) })) : [],
  };
  // From the shared library: ready now, nearly free, and never counted against the plan.
  const libraryId = str(req.body.libraryId, 200);
  if (libraryId) {
    const meta = instantiate(libraryId, base);
    const tree = store.tree(meta.slug)!;
    const first = firstNodeId(tree);
    if (first) startJob('lesson', `lesson-${meta.slug}-${first}`, ctx => generateLesson(meta.slug, first, ctx), { slug: meta.slug, waitOnLimit: true });
    return res.json({ slug: meta.slug, jobId: null });
  }
  assertCanCreateCourse();
  const meta: CourseMeta = { ...base, slug: store.uniqueSlug(topic), createdAt: now, updatedAt: now };
  store.saveMeta(meta);
  recordCourseCreated();
  const jobId = startPipeline(meta.slug);
  res.json({ slug: meta.slug, jobId });
}));

api.get('/courses/:slug', wrap((req, res) => {
  const meta = store.meta((req.params.slug as string));
  if (!meta) return res.status(404).json({ error: 'Course not found' });
  const tree = store.tree(meta.slug);
  const fid = tree ? firstNodeId(tree) : null;
  const firstLesson = fid ? { nodeId: fid, title: tree!.nodes.find(n => n.id === fid)!.title, ready: !!store.lesson(meta.slug, fid), jobId: runningJob(`lesson-${meta.slug}-${fid}`) } : null;
  const asYouGo = tree?.validation ? tree.validation.mode === 'on-demand' : (!VERIFY_UPFRONT || (meta.mode ?? getSettings().mode) === 'lean');
  res.json({ meta, tree, progress: store.progress(meta.slug), jobId: runningJob(`pipeline-${meta.slug}`), dueCount: dueConcepts(meta.slug).length, firstLesson, asYouGo });
}));

api.post('/courses/:slug/pipeline', wrap((req, res) => {
  if (!store.meta((req.params.slug as string))) return res.status(404).json({ error: 'Course not found' });
  res.json({ jobId: startPipeline((req.params.slug as string), { replan: !!req.body.replan, full: !!req.body.full }) });
}));

api.delete('/courses/:slug', wrap((req, res) => {
  if (!store.meta((req.params.slug as string))) return res.status(404).json({ error: 'Course not found' });
  cancelCourseJobs(req.params.slug as string);
  store.deleteCourse((req.params.slug as string));
  res.json({ ok: true });
}));

import { generateLesson, diagramFile } from './lessons.js';

const P = (req: express.Request, k: string) => String(req.params[k]);
function getNode(slug: string, id: string) {
  const tree = store.tree(slug);
  const node = tree?.nodes.find(n => n.id === id);
  if (!node) throw Object.assign(new Error('Node not found'), { status: 404 });
  return { tree: tree!, node };
}

api.get('/courses/:slug/nodes/:id/lesson', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  getNode(slug, id);
  res.json({ lesson: store.lesson(slug, id), jobId: runningJob(`lesson-${slug}-${id}`), notes: store.notes(slug, id) });
}));

api.post('/courses/:slug/nodes/:id/lesson', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  getNode(slug, id);
  const regenerate = !!req.body?.regenerate;
  const jobId = startJob('lesson', `lesson-${slug}-${id}`, ctx => generateLesson(slug, id, ctx, { regenerate }), { slug, waitOnLimit: true });
  aheadOf(slug, id);
  // Opening a lesson marks the node in progress (unless already mastered).
  const prog = store.progress(slug);
  if (prog.nodes[id]?.state !== 'mastered') { prog.nodes[id] = { ...prog.nodes[id], state: 'in-progress', startedAt: prog.nodes[id]?.startedAt ?? new Date().toISOString() }; store.saveProgress(slug, prog); }
  store.touch(slug);
  res.json({ jobId });
}));

api.get('/courses/:slug/diagrams/:file', (req, res) => {
  const f = diagramFile(P(req, 'slug'), P(req, 'file'));
  if (!f) return res.status(404).end();
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:");
  res.sendFile(f);
});

/** On-demand trees: when a step is opened, check the steps that come right after it. */
function aheadOf(slug: string, id: string) {
  const t = store.tree(slug);
  if (t?.validation?.mode !== 'on-demand') return;
  checkAhead(slug, t.nodes.filter(n => n.prerequisites.includes(id) && n.verification.status === 'pending').map(n => n.id).slice(0, 3));
}

api.post('/courses/:slug/nodes/:id/start', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  getNode(slug, id);
  aheadOf(slug, id);
  const prog = store.progress(slug);
  if (prog.nodes[id]?.state !== 'mastered') { prog.nodes[id] = { ...prog.nodes[id], state: 'in-progress', startedAt: prog.nodes[id]?.startedAt ?? new Date().toISOString() }; store.saveProgress(slug, prog); }
  res.json({ ok: true });
}));

import { ACTIONS, createThread, runThreadTurn, type Action } from './threads.js';

api.get('/courses/:slug/nodes/:id/threads', wrap((req, res) => {
  res.json(store.threads(P(req, 'slug'), P(req, 'id')).map(t => ({ ...t, jobId: runningJob(`thread-${t.id}`) })));
}));

api.post('/courses/:slug/threads', wrap((req, res) => {
  const slug = P(req, 'slug');
  const b = req.body ?? {};
  getNode(slug, str(b.nodeId, 100));
  const action = b.action as Action;
  if (!ACTIONS.includes(action)) return res.status(400).json({ error: 'Unknown action' });
  const selection = str(b.selection, 4000);
  if (!selection) return res.status(400).json({ error: 'Select some text first.' });
  if (action === 'ask' && !str(b.question)) return res.status(400).json({ error: 'Type a question.' });
  assertCanAsk();
  recordAsk();
  const t = createThread(slug, { nodeId: str(b.nodeId, 100), action, selection, context: str(b.context, 6000), origin: str(b.origin, 100) || 'lesson', parentId: str(b.parentId, 100) || undefined });
  const jobId = startJob('thread', `thread-${t.id}`, ctx => runThreadTurn(slug, t.id, action, str(b.question, 2000) || undefined, ctx), { slug });
  res.json({ thread: t, jobId });
}));

api.post('/courses/:slug/threads/:id/messages', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  const t = store.thread(slug, id);
  if (!t) return res.status(404).json({ error: 'Thread not found' });
  const content = str(req.body?.content, 2000);
  const action = (ACTIONS.includes(req.body?.action) ? req.body.action : 'ask') as Action;
  if (action === 'ask' && !content) return res.status(400).json({ error: 'Type a follow-up.' });
  assertCanAsk();
  recordAsk();
  const jobId = startJob('thread', `thread-${id}`, ctx => runThreadTurn(slug, id, action, content || undefined, ctx), { slug });
  res.json({ jobId });
}));

api.delete('/courses/:slug/nodes/:id/notes/:noteId', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  store.saveNotes(slug, id, store.notes(slug, id).filter(n => n.id !== P(req, 'noteId')));
  res.json({ ok: true });
}));

import { generateNodeQuiz, generateReviewQuiz, gradeQuiz, remediate, dueConcepts } from './quiz.js';
import type { Quiz } from './types.js';

/** Hide answers until the quiz has been submitted. */
const publicQuiz = (q: Quiz) => ({ ...q, questions: q.questions.map(({ correctIndex, rubric, modelAnswer, explanation, ...rest }) => rest) });
const lastAttempt = (slug: string, quizId: string) => [...store.history(slug)].reverse().find(a => a.quizId === quizId) ?? null;

api.post('/courses/:slug/nodes/:id/quiz', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  getNode(slug, id);
  if (!store.lesson(slug, id)) return res.status(400).json({ error: 'Open the lesson first: the quiz is written from it.' });
  if (!req.body?.fresh) {
    // Reuse the newest node quiz that hasn't been attempted yet.
    const tried = new Set(store.history(slug).map(a => a.quizId));
    const latest = store.quizzes(slug).filter(q => q.kind === 'node' && q.nodeId === id).at(-1);
    if (latest && !tried.has(latest.id)) return res.json({ quiz: publicQuiz(latest) });
  }
  const jobId = startJob('quiz', `quiz-${slug}-${id}`, async ctx => publicQuiz(await generateNodeQuiz(slug, id, ctx)), { slug });
  res.json({ jobId });
}));

api.get('/courses/:slug/quizzes/:qid', wrap((req, res) => {
  const slug = P(req, 'slug');
  const q = store.quiz(slug, P(req, 'qid'));
  if (!q) return res.status(404).json({ error: 'Quiz not found' });
  const attempt = lastAttempt(slug, q.id);
  res.json({ quiz: attempt ? q : publicQuiz(q), attempt });
}));

api.post('/courses/:slug/quizzes/:qid/submit', wrap((req, res) => {
  const slug = P(req, 'slug'), qid = P(req, 'qid');
  if (!store.quiz(slug, qid)) return res.status(404).json({ error: 'Quiz not found' });
  const answers = typeof req.body?.answers === 'object' && req.body.answers ? req.body.answers : {};
  const jobId = startJob('grade', `grade-${slug}-${qid}`, async ctx => {
    const r = await gradeQuiz(slug, qid, answers, ctx);
    // Steps that just unlocked are what the learner opens next: check them now (on-demand trees).
    if (store.tree(slug)?.validation?.mode === 'on-demand') checkAhead(slug, r.unlocked.map(u => u.id).filter(id => store.tree(slug)!.nodes.find(n => n.id === id)?.verification.status === 'pending'));
    return { ...r, quiz: store.quiz(slug, qid) };
  }, { slug });
  res.json({ jobId });
}));

api.post('/courses/:slug/quizzes/:qid/remediate', wrap((req, res) => {
  const slug = P(req, 'slug'), qid = P(req, 'qid');
  const attempt = lastAttempt(slug, qid);
  if (!attempt?.nodeId) return res.status(400).json({ error: 'Submit the quiz first.' });
  const jobId = startJob('remediate', `remediate-${slug}-${qid}`, ctx => remediate(slug, attempt.nodeId!, attempt, ctx), { slug });
  res.json({ jobId });
}));

api.get('/courses/:slug/review', wrap((req, res) => {
  const slug = P(req, 'slug');
  const prog = store.progress(slug);
  const tree = store.tree(slug);
  const title = (id: string) => tree?.nodes.find(n => n.id === id)?.title ?? id;
  const all = Object.values(prog.concepts).map(c => ({ ...c, nodeTitle: title(c.nodeId) }));
  res.json({ due: dueConcepts(slug).map(c => ({ ...c, nodeTitle: title(c.nodeId) })), all, history: store.history(slug).slice(-20).reverse() });
}));

api.post('/courses/:slug/review', wrap((req, res) => {
  const slug = P(req, 'slug');
  if (!dueConcepts(slug).length) return res.status(400).json({ error: 'Nothing is due for review right now.' });
  const jobId = startJob('review', `review-${slug}`, async ctx => publicQuiz(await generateReviewQuiz(slug, ctx)), { slug });
  res.json({ jobId });
}));

api.post('/courses/:slug/nodes/:id/visuals/:key/redraw', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  const lesson = store.lesson(slug, id);
  const v = lesson?.visuals.find(x => x.key === P(req, 'key'));
  if (!lesson || !v) return res.status(404).json({ error: 'Diagram not found' });
  v.status = 'pending'; delete v.error;
  store.saveLesson(slug, lesson);
  res.json({ jobId: startJob('lesson', `lesson-${slug}-${id}`, ctx => generateLesson(slug, id, ctx), { slug, waitOnLimit: true }) });
}));

// ---------- Usage, limits, modes ----------
api.get('/settings', (_req, res) => { res.json({ ...getSettings(), verifyUpfront: VERIFY_UPFRONT }); });
api.put('/settings', wrap((req, res) => {
  const mode = req.body?.mode;
  if (!['lean', 'balanced', 'full'].includes(mode)) return res.status(400).json({ error: 'mode must be lean, balanced or full' });
  assertMode(mode);
  saveSettings({ ...getSettings(), mode });
  res.json(getSettings());
}));
/** The pricing plan in force and how much of it is used. */
api.get('/plan', (_req, res) => { res.json(planUsage()); });
api.get('/limits', (_req, res) => { res.json(getLimits()); });
api.get('/courses/:slug/usage', wrap((req, res) => {
  const slug = P(req, 'slug');
  if (!store.meta(slug)) return res.status(404).json({ error: 'Course not found' });
  res.json({ mode: store.meta(slug)!.mode ?? getSettings().mode, ...summarize(readUsage(slug)) });
}));
api.put('/courses/:slug/mode', wrap((req, res) => {
  const slug = P(req, 'slug'); const m = store.meta(slug);
  if (!m) return res.status(404).json({ error: 'Course not found' });
  if (!['lean', 'balanced', 'full'].includes(req.body?.mode)) return res.status(400).json({ error: 'Invalid mode' });
  assertMode(req.body.mode);
  store.saveMeta({ ...m, mode: req.body.mode });
  res.json({ ok: true });
}));
api.post('/courses/:slug/nodes/:id/check', wrap((req, res) => {
  const slug = P(req, 'slug'), id = P(req, 'id');
  getNode(slug, id);
  checkAhead(slug, [id], true);
  res.json({ jobId: runningJob(`check-${slug}-${id}`) });
}));
