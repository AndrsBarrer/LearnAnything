import { runAgent, parseJson } from './agent.js';
import type { JobCtx } from './jobs.js';
import { store } from './store.js';
import { currentMode } from './usage.js';
import { VERIFY_UPFRONT } from './config.js';
import { PlannerOutput, normalizeNodes, buildTree } from './tree.js';
import type { CourseMeta } from './types.js';

const RIGOR = ['very intuitive: analogies and pictures first, minimal formalism', 'mostly intuitive, light formalism', 'balanced intuition and precision', 'precise, with definitions and some derivations', 'rigorous: formal definitions, derivations and proofs'];
const HANDS_ON = ['concepts and understanding first, little practice', 'mostly conceptual, some examples', 'balanced concepts and worked examples', 'practical: many worked examples and exercises', 'hands-on: learn by doing, exercises and code/practice everywhere'];

export function profileContext(p?: CourseMeta['profile']) {
  if (!p) return '';
  const lines = p.dims.map(d => d.unsure
    ? `- ${d.label}: the learner is NOT SURE of their level${d.note ? ` (in their words: "${d.note}")` : ''}. Don't assume it: include a short refresher node or a quick check early, and keep the bar for skipping it high.`
    : `- ${d.label}: now "${d.levels[d.now] ?? d.now}" (${d.now}/4) → goal "${d.levels[d.goal] ?? d.goal}" (${d.goal}/4)${d.note ? `; learner adds: "${d.note}"` : ''}`);
  return [
    lines.length ? `Self-assessed understanding (now → goal), 0 = none, 4 = expert:\n${lines.join('\n')}` : '',
    `Learning style: explanations should be ${RIGOR[p.style.rigor] ?? RIGOR[2]}; practice: ${HANDS_ON[p.style.handsOn] ?? HANDS_ON[2]}.`,
  ].filter(Boolean).join('\n');
}

export function courseContext(m: CourseMeta) {
  return [
    profileContext(m.profile),
    `Topic: ${m.topic}`,
    m.level && `Current level: ${m.level}`,
    m.goal && `Goal: ${m.goal}`,
    m.timeAvailable && `Time available: ${m.timeAvailable}`,
    ...(m.clarifications ?? []).filter(c => c.answer).map(c => `Q: ${c.question}\nA: ${c.answer}`),
  ].filter(Boolean).join('\n');
}

export async function suggestDimensions(topic: string) {
  const r = await runAgent({ role: 'dimensions', prompt: `Subject: ${topic}` });
  const out = parseJson<{ dimensions: any[] }>(r.text);
  const clamp = (n: unknown, d: number) => Math.max(0, Math.min(4, Math.round(Number.isFinite(Number(n)) ? Number(n) : d)));
  return (out.dimensions ?? []).filter(d => d?.label && Array.isArray(d.levels) && d.levels.length >= 5).slice(0, 5).map((d, i) => {
    const now = clamp(d.now, 1);
    return { id: String(d.id || `dim-${i}`), label: String(d.label).slice(0, 40), description: String(d.description ?? '').slice(0, 140),
      levels: d.levels.slice(0, 5).map((l: unknown) => String(l).slice(0, 60)), now, goal: Math.max(now, clamp(d.goal, 3)) };
  });
}

export async function clarify(input: Pick<CourseMeta, 'topic' | 'level' | 'goal' | 'timeAvailable' | 'profile'>) {
  const r = await runAgent({ role: 'clarifier', prompt: courseContext({ ...input, slug: '', createdAt: '', updatedAt: '' }) });
  const out = parseJson<{ questions: { id: string; question: string; options?: string[] }[] }>(r.text);
  return (out.questions ?? []).slice(0, 3);
}

/** Pull the first complete node object (and the step-1 source list) out of a partial JSON stream. */
export function earlyFirstNode(text: string): { node: any; sources: string[] } | null {
  const srcM = text.match(/"firstStepSources"\s*:\s*\[([^\]]*)\]/);
  const nodesAt = text.search(/"nodes"\s*:\s*\[/);
  if (!srcM || nodesAt < 0) return null;
  const start = text.indexOf('{', nodesAt);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        const node = JSON.parse(text.slice(start, i + 1));
        const sources = JSON.parse(`[${srcM[1]}]`).filter((u: unknown) => typeof u === 'string' && /^https?:\/\//.test(u));
        return node?.id && Array.isArray(node.prerequisites) && !node.prerequisites.length ? { node, sources } : null;
      } catch { return null; }
    }
  }
  return null;
}

export async function planTree(slug: string, ctx: JobCtx, onEarlyFirst?: (node: any, sources: string[]) => void) {
  const meta = store.meta(slug)!;
  ctx.log('Planner agent is drafting the progression tree…');
  let lastErr = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let streamed = '', early = false;
    const mode = currentMode();
    const r = await runAgent({
      role: 'planner',
      // Every mode plans the same, complete path: modes only change how the app does its work.
      // When steps are checked as you go, ask for suggested sources per step so those checks are cheap.
      systemExtra: !VERIFY_UPFRONT || mode === 'lean'
        ? 'For EVERY node also include "candidateSources": 2 or 3 URLs of well-known, stable, reputable pages from different organisations that teach that node, only URLs you are highly confident exist exactly as written (they will be loaded and checked).'
        : undefined,
      prompt: courseContext(meta) + (lastErr ? `\n\nYour previous answer was invalid: ${lastErr}. Return valid JSON only.` : ''),
      onText: d => {
        ctx.emit({ t: 'text', d, stream: 'planner' });
        if (early || !onEarlyFirst) return;
        streamed += d;
        const f = earlyFirstNode(streamed);
        if (f) { early = true; onEarlyFirst(f.node, f.sources); }
      },
      signal: ctx.signal,
    });
    try {
      const parsed = PlannerOutput.parse(parseJson(r.text));
      const { nodes, fixes } = normalizeNodes(parsed.nodes as any);
      fixes.forEach(f => ctx.log(`Structure fix: ${f}`, 'warn'));
      const tree = buildTree(nodes, { title: parsed.title, goalStatement: parsed.goalStatement, stage: 'draft', firstStepSources: (parsed.firstStepSources ?? []).filter(u => /^https?:\/\//.test(u)).slice(0, 4) });
      store.saveTree(slug, tree);
      ctx.log(`Draft tree: ${tree.nodes.length} nodes, ${tree.edges.length} prerequisite edges.`);
      ctx.emit({ t: 'progress', phase: 'planned', nodes: tree.nodes.length });
      return tree;
    } catch (e) {
      lastErr = (e as Error).message.slice(0, 500);
      ctx.log(`Planner output invalid (${lastErr}); ${attempt < 2 ? 'retrying' : 'giving up'}.`, 'warn');
    }
  }
  throw new Error(`Planner failed to produce a valid tree: ${lastErr}`);
}
