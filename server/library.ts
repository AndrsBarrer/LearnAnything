/**
 * Shared course library.
 *
 * A finished course is mostly the same for everyone who asks for that topic at that level, so
 * the first course built for a request is published here and reused for the next matching one.
 * A reused course costs almost nothing: its map, fact-checks, lessons and diagrams are copied
 * instead of being generated again.
 *
 * - Courses publish when their map is ready, then keep filling in the entry: each step's
 *   fact-check and each lesson is added the first time any linked course produces it.
 * - Courses made from the library take lessons and fact-checks from it lazily, when a step is
 *   opened, and add the ones they produce themselves.
 * - Only a course in the same or a stronger mode contributes, so a Full entry never gets Lean lessons.
 * - Only the course's map, fact-checks, lessons and diagrams are shared. Progress, notes, threads,
 *   quizzes and the learner's own goal text are not.
 *
 * Layout: data/.library/<entry-id>/{entry.json, tree.json, lessons/<node>.json, diagrams/*.svg}
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, LIBRARY_ENABLED } from './config.js';
import { coursePath, readJson, store, writeJson, writeText } from './store.js';
import type { CourseMeta, Lesson, Tree, TreeNode } from './types.js';

type Mode = NonNullable<CourseMeta['mode']>;
const RANK: Record<Mode, number> = { lean: 0, balanced: 1, full: 2 };
const LIB = path.join(DATA_DIR, '.library');

export interface LibraryEntry {
  id: string;
  key: string;               // normalized topic
  level: string;             // e.g. "beginner-to-intermediate"
  mode: Mode;
  topic: string;             // the topic as first asked
  title: string;
  goalStatement: string;
  nodeCount: number;
  sourceSlug: string;
  createdAt: string;
  updatedAt: string;
  uses: number;              // courses created from this entry
}

export interface LibraryMatch extends LibraryEntry { verified: number; lessons: number }

// ---------- matching ----------
const FILLER = new Set(['i', 'want', 'to', 'learn', 'learning', 'understand', 'understanding', 'master', 'study', 'teach', 'me',
  'the', 'a', 'an', 'of', 'about', 'and', 'in', 'for', 'on', 'basics', 'basic', 'intro', 'introduction', 'fundamentals',
  'how', 'what', 'works', 'work', 'is', 'are', 'beginner', 'beginners', 'course']);

/** Order-insensitive topic key: "How transformers work" and "transformer" match; so do "guitar music theory" and "music theory for guitar". */
export function topicKey(topic: string): string {
  const words = topic.toLowerCase().normalize('NFKD').replace(/[^\w\s+#]/g, ' ').split(/\s+/)
    .filter(w => w && !FILLER.has(w))
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return [...new Set(words)].sort().join('-').replace(/[^a-z0-9+#-]/g, '').replace(/[+#]/g, m => (m === '+' ? 'plus' : 'sharp')).slice(0, 60);
}

const band = (x: number) => (x < 1.5 ? 'beginner' : x < 2.5 ? 'intermediate' : 'advanced');

/** Coarse level from the sliders: where the learner is now → where they want to get. */
export function levelBand(profile?: CourseMeta['profile']): string {
  const dims = profile?.dims.filter(d => !d.unsure) ?? [];
  if (!dims.length) return 'any';
  const avg = (f: (d: (typeof dims)[number]) => number) => dims.reduce((a, d) => a + f(d), 0) / dims.length;
  return `${band(avg(d => d.now))}-to-${band(avg(d => d.goal))}`;
}

const entryId = (key: string, level: string, mode: Mode) => `${key}--${level}--${mode}`;
const dir = (id: string, ...rest: string[]) => {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new Error(`Invalid library id: ${id}`);
  return path.join(LIB, id, ...rest);
};
const fingerprint = (n: TreeNode) => `${n.title}\n${n.summary}`;
const entry = (id: string) => readJson<LibraryEntry | null>(dir(id, 'entry.json'), null);
const libTree = (id: string) => readJson<Tree | null>(dir(id, 'tree.json'), null);
const libLesson = (id: string, nodeId: string) => readJson<Lesson | null>(dir(id, 'lessons', `${nodeId}.json`), null);
const courseMode = (m: CourseMeta): Mode => m.mode ?? 'balanced';

function stats(id: string) {
  const t = libTree(id);
  const lessonsDir = dir(id, 'lessons');
  return {
    verified: t?.nodes.filter(n => n.verification.status === 'verified').length ?? 0,
    lessons: fs.existsSync(lessonsDir) ? fs.readdirSync(lessonsDir).filter(f => f.endsWith('.json')).length : 0,
  };
}

/** Ready-made courses for this request, in the requested mode or a stronger one. */
export function findMatches(topic: string, profile: CourseMeta['profile'] | undefined, mode: Mode): LibraryMatch[] {
  if (!LIBRARY_ENABLED || !fs.existsSync(LIB)) return [];
  const key = topicKey(topic), level = levelBand(profile);
  if (!key) return [];
  return (Object.keys(RANK) as Mode[])
    .filter(m => RANK[m] >= RANK[mode])
    .map(m => entry(entryId(key, level, m)))
    .filter((e): e is LibraryEntry => !!e)
    .map(e => ({ ...e, ...stats(e.id) }))
    .sort((a, b) => b.lessons - a.lessons || RANK[b.mode] - RANK[a.mode]);
}

// ---------- publishing ----------
/**
 * Publish a course whose map is ready, or add what it has produced since to its linked entry.
 * Safe to call often: it only copies what the entry is missing.
 */
export function publish(slug: string) {
  if (!LIBRARY_ENABLED) return;
  try { publishOrThrow(slug); } catch (e) { console.warn(`[library] publishing ${slug} failed: ${(e as Error).message}`); }
}

function publishOrThrow(slug: string) {
  const meta = store.meta(slug);
  const tree = store.tree(slug);
  if (!meta || !tree || tree.stage !== 'validated') return;
  let id = meta.library?.id;
  if (!id) {
    const key = topicKey(meta.topic);
    if (!key) return;
    id = entryId(key, levelBand(meta.profile), courseMode(meta));
    if (fs.existsSync(dir(id, 'entry.json'))) return; // another course got there first; its map differs from this one
    const now = new Date().toISOString();
    const e: LibraryEntry = { id, key, level: levelBand(meta.profile), mode: courseMode(meta), topic: meta.topic, title: tree.title, goalStatement: tree.goalStatement,
      nodeCount: tree.nodes.length, sourceSlug: slug, createdAt: now, updatedAt: now, uses: 0 };
    writeJson(dir(id, 'tree.json'), tree);
    writeJson(dir(id, 'entry.json'), e);
    store.saveMeta({ ...meta, library: { id, role: 'source' } });
  }
  contribute(slug, id, meta, tree);
}

function contribute(slug: string, id: string, meta: CourseMeta, tree: Tree) {
  const e = entry(id);
  const lt = libTree(id);
  if (!e || !lt || RANK[courseMode(meta)] < RANK[e.mode]) return;
  const mine = new Map(tree.nodes.map(n => [n.id, n]));
  let changed = false;
  // Fact-checks the entry doesn't have yet.
  for (const ln of lt.nodes) {
    const n = mine.get(ln.id);
    if (!n || fingerprint(n) !== fingerprint(ln) || ln.verification.status !== 'pending' || n.verification.status === 'pending') continue;
    ln.verification = n.verification; ln.sources = n.sources; changed = true;
  }
  if (changed) writeJson(dir(id, 'tree.json'), lt);
  // Finished lessons (every diagram attempted) and their diagrams.
  const libNodes = new Map(lt.nodes.map(n => [n.id, n]));
  let added = 0;
  for (const n of tree.nodes) {
    const ln = libNodes.get(n.id);
    if (!ln || fingerprint(n) !== fingerprint(ln) || fs.existsSync(dir(id, 'lessons', `${n.id}.json`))) continue;
    const lesson = store.lesson(slug, n.id);
    if (!lesson || lesson.visuals.some(v => v.status === 'pending')) continue;
    for (const v of lesson.visuals) {
      if (v.status !== 'ready' || !v.file) continue;
      const src = coursePath(slug, 'diagrams', v.file);
      if (fs.existsSync(src)) writeText(dir(id, 'diagrams', v.file), fs.readFileSync(src, 'utf8'));
    }
    writeJson(dir(id, 'lessons', `${n.id}.json`), lesson);
    added++;
  }
  if (changed || added) writeJson(dir(id, 'entry.json'), { ...e, updatedAt: new Date().toISOString() });
}

/** Add whatever a linked course has produced to its entry (fact-checks, finished lessons). */
export function contributeFrom(slug: string) {
  try {
    if (store.meta(slug)?.library) publish(slug);
  } catch (e) { console.warn(`[library] contribute from ${slug} failed: ${(e as Error).message}`); }
}

// ---------- reuse ----------
/** Create a course from a library entry. Lessons and fact-checks are taken when each step is opened. */
export function instantiate(id: string, base: Omit<CourseMeta, 'slug' | 'createdAt' | 'updatedAt' | 'library'>): CourseMeta {
  const e = entry(id);
  const t = libTree(id);
  if (!LIBRARY_ENABLED || !e || !t) throw Object.assign(new Error('That library course no longer exists.'), { status: 404 });
  const now = new Date().toISOString();
  const meta: CourseMeta = { ...base, slug: store.uniqueSlug(base.topic), library: { id, role: 'copy' }, createdAt: now, updatedAt: now };
  store.saveMeta(meta);
  store.saveTree(meta.slug, t);
  writeJson(dir(id, 'entry.json'), { ...e, uses: e.uses + 1 });
  return meta;
}

/** The library's lesson for this step, copied into the course with its diagrams; null if it has none. */
export function takeLesson(slug: string, nodeId: string): Lesson | null {
  if (!LIBRARY_ENABLED) return null;
  const meta = store.meta(slug);
  const id = meta?.library?.id;
  const node = store.tree(slug)?.nodes.find(n => n.id === nodeId);
  if (!id || !node) return null;
  const ln = libTree(id)?.nodes.find(n => n.id === nodeId);
  const lesson = ln && fingerprint(ln) === fingerprint(node) ? libLesson(id, nodeId) : null;
  if (!lesson) return null;
  for (const v of lesson.visuals) {
    if (v.status !== 'ready' || !v.file) continue;
    const src = dir(id, 'diagrams', v.file);
    if (fs.existsSync(src)) writeText(coursePath(slug, 'diagrams', v.file), fs.readFileSync(src, 'utf8'));
    else Object.assign(v, { status: 'pending', file: undefined }); // redraw a missing diagram
  }
  store.saveLesson(slug, lesson);
  return lesson;
}

/** The library's fact-check for this step, if it has one for exactly this step. */
export function takeVerification(slug: string, nodeId: string): Pick<TreeNode, 'verification' | 'sources'> | null {
  if (!LIBRARY_ENABLED) return null;
  const id = store.meta(slug)?.library?.id;
  const node = store.tree(slug)?.nodes.find(n => n.id === nodeId);
  if (!id || !node) return null;
  const ln = libTree(id)?.nodes.find(n => n.id === nodeId);
  if (!ln || fingerprint(ln) !== fingerprint(node) || ln.verification.status === 'pending') return null;
  return { verification: ln.verification, sources: ln.sources };
}
