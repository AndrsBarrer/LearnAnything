import { z } from 'zod';
import { runAgent, parseJson } from './agent.js';
import { NODES_PER_VALIDATOR } from './config.js';
import type { JobCtx } from './jobs.js';
import { courseContext } from './planner.js';
import { CONCURRENCY } from './config.js';
import { currentMode } from './usage.js';
import { coursePath, store, writeJson } from './store.js';
import { buildTree, normalizeNodes, PlannerNode } from './tree.js';
import type { Source, Tree, TreeNode } from './types.js';
import { checkUrl, pMap, siteOf, cachedPageText } from './urlcheck.js';
import { contributeFrom, takeVerification } from './library.js';

const MAX_ROUNDS = 2;
const MIN_SOURCES = 2;

const SourceZ = z.object({
  url: z.string(),
  title: z.string().catch(''),
  publisher: z.string().optional().catch(undefined),
  kind: z.enum(['official-docs', 'university', 'textbook', 'reference', 'other']).catch('other'),
  supports: z.string().catch(''),
});
const NodeReport = z.object({
  id: z.string(),
  verdict: z.enum(['verified', 'needs-change', 'unverified']).catch('unverified'),
  exists: z.boolean().optional(),
  prerequisitesCorrect: z.boolean().optional(),
  orderingSensible: z.boolean().optional(),
  corrections: z.array(z.object({ field: z.string(), value: z.any().optional(), reason: z.string().catch('') })).catch([]),
  sources: z.array(SourceZ).catch([]),
  notes: z.string().catch(''),
});
const Report = z.object({
  nodes: z.array(NodeReport).catch([]),
  missingNodes: z.array(PlannerNode.extend({
    requiredBy: z.array(z.string()).catch([]),
    reason: z.string().catch(''),
    sources: z.array(SourceZ).catch([]),
  })).catch([]),
});
type Report = z.infer<typeof Report>;
type NodeReport = z.infer<typeof NodeReport>;

const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const compactTree = (t: Tree) => t.nodes.map(n => ({ id: n.id, title: n.title, summary: n.summary, prerequisites: n.prerequisites, isGoal: !!n.isGoal || undefined }));

export async function runValidator(tree: Tree, slice: string[], label: string, context: string, ctx: JobCtx, urgent = false): Promise<Report | null> {
  ctx.emit({ t: 'progress', phase: 'validator-start', validator: label, nodes: slice });
  try {
    const r = await runAgent({
      role: 'validator',
      tools: ['WebSearch', 'WebFetch'],
      maxTurns: urgent ? 10 : 14 * slice.length + 10,
      prompt: `Course context:\n${context}\n\nFull tree:\n${JSON.stringify(compactTree(tree), null, 1)}\n\nYour slice (check ONLY these nodes): ${JSON.stringify(slice)}` +
        (urgent ? `\n\nPRIORITY: the learner is waiting to start on this first step. Be fast: as soon as you have opened 2 independent reputable sources that support it, stop and report. Use at most 5 tool calls in total. Prefer well-known open textbooks and official references you can open directly.` : ''),
      onTool: (name, input: any) => ctx.emit({ t: 'tool', name, detail: String(input?.query ?? input?.url ?? '').slice(0, 160), stream: label }),
      signal: ctx.signal,
    });
    const report = Report.parse(parseJson(r.text));
    const searches = r.toolCalls.filter(c => c.name === 'WebSearch').length;
    const fetches = r.toolCalls.filter(c => c.name === 'WebFetch').length;
    ctx.log(`${label} finished: ${report.nodes.map(n => `${n.id}=${n.verdict}`).join(', ')} (${searches} searches, ${fetches} fetches)`);
    ctx.emit({ t: 'progress', phase: 'validator-done', validator: label });
    return report;
  } catch (e) {
    ctx.log(`${label} failed after retry: ${(e as Error).message}. Its nodes stay unverified.`, 'error');
    ctx.emit({ t: 'progress', phase: 'validator-failed', validator: label });
    return null;
  }
}

