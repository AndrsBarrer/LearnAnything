import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import { computeStates } from './state.js';
import type { CourseMeta, Tree, Progress, Lesson, Note, Thread, QuizAttempt, Quiz } from './types.js';

export function slugify(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim()
    .replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 50) || 'course';
}

const safe = (part: string) => {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(part)) throw new Error(`Invalid path part: ${part}`);
  return part;
};

export const coursePath = (slug: string, ...rest: string[]) =>
  path.join(DATA_DIR, safe(slug), ...rest.map(r => r.split('/').map(safe).join('/')));

export function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function writeText(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** Writes for a course that has been deleted are refused, so a still-running job can't resurrect it. */
function courseWrite(slug: string, file: string, data: unknown) {
  if (!fs.existsSync(coursePath(slug, 'course.json'))) throw new Error('This course was deleted.');
  writeJson(file, data);
}

export const store = {
  listCourses(): (CourseMeta & { nodeCount: number; mastered: number; stage?: string })[] {
    if (!fs.existsSync(DATA_DIR)) return [];
    return fs.readdirSync(DATA_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => {
        const meta = readJson<CourseMeta | null>(path.join(DATA_DIR, d.name, 'course.json'), null);
        if (!meta) return null;
        const tree = this.tree(d.name);
        const prog = this.progress(d.name);
        const states = tree ? computeStates(tree, prog) : {};
        return {
          ...meta,
          title: tree?.title, goalStatement: tree?.goalStatement,
          minutesLeft: tree?.nodes.filter(n => states[n.id] !== 'mastered').reduce((a, n) => a + n.estimatedMinutes, 0) ?? 0,
          verified: tree?.nodes.filter(n => n.verification.status === 'verified').length ?? 0,
          thumb: tree?.nodes.map(n => ({ id: n.id, p: n.prerequisites, s: states[n.id], g: !!n.isGoal })) ?? [],
          nodeCount: tree?.nodes.length ?? 0,
          mastered: Object.values(prog.nodes).filter(n => n.state === 'mastered').length,
          stage: tree?.stage,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b!.updatedAt.localeCompare(a!.updatedAt)) as any;
  },
  uniqueSlug(topic: string) {
    const base = slugify(topic);
    let s = base, i = 2;
    while (fs.existsSync(path.join(DATA_DIR, s))) s = `${base}-${i++}`;
    return s;
  },
  meta: (slug: string) => readJson<CourseMeta | null>(coursePath(slug, 'course.json'), null),
  saveMeta: (m: CourseMeta) => writeJson(coursePath(m.slug, 'course.json'), { ...m, updatedAt: new Date().toISOString() }),
  touch(slug: string) { const m = this.meta(slug); if (m) this.saveMeta(m); },
  tree: (slug: string) => readJson<Tree | null>(coursePath(slug, 'tree.json'), null),
  saveTree: (slug: string, t: Tree) => courseWrite(slug, coursePath(slug, 'tree.json'), t),
  progress: (slug: string) => readJson<Progress>(coursePath(slug, 'progress.json'), { nodes: {}, concepts: {} }),
  saveProgress: (slug: string, p: Progress) => courseWrite(slug, coursePath(slug, 'progress.json'), p),
  lesson: (slug: string, nodeId: string) => readJson<Lesson | null>(coursePath(slug, 'lessons', `${nodeId}.json`), null),
  saveLesson(slug: string, l: Lesson) {
    if (!fs.existsSync(coursePath(slug, 'course.json'))) throw new Error('This course was deleted.');
    writeJson(coursePath(slug, 'lessons', `${l.nodeId}.json`), l);
    writeText(coursePath(slug, 'lessons', `${l.nodeId}.md`), l.markdown); // human-readable copy
  },
  notes: (slug: string, nodeId: string) => readJson<Note[]>(coursePath(slug, 'notes', `${nodeId}.json`), []),
  saveNotes: (slug: string, nodeId: string, n: Note[]) => courseWrite(slug, coursePath(slug, 'notes', `${nodeId}.json`), n),
  thread: (slug: string, id: string) => readJson<Thread | null>(coursePath(slug, 'threads', `${id}.json`), null),
  saveThread: (slug: string, t: Thread) => courseWrite(slug, coursePath(slug, 'threads', `${t.id}.json`), t),
  threads(slug: string, nodeId: string): Thread[] {
    const dir = coursePath(slug, 'threads');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.json'))
      .map(f => readJson<Thread | null>(path.join(dir, f), null))
      .filter((t): t is Thread => !!t && t.nodeId === nodeId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  quiz: (slug: string, id: string) => readJson<Quiz | null>(coursePath(slug, 'quizzes', `${id}.json`), null),
  saveQuiz: (slug: string, q: Quiz) => courseWrite(slug, coursePath(slug, 'quizzes', `${q.id}.json`), q),
  quizzes(slug: string): Quiz[] {
    const dir = coursePath(slug, 'quizzes');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => readJson<Quiz | null>(path.join(dir, f), null))
      .filter((q): q is Quiz => !!q).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },
  history: (slug: string) => readJson<QuizAttempt[]>(coursePath(slug, 'quiz-history.json'), []),
  saveHistory: (slug: string, h: QuizAttempt[]) => courseWrite(slug, coursePath(slug, 'quiz-history.json'), h),
  deleteCourse(slug: string) { fs.rmSync(coursePath(slug), { recursive: true, force: true }); },
};

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
