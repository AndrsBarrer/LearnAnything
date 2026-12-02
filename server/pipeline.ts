import { startJob, runningJob, type JobCtx } from './jobs.js';
import { planTree, courseContext } from './planner.js';
import { store } from './store.js';
import { buildTree, normalizeNodes } from './tree.js';
import type { Tree, TreeNode } from './types.js';
import { currentMode } from './usage.js';
import { VERIFY_UPFRONT } from './config.js';
import { publish } from './library.js';

/** Whether new courses are checked step by step as the learner advances (the default in every mode). */
export const checksAsYouGo = () => !VERIFY_UPFRONT || currentMode() === 'lean';

/** Check the given steps in the background ("check ahead" while the learner studies). */
export function checkAhead(slug: string, ids: string[], force = false) {
  for (const id of ids) {
    startJob('check', `check-${slug}-${id}`, async ctx => { validateModule ??= await import('./validate.js'); return validateModule.checkNode(slug, id, ctx, { force }); }, { slug, waitOnLimit: true });
  }
}

/** The step the learner starts with: the first node with no prerequisites. */
export const firstNodeId = (tree: Tree) => tree.nodes.find(n => !n.prerequisites.length)?.id ?? null;

let lessonsModule: typeof import('./lessons.js') | null = null;
let validateModule: typeof import('./validate.js') | null = null;

/**
 * Start writing lesson 1 the moment its step is usable, while the rest of the path is still
 * being planned/checked. Uses the normal lesson job key, so opening the lesson attaches to it.
 */
function maybeStartFirstLesson(slug: string, tree: Tree, ctx: JobCtx, anyway = false) {
  const id = firstNodeId(tree);
  const node = tree.nodes.find(n => n.id === id);
  if (!id || !node) return;
  // Start on 'verified', or on 'needs-change' when the topic is real and has 2+ loadable sources
  // from different sites: the checker's corrections are given to the lesson writer.
  const v = node.verification;
  const sites = new Set(node.sources.map(s => { try { return new URL(s.url).hostname.replace(/^www\./, ''); } catch { return s.url; } }));
  const usable = v.status === 'verified' || (v.status === 'needs-change' && v.exists !== false && node.sources.length >= 2 && sites.size >= 2);
  // At the end of checking, write lesson 1 even if step 1 stayed unverified (it shows a warning).
  if (!usable && !(anyway && v.status !== 'pending')) return;
  if (store.lesson(slug, id) || runningJob(`lesson-${slug}-${id}`)) return;
  const jobId = startJob('lesson', `lesson-${slug}-${id}`, lctx => lessonsModule!.generateLesson(slug, id, lctx), { slug, waitOnLimit: true });
  ctx.log(v.status === 'verified'
    ? `“${node.title}” is verified: writing your first lesson now, while the rest is checked.`
    : `“${node.title}” is a real topic with ${node.sources.length} sources; writing lesson 1 now with the checker's corrections applied.`);
  ctx.emit({ t: 'progress', phase: 'first-lesson', nodeId: id, title: node.title, jobId });
}

/** Copy step-1 verification from the early check into whatever tree is stored now. */
function mergeEarly(slug: string, early: TreeNode) {
  const t = store.tree(slug);
  const n = t?.nodes.find(x => x.id === early.id);
  if (!t || !n || n.verification.status === 'verified') return t;
  n.verification = early.verification; n.sources = early.sources;
  store.saveTree(slug, t);
  return t;
}