/** Fetch every cited URL ourselves; keep only those that load. */
export async function checkSources(sources: z.infer<typeof SourceZ>[], ctx: JobCtx) {
  const kept: Source[] = []; const dropped: { url: string; reason: string }[] = [];
  const seen = new Set<string>();
  const unique = sources.filter(s => { const k = s.url.replace(/#.*$/, ''); if (seen.has(k)) return false; seen.add(k); return true; });
  const checks = await pMap(unique, 6, s => checkUrl(s.url));
  unique.forEach((s, i) => {
    const c = checks[i];
    if (c.ok) kept.push({ ...s, fetchOk: true, httpStatus: c.status, checkedAt: new Date().toISOString() });
    else { dropped.push({ url: s.url, reason: c.reason ?? 'failed' }); ctx.log(`Dropped source (did not load: ${c.reason}): ${s.url}`, 'warn'); }
  });
  return { kept, dropped };
}

export function applyReport(node: TreeNode, rep: NodeReport, kept: Source[], dropped: { url: string; reason: string }[], round: number) {
  node.sources = kept;
  const sites = new Set(kept.map(s => siteOf(s.url)));
  const notes = [`Round ${round}: validator verdict "${rep.verdict}". ${rep.notes}`.trim()];
  if (dropped.length) notes.push(`${dropped.length} cited source(s) failed to load and were dropped.`);
  let status: TreeNode['verification']['status'] = rep.verdict;
  if (rep.verdict === 'verified' && (kept.length < MIN_SOURCES || sites.size < MIN_SOURCES)) {
    status = 'unverified';
    notes.push(`Downgraded: only ${kept.length} loadable source(s) from ${sites.size} independent site(s); ${MIN_SOURCES} required.`);
  }
  const corrections = rep.corrections.filter(c => c.field !== 'remove').map(c => `${c.field}: ${typeof c.value === 'string' ? c.value : JSON.stringify(c.value ?? '')} (${c.reason})`);
  node.verification = { status, notes, round, droppedSources: dropped, corrections: corrections.length ? corrections : undefined, exists: rep.exists };
}

/** Step 1 fast lane: planner-suggested URLs → loaded by us → judged by a separate agent. */
export async function quickConfirm(tree: Tree, id: string, context: string, ctx: JobCtx, urls = tree.firstStepSources ?? []): Promise<NodeReport | null> {
  const node = tree.nodes.find(n => n.id === id)!;
  const t0 = Date.now();
  ctx.emit({ t: 'progress', phase: 'validator-start', validator: 'fast lane', nodes: [id] });
  const candidates = urls.filter(u => /^https?:\/\//.test(u)).slice(0, 6).map(url => ({ url, title: '', kind: 'other' as const, supports: '' }));
  const { kept } = await checkSources(candidates, ctx);
  const texts = kept.map(s => ({ url: s.url, text: (cachedPageText(s.url) ?? '').slice(0, 7000) })).filter(x => x.text.length > 500);
  if (new Set(texts.map(t => siteOf(t.url))).size < MIN_SOURCES) {
    ctx.log(`Fast lane for “${node.title}”: only ${texts.length} suggested page(s) loaded with text; searching the web instead.`);
    ctx.emit({ t: 'progress', phase: 'validator-done', validator: 'fast lane' });
    return null;
  }
  try {
    const r = await runAgent({
      role: 'confirmer',
      prompt: `Course context:\n${context}\n\nStep: ${JSON.stringify({ id: node.id, title: node.title, summary: node.summary, keyConcepts: node.keyConcepts })}\n\n` +
        texts.map((t, i) => `<source n="${i + 1}" url="${t.url}">\n${t.text}\n</source>`).join('\n\n'),
      signal: ctx.signal,
    });
    const rep = NodeReport.parse({ ...(parseJson(r.text) as object), id });
    if (rep.verdict === 'unverified') { ctx.log(`Fast lane couldn't confirm “${node.title}”; searching the web instead.`); ctx.emit({ t: 'progress', phase: 'validator-done', validator: 'fast lane' }); return null; }
    // Only sources we actually loaded count.
    const loaded = new Map(kept.map(s => [s.url, s]));
    const sources = rep.sources.filter(s => loaded.has(s.url));
    applyReport(node, { ...rep, sources }, sources.map(s => ({ ...loaded.get(s.url)!, ...s, fetchOk: true })), [], 1);
    node.verification.notes.unshift(`Confirmed in the fast lane from ${sources.length} suggested reference(s) the app loaded itself (${((Date.now() - t0) / 1000).toFixed(0)} s).`);
    ctx.log(`Fast lane: “${node.title}” ${node.verification.status} in ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
    ctx.emit({ t: 'progress', phase: 'validator-done', validator: 'fast lane' });
    return node.verification.status === 'unverified' ? null : rep;
  } catch (e) {
    ctx.log(`Fast lane failed (${(e as Error).message}); searching the web instead.`, 'warn');
    ctx.emit({ t: 'progress', phase: 'validator-done', validator: 'fast lane' });
    return null;
  }
}

export interface ValidateHooks {
  /** Called as soon as a checker's nodes have been checked (sources loaded, verdict applied). */
  onSettled?: (ids: string[], tree: Tree) => void;
}

export async function validateTree(slug: string, ctx: JobCtx, hooks: ValidateHooks = {}): Promise<Tree> {
  const meta = store.meta(slug)!;
  const context = courseContext(meta);
  let tree = store.tree(slug)!;
  tree.stage = 'validating';
  store.saveTree(slug, tree);
  const changeLog: string[] = [];
  const removedIds: string[] = [];
  let toCheck = tree.nodes.filter(n => n.verification.status !== 'verified').map(n => n.id);
  let round = 0;

  while (toCheck.length && round < MAX_ROUNDS) {
    round++;
    // The first step gets a checker to itself so its lesson can start as early as possible.
    const first = tree.nodes.find(n => !n.prerequisites.length)?.id;
    const slices = round === 1 && first && toCheck.includes(first) && toCheck.length > 1
      ? [[first], ...chunk(toCheck.filter(id => id !== first), NODES_PER_VALIDATOR)]
      : chunk(toCheck, NODES_PER_VALIDATOR);
    const conc = CONCURRENCY[currentMode()].validators;
    ctx.log(`Validation round ${round}: ${toCheck.length} node(s), ${slices.length} validator agent(s), up to ${conc} in parallel.`);
    const labels = slices.map((_, i) => `validator ${round}.${i + 1}`);
    const titleOf = (id: string) => tree.nodes.find(n => n.id === id)?.title ?? id;
    ctx.emit({ t: 'progress', phase: 'round', round, validators: slices.map((s, i) => ({ label: `validator ${round}.${i + 1}`, nodes: s, titles: s.map(titleOf) })) });

    const byId = new Map(tree.nodes.map(n => [n.id, n]));
    const reportById = new Map<string, NodeReport>();

    // Fast lane for step 1: load the planner's suggested references ourselves and have a
    // separate agent judge them from their text. If it confirms, step 1 skips the web search.
    if (round === 1 && first && slices[0]?.length === 1 && slices[0][0] === first && tree.firstStepSources?.length) {
      const ok = await quickConfirm(tree, first, context, ctx);
      if (ok) {
        reportById.set(first, ok);
        ctx.emit({ t: 'progress', phase: 'validator-done', validator: labels[0] });
        slices.shift(); labels.shift();
        store.saveTree(slug, tree);
        ctx.emit({ t: 'progress', phase: 'settled', nodes: [{ id: first, status: byId.get(first)?.verification.status }] });
        try { hooks.onSettled?.([first], tree); } catch (e) { ctx.log(`Hook failed: ${(e as Error).message}`, 'warn'); }
      }
    }
    // Apply each checker's verdicts (and load its cited URLs) as soon as it finishes.
    const reports = await pMap(slices, conc, async (slice, i) => {
      const rep = await runValidator(tree, slice, labels[i], context, ctx, round === 1 && slice.length === 1 && slice[0] === first);
      if (!rep) {
        for (const id of slice) {
          const n = byId.get(id);
          if (n) n.verification = { status: 'unverified', notes: [`Round ${round}: validator agent failed; not checked.`], round };
        }
      } else {
        const mine = rep.nodes.filter(nr => slice.includes(nr.id));
        mine.forEach(nr => reportById.set(nr.id, nr));
        await pMap(mine, 4, async nr => {
          const node = byId.get(nr.id);
          if (!node) return;
          const { kept, dropped } = await checkSources(nr.sources, ctx);
          applyReport(node, nr, kept, dropped, round);
        });
        for (const id of slice) {
          const n = byId.get(id);
          if (n && n.verification.round !== round) n.verification = { status: 'unverified', notes: [`Round ${round}: validator did not report on this node.`], round };
        }
        // Step 1 is what the learner is waiting on: if its checker was blocked by sites (403 /
        // JavaScript-only pages), open the URLs it found with a real browser and judge their text.
        const fn = first && slice.length === 1 && slice[0] === first ? byId.get(first) : null;
        const fr = fn ? mine.find(x => x.id === first) : null;
        if (fn && fr && fn.verification.status !== 'verified') {
          const urls = [...new Set([...fr.sources.map(s => s.url), ...(fr.notes.match(/https?:\/\/[^\s)'"\],]+/g) ?? []), ...(tree.firstStepSources ?? [])])];
          if (urls.length >= 2) {
            ctx.log(`Retrying “${fn.title}” with pages the app opens itself (${urls.length} candidates)…`);
            const again = await quickConfirm(tree, fn.id, context, ctx, urls.slice(0, 6));
            if (again) reportById.set(fn.id, again);
          }
        }
      }
      store.saveTree(slug, tree);
      ctx.emit({ t: 'progress', phase: 'settled', nodes: slice.map(id => ({ id, status: byId.get(id)?.verification.status })) });
      try { hooks.onSettled?.(slice, tree); } catch (e) { ctx.log(`Hook failed: ${(e as Error).message}`, 'warn'); }
      return rep;
    });
    if (ctx.signal.aborted) throw new Error('Cancelled');
    if (reports.every(r => r === null)) {
      throw new Error('Every validator agent failed (see the activity log for the reason). Nothing was marked verified. Check your network and Claude Code login, then resume validation.');
    }
    writeJson(coursePath(slug, 'validation', `round-${round}.json`), { at: new Date().toISOString(), slices, reports });
    const missing = reports.flatMap(r => r?.missingNodes ?? []).filter(m => !byId.has(m.id));
    store.saveTree(slug, tree);
    ctx.emit({ t: 'progress', phase: 'applied', round });

    const needsWork = tree.nodes.filter(n => n.verification.status === 'needs-change' ||
      (n.verification.status === 'unverified' && reportById.get(n.id)?.exists === false));
    if (!needsWork.length && !missing.length) break;
    if (round >= MAX_ROUNDS) break;

    // Reconcile.
    ctx.log(`Reconciler: ${needsWork.length} node(s) need changes, ${missing.length} missing node(s) proposed.`);
    const r = await runAgent({
      role: 'reconciler',
      prompt: `Course context:\n${context}\n\nCurrent tree:\n${JSON.stringify(compactTree(tree).map((n, i) => ({ ...n, estimatedMinutes: tree.nodes[i].estimatedMinutes, difficulty: tree.nodes[i].difficulty, keyConcepts: tree.nodes[i].keyConcepts })), null, 1)}\n\nValidator reports:\n${JSON.stringify(reports.filter(Boolean).map(rep => ({ nodes: rep!.nodes.map(({ sources, ...x }) => ({ ...x, sources: sources.map(s => s.url) })), missingNodes: rep!.missingNodes.map(({ sources, ...x }) => ({ ...x, sources: sources.map(s => s.url) })) })), null, 1)}`,
      onText: d => ctx.emit({ t: 'text', d, stream: 'reconciler' }),
      signal: ctx.signal,
    });
    const rec = z.object({
      nodes: z.array(PlannerNode),
      removedIds: z.array(z.string()).catch([]),
      changedIds: z.array(z.string()).catch([]),
      changeLog: z.array(z.string()).catch([]),
    }).parse(parseJson(r.text));
    rec.changeLog.forEach(l => { changeLog.push(`Round ${round}: ${l}`); ctx.log(`Reconciler: ${l}`); });

    const prev = new Map(tree.nodes.map(n => [n.id, n]));
    // New nodes proposed by validators come with their own (unchecked) sources.
    for (const m of missing) {
      const { kept, dropped } = await checkSources(m.sources, ctx);
      prev.set(m.id, { ...(m as any), sources: kept, verification: { status: 'pending', notes: [`Added in round ${round}: ${m.reason}`], round, droppedSources: dropped } });
    }
    const { nodes, fixes } = normalizeNodes(rec.nodes as any, prev);
    fixes.forEach(f => ctx.log(`Structure fix: ${f}`, 'warn'));
    const newIds = new Set(nodes.map(n => n.id));
    for (const id of prev.keys()) if (!newIds.has(id) && tree.nodes.some(n => n.id === id)) { removedIds.push(id); changeLog.push(`Round ${round}: removed "${id}"`); }

    // Re-validate: anything changed/added, plus anything still needing change.
    const changed = new Set(rec.changedIds.filter(id => newIds.has(id)));
    for (const n of nodes) {
      const old = tree.nodes.find(o => o.id === n.id);
      if (!old) changed.add(n.id);
      else if (old.title !== n.title || old.summary !== n.summary || old.prerequisites.join() !== n.prerequisites.join()) changed.add(n.id);
      if (n.verification.status === 'needs-change') changed.add(n.id);
    }
    for (const n of nodes) if (changed.has(n.id)) n.verification = { ...n.verification, status: 'pending' };
    tree = buildTree(nodes, { ...tree, stage: 'validating' });
    store.saveTree(slug, tree);
    toCheck = [...changed];
    ctx.emit({ t: 'progress', phase: 'reconciled', round, changed: toCheck });
  }

  // Anything not settled as verified is shown honestly as unverified.
  for (const n of tree.nodes) {
    if (n.verification.status !== 'verified') {
      if (n.verification.status === 'needs-change') n.verification.notes.push(`Validator still suggested changes after ${MAX_ROUNDS} rounds; treat with care.`);
      if (n.verification.status === 'pending') n.verification.notes.push('Not re-validated after the last change.');
      n.verification.status = 'unverified';
    }
  }
  tree.stage = 'validated';
  tree.validation = { rounds: round, changeLog, removedIds, finishedAt: new Date().toISOString() };
  store.saveTree(slug, tree);
  const v = tree.nodes.filter(n => n.verification.status === 'verified').length;
  ctx.log(`Validation complete: ${v}/${tree.nodes.length} nodes verified with ≥${MIN_SOURCES} loadable independent sources.`);
  return tree;
}

// ---------- On-demand checking (Lean mode) ----------
/** Cheap candidate search: ≤2 web searches, no fetching. */
async function findCandidates(node: TreeNode, context: string, ctx: JobCtx): Promise<string[]> {
  try {
    const r = await runAgent({
      role: 'finder', tools: ['WebSearch'], maxTurns: 4,
      prompt: `Course context:\n${context.slice(0, 1500)}\n\nStep: ${node.title}: ${node.summary}\nKey concepts: ${node.keyConcepts.join('; ')}`,
      onTool: (name, input: any) => ctx.emit({ t: 'tool', name, detail: String(input?.query ?? '').slice(0, 160) }),
      signal: ctx.signal,
    });
    const urls = (parseJson<{ urls: string[] }>(r.text).urls ?? []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u));
    ctx.log(`Found ${urls.length} candidate page(s) for “${node.title}”.`);
    return urls.slice(0, 6);
  } catch (e) { ctx.log(`Candidate search failed: ${(e as Error).message}`, 'warn'); return []; }
}

const inflight = new Map<string, Promise<TreeNode | null>>();

/**
 * Check one step now: fast lane from the planner's suggested references, falling back to a
 * web-searching checker for just this step. Saves the result into the stored tree.
 */
export function checkNode(slug: string, id: string, ctx: JobCtx, opts: { urgent?: boolean; force?: boolean } = {}): Promise<TreeNode | null> {
  const key = `${slug}/${id}`;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      const tree = store.tree(slug);
      const node = tree?.nodes.find(n => n.id === id);
      if (!tree || !node) return null;
      if (node.verification.status !== 'pending' && !(opts.force && node.verification.status === 'unverified')) return node;
      // Already checked for the shared library: reuse that check.
      const shared = node.verification.status === 'pending' ? takeVerification(slug, id) : null;
      if (shared) {
        const fresh = store.tree(slug)!;
        const target = fresh.nodes.find(n => n.id === id);
        if (target) { Object.assign(target, shared); store.saveTree(slug, fresh); }
        ctx.log(`“${node.title}”: ${shared.verification.status} (checked earlier for the shared library).`);
        ctx.emit({ t: 'progress', phase: 'checked', nodeId: id, status: shared.verification.status });
        return target ?? node;
      }
      const context = courseContext(store.meta(slug)!);
      ctx.emit({ t: 'progress', phase: 'checking', nodeId: id, title: node.title });
      ctx.log(`Checking “${node.title}” against real sources…`);
      // Lane 1: the planner's suggested pages (free to load; one cheap judgement).
      let ok = node.candidateSources?.length && !opts.force ? await quickConfirm(tree, id, context, ctx, node.candidateSources) : null;
      // Lane 2: a cheap search for candidate pages (no page-reading loop), then the same judgement.
      if (!ok && !opts.force) {
        const urls = await findCandidates(node, context, ctx);
        if (urls.length >= 2) ok = await quickConfirm(tree, id, context, ctx, urls);
      }
      // Lane 3: the thorough web-searching checker. In Lean mode only when explicitly asked ("Check again").
      if (!ok && currentMode() === 'lean' && !opts.force) {
        node.verification = { status: 'unverified', round: 1, notes: ['Not confirmed by the quick checks (the suggested and searched pages didn’t confirm it). Use “Check again” for a thorough check.'] };
      } else if (!ok) {
        const rep = await runValidator(tree, [id], `check ${id}`, context, ctx, !!opts.urgent);
        const nr = rep?.nodes.find(x => x.id === id);
        if (nr) {
          const { kept, dropped } = await checkSources(nr.sources, ctx);
          applyReport(node, nr, kept, dropped, 1);
          ok = nr;
          // Many reputable sites block the checker's fetch tool (403) or render with JavaScript.
          // The app can open those itself with a real browser: judge them from their actual text.
          if ((node.verification.status as string) !== 'verified') {
            const urls = [...new Set([...nr.sources.map(s => s.url), ...(nr.notes.match(/https?:\/\/[^\s)'"\],]+/g) ?? []), ...(node.candidateSources ?? [])])];
            if (urls.length >= 2) {
              ctx.log(`Retrying “${node.title}” with pages the app opens itself (${urls.length} candidates)…`);
              const again = await quickConfirm(tree, id, context, ctx, urls.slice(0, 6));
              if (again) ok = again;
            }
          }
        } else {
          node.verification = { status: 'unverified', notes: ['The checker could not confirm this step.'], round: 1 };
        }
      }
      // Merge into the freshest stored tree (other steps may have been checked meanwhile).
      const fresh = store.tree(slug)!;
      const target = fresh.nodes.find(n => n.id === id);
      if (target) { target.verification = node.verification; target.sources = node.sources; store.saveTree(slug, fresh); }
      ctx.emit({ t: 'progress', phase: 'checked', nodeId: id, status: node.verification.status });
      ctx.log(`“${node.title}”: ${node.verification.status}.`);
      contributeFrom(slug);
      return target ?? node;
    })().finally(() => setTimeout(() => inflight.delete(key), 1000)));
  }
  return inflight.get(key)!;
}

/** The steps a learner is likely to open next after `id` (its dependents), for checking ahead. */
export function nextSteps(tree: Tree, id: string) {
  return tree.nodes.filter(n => n.prerequisites.includes(id) && n.verification.status === 'pending').map(n => n.id).slice(0, 3);
}
