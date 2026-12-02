/**
 * Self-test for the shared library and plan limits. No Claude calls: it builds fake courses in a
 * temporary data folder and checks what is published, matched, reused and limited.
 * Run: npm run selftest
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate from the real data/ folder and use Pro's limits. Set before the app modules load.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-selftest-'));
process.env.LEARN_DATA_DIR = DATA_DIR;
process.env.LEARN_PLAN = 'pro';
const { store, coursePath, writeText } = await import('../server/store.js');
const { topicKey, levelBand, publish, findMatches, instantiate, takeLesson, takeVerification, contributeFrom } = await import('../server/library.js');
const { currentPlan, assertCanCreateCourse, recordCourseCreated, assertCanAsk, recordAsk, allowedMode, assertMode, usage } = await import('../server/plans.js');
type CourseMeta = import('../server/types.js').CourseMeta;
type Tree = import('../server/types.js').Tree;
type Lesson = import('../server/types.js').Lesson;

try {
// ---------- shared library ----------
const profile = { dims: [{ id: 'd', label: 'Math', levels: ['a','b','c','d','e'], now: 1, goal: 3 }], style: { rigor: 2, handsOn: 2 } };
assert.equal(topicKey('How transformers work'), topicKey('Transformers'));
assert.equal(topicKey('Music theory for guitar'), topicKey('guitar music theory'));
assert.notEqual(topicKey('Rust ownership'), topicKey('Rust borrowing'));
assert.equal(levelBand(profile), 'beginner-to-advanced');
assert.equal(levelBand(undefined), 'any');

const now = new Date().toISOString();
const meta: CourseMeta = { slug: store.uniqueSlug('How transformers work'), topic: 'How transformers work', profile, mode: 'balanced', createdAt: now, updatedAt: now };
store.saveMeta(meta);
const node = (id: string, status: any, prereq: string[] = []) => ({ id, title: id.toUpperCase(), summary: `About ${id}`, prerequisites: prereq, estimatedMinutes: 30, difficulty: 2, keyConcepts: [id],
  verification: { status, notes: [], round: 1 }, sources: status === 'verified' ? [{ url: 'https://a.org', title: 'A', kind: 'reference', supports: 'x' }, { url: 'https://b.edu', title: 'B', kind: 'university', supports: 'y' }] : [] });
const tree: Tree = { title: 'Transformers', goalStatement: 'Understand attention', stage: 'validated', nodes: [node('attn', 'verified'), node('heads', 'pending', ['attn']), node('goal', 'pending', ['heads'])] as any,
  edges: [], validation: { mode: 'on-demand', rounds: 0, changeLog: [], removedIds: [] } };
store.saveTree(meta.slug, tree);
const lesson: Lesson = { nodeId: 'attn', markdown: '# Attention\n' + 'x'.repeat(500), visuals: [{ key: 'v1', idea: 'i', content: 'c', kind: 'svg', caption: 'cap', status: 'ready', file: 'attn-v1.svg' }], sourcesUsed: [], createdAt: now };
store.saveLesson(meta.slug, lesson);
writeText(coursePath(meta.slug, 'diagrams', 'attn-v1.svg'), '<svg/>');

publish(meta.slug);
assert.equal(store.meta(meta.slug)!.library?.role, 'source');
let m = findMatches('Transformers', profile, 'lean');
assert.equal(m.length, 1); assert.equal(m[0].lessons, 1); assert.equal(m[0].verified, 1);
assert.equal(findMatches('Transformers', profile, 'full').length, 0, 'a Balanced entry must not serve Full');
assert.equal(findMatches('Transformers', undefined, 'balanced').length, 0, 'different level must not match');

// A Balanced copy takes the lesson + check, then contributes its own check of "heads".
const copy = instantiate(m[0].id, { topic: 'transformers', profile, mode: 'balanced' });
assert.equal(copy.library?.role, 'copy');
assert.ok(takeVerification(copy.slug, 'attn'));
assert.equal(takeVerification(copy.slug, 'heads'), null);
const got = takeLesson(copy.slug, 'attn');
assert.ok(got && fs.existsSync(coursePath(copy.slug, 'diagrams', 'attn-v1.svg')));
assert.equal(takeLesson(copy.slug, 'heads'), null);
const ct = store.tree(copy.slug)!; ct.nodes[1].verification = { status: 'verified', notes: ['ok'], round: 1 }; store.saveTree(copy.slug, ct);
contributeFrom(copy.slug);
assert.equal(findMatches('transformers', profile, 'balanced')[0].verified, 2);
assert.equal(findMatches('transformers', profile, 'balanced')[0].uses, 1);

// A Lean copy must not contribute lessons to a Balanced entry.
const lean = instantiate(m[0].id, { topic: 'transformers', profile, mode: 'lean' });
store.saveLesson(lean.slug, { ...lesson, nodeId: 'heads', visuals: [] });
contributeFrom(lean.slug);
assert.equal(findMatches('transformers', profile, 'balanced')[0].lessons, 1);
// A lesson with diagrams still pending is not published yet; once done, it is.
store.saveLesson(copy.slug, { ...lesson, nodeId: 'heads', visuals: [{ ...lesson.visuals[0], key: 'v2', status: 'pending', file: undefined }] });
contributeFrom(copy.slug);
assert.equal(findMatches('transformers', profile, 'balanced')[0].lessons, 1);
store.saveLesson(copy.slug, { ...lesson, nodeId: 'heads', visuals: [] });
contributeFrom(copy.slug);
assert.equal(findMatches('transformers', profile, 'balanced')[0].lessons, 2);
// A second, different course on the same topic doesn't overwrite the entry.
const other: CourseMeta = { ...meta, slug: store.uniqueSlug('transformers'), createdAt: now };
store.saveMeta(other); store.saveTree(other.slug, { ...tree, nodes: [node('x', 'verified'), node('y', 'pending', ['x'])] as any }); publish(other.slug);
assert.equal(store.meta(other.slug)!.library, undefined);
assert.equal(findMatches('transformers', profile, 'balanced')[0].nodeCount, 3);
console.log('✓ shared library');

// ---------- plan limits ----------
assert.equal(currentPlan().id, 'pro'); assert.equal(currentPlan().priceUsd, 20);
for (let i = 0; i < 3; i++) { assertCanCreateCourse(); recordCourseCreated(); }
assert.throws(() => assertCanCreateCourse(), (e: any) => e.status === 402 && /3 of 3/.test(e.message));
for (let i = 0; i < 200; i++) { assertCanAsk(); recordAsk(); }
assert.throws(() => assertCanAsk(), /fair-use/);
assert.equal(allowedMode('full'), 'balanced'); assert.equal(allowedMode('lean'), 'lean');
assert.throws(() => assertMode('full'), /Full mode isn't included in Pro/);
// New month resets the course counter.
const meter = JSON.parse(fs.readFileSync(`${DATA_DIR}/.meter.json`, "utf8")); meter.month = "2000-01"; meter.day = "2000-01-01"; fs.writeFileSync(`${DATA_DIR}/.meter.json`, JSON.stringify(meter));
assert.equal(usage().newCourses.used, 0); assert.equal(usage().asks.used, 0);
console.log('✓ plan limits');
} finally {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}