/** Plan (if needed) then validate a course tree. One running pipeline per course. */
export function startPipeline(slug: string, opts: { replan?: boolean; full?: boolean } = {}) {
  return startJob('pipeline', `pipeline-${slug}`, async ctx => {
    lessonsModule ??= await import('./lessons.js');
    validateModule ??= await import('./validate.js');
    let tree = store.tree(slug);
    let early: Promise<TreeNode | null> | null = null;

    if (!tree || opts.replan) {
      // As soon as the planner has written step 1 (and its suggested sources), confirm it and
      // start lesson 1, while the planner is still writing the rest of the path.
      tree = await planTree(slug, ctx, (raw, sources) => {
        early = (async () => {
          const { nodes } = normalizeNodes([{ ...raw, prerequisites: [] }]);
          const meta = store.meta(slug)!;
          const prov = buildTree(nodes, { title: meta.topic, goalStatement: '', stage: 'draft', firstStepSources: sources.slice(0, 4) });
          ctx.log(`Step 1 drafted: “${nodes[0].title}”. Checking it now, while the rest is planned.`);
          const ok = await validateModule!.quickConfirm(prov, nodes[0].id, courseContext(meta), ctx);
          if (!ok) return null;
          const node = prov.nodes[0];
          // Never overwrite the full plan with the one-step draft: decide by what's stored now.
          const stored = store.tree(slug);
          if (stored && stored.nodes.length > 1) { const t = mergeEarly(slug, node); if (t) maybeStartFirstLesson(slug, t, ctx); }
          else { store.saveTree(slug, prov); maybeStartFirstLesson(slug, prov, ctx); }
          return node;
        })().catch(e => { ctx.log(`Early check failed: ${(e as Error).message}`, 'warn'); return null; });
      });
      // If the early check already finished, carry its result into the full tree.
      const done = early ? await Promise.race([early, new Promise<null>(r => setTimeout(() => r(null), 0))]) : null;
      if (done) tree = mergeEarly(slug, done) ?? tree;
      // Let a nearly-finished early check land before validating (avoids checking step 1 twice).
      if (early) {
        const n = await Promise.race([early, new Promise<null | 'timeout'>(r => setTimeout(() => r('timeout'), 20000))]);
        if (n && n !== 'timeout') tree = mergeEarly(slug, n) ?? tree;
        else if (n === null) { tree = store.tree(slug)!; tree.firstStepSources = []; store.saveTree(slug, tree); } // fast lane already tried
      }
    }
    // Check as you go: don't check the whole path up front. Step 1 is checked (above, or now), the
    // steps right after it are checked in the background, and every other step when it's reached.
    if (checksAsYouGo() && !opts.full && tree!.stage !== 'validated') {
      tree = store.tree(slug)!;
      for (const n of tree.nodes) if (n.verification.status === 'pending') n.verification.notes = ['Not checked yet: each step is checked when you reach it.'];
      tree.stage = 'validated';
      tree.validation = { mode: 'on-demand', rounds: 0, changeLog: [], removedIds: [], finishedAt: new Date().toISOString() };
      store.saveTree(slug, tree);
      const first = firstNodeId(tree);
      if (first) {
        const n = await validateModule.checkNode(slug, first, ctx, { urgent: true });
        if (n) maybeStartFirstLesson(slug, store.tree(slug)!, ctx, true);
        checkAhead(slug, validateModule.nextSteps(store.tree(slug)!, first));
      }
      store.touch(slug);
      publish(slug);
      return { stage: 'validated', nodes: tree.nodes.length, mode: 'on-demand' };
    }
    if (tree!.stage !== 'validated' || opts.full) {
      if (opts.full && tree!.stage === 'validated') { tree!.stage = 'validating'; if (tree!.validation) tree!.validation.mode = 'upfront'; store.saveTree(slug, tree!); }
      maybeStartFirstLesson(slug, tree!, ctx);
      tree = await validateModule.validateTree(slug, ctx, { onSettled: (_ids, t) => maybeStartFirstLesson(slug, t, ctx) });
    }
    const id = firstNodeId(tree!);
    const lesson = id ? store.lesson(slug, id) : null;
    const node = tree!.nodes.find(n => n.id === id);
    if (lesson && node && node.verification.round > 1) ctx.log(`Note: “${node.title}” changed during checking after its lesson was written. Use “Rewrite lesson” if it looks off.`, 'warn');
    if (!lesson) maybeStartFirstLesson(slug, tree!, ctx, true);
    store.touch(slug);
    publish(slug);
    return { stage: tree!.stage, nodes: tree!.nodes.length };
  }, { slug, waitOnLimit: true });
}
