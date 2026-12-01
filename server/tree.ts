import { z } from 'zod';
import type { Tree, TreeNode } from './types.js';

export const PlannerNode = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().default(''),
  prerequisites: z.array(z.string()).default([]),
  estimatedMinutes: z.coerce.number().min(5).max(600).catch(45),
  difficulty: z.coerce.number().min(1).max(5).catch(2),
  keyConcepts: z.array(z.string()).default([]),
  isGoal: z.boolean().optional(),
  plannerNote: z.string().optional(),
  candidateSources: z.array(z.string()).catch([]).optional(),
});
export const PlannerOutput = z.object({
  title: z.string(),
  goalStatement: z.string().default(''),
  nodes: z.array(PlannerNode).min(2),
  firstStepSources: z.array(z.string()).catch([]).optional(),
});

const kebab = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'node';

/**
 * Make a tree structurally sound and report what was fixed:
 * unique kebab ids, known prerequisites only, acyclic, transitive reduction,
 * exactly one goal, every node reaches the goal.
 */
export function normalizeNodes(input: Omit<TreeNode, 'verification' | 'sources'>[] & Partial<TreeNode>[], prev?: Map<string, TreeNode>) {
  const fixes: string[] = [];
  const nodes: TreeNode[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    let id = kebab(raw.id);
    if (id !== raw.id) fixes.push(`Renamed id "${raw.id}" → "${id}"`);
    if (seen.has(id)) { fixes.push(`Dropped duplicate id "${id}"`); continue; }
    seen.add(id);
    const old = prev?.get(id);
    nodes.push({
      ...raw, id,
      prerequisites: (raw.prerequisites ?? []).map(kebab),
      keyConcepts: raw.keyConcepts?.length ? raw.keyConcepts : [raw.title],
      verification: (raw as TreeNode).verification ?? old?.verification ?? { status: 'pending', notes: [], round: 0 },
      sources: (raw as TreeNode).sources ?? old?.sources ?? [],
    } as TreeNode);
  }
  const byId = new Map(nodes.map(n => [n.id, n]));

  for (const n of nodes) {
    const unknown = n.prerequisites.filter(p => !byId.has(p) || p === n.id);
    if (unknown.length) fixes.push(`${n.id}: removed unknown prerequisite(s) ${unknown.join(', ')}`);
    n.prerequisites = [...new Set(n.prerequisites.filter(p => byId.has(p) && p !== n.id))];
  }

  // Break cycles (DFS, drop back edges).
  const state = new Map<string, number>();
  const visit = (id: string) => {
    state.set(id, 1);
    const n = byId.get(id)!;
    for (const p of [...n.prerequisites]) {
      if (state.get(p) === 1) { n.prerequisites = n.prerequisites.filter(x => x !== p); fixes.push(`Broke cycle: ${id} no longer requires ${p}`); }
      else if (!state.get(p)) visit(p);
    }
    state.set(id, 2);
  };
  nodes.forEach(n => { if (!state.get(n.id)) visit(n.id); });

  // Transitive reduction: drop prerequisite p if reachable through another prerequisite.
  const ancestors = (id: string, memo = new Map<string, Set<string>>()): Set<string> => {
    if (memo.has(id)) return memo.get(id)!;
    const s = new Set<string>();
    for (const p of byId.get(id)!.prerequisites) { s.add(p); ancestors(p, memo).forEach(a => s.add(a)); }
    memo.set(id, s); return s;
  };
  const memo = new Map<string, Set<string>>();
  for (const n of nodes) {
    const redundant = n.prerequisites.filter(p => n.prerequisites.some(q => q !== p && ancestors(q, memo).has(p)));
    if (redundant.length) {
      n.prerequisites = n.prerequisites.filter(p => !redundant.includes(p));
      fixes.push(`${n.id}: removed indirect prerequisite(s) ${redundant.join(', ')}`);
    }
  }

  // Exactly one goal.
  const dependents = (id: string) => nodes.filter(n => n.prerequisites.includes(id));
  let goals = nodes.filter(n => n.isGoal);
  if (goals.length !== 1) {
    const sinks = nodes.filter(n => dependents(n.id).length === 0);
    const pick = (goals.length ? goals : sinks).sort((a, b) => ancestors(b.id, memo).size - ancestors(a.id, memo).size)[0];
    nodes.forEach(n => (n.isGoal = n === pick));
    fixes.push(`Set goal node to "${pick.id}"`);
    goals = [pick];
  }
  const goal = goals[0];

  // Every other sink must feed the goal.
  const goalAnc = ancestors(goal.id, new Map());
  for (const n of nodes) {
    if (n === goal || goalAnc.has(n.id)) continue;
    if (dependents(n.id).length === 0) {
      goal.prerequisites.push(n.id);
      fixes.push(`Connected "${n.id}" to the goal (it led nowhere)`);
    }
  }
  return { nodes, fixes };
}

export function buildTree(nodes: TreeNode[], base: Pick<Tree, 'title' | 'goalStatement' | 'stage'> & Partial<Tree>): Tree {
  return {
    ...base,
    nodes: topoSort(nodes),
    edges: nodes.flatMap(n => n.prerequisites.map(p => ({ from: p, to: n.id }))),
  } as Tree;
}

export function topoSort(nodes: TreeNode[]): TreeNode[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const out: TreeNode[] = []; const done = new Set<string>();
  const visit = (n: TreeNode) => {
    if (done.has(n.id)) return; done.add(n.id);
    n.prerequisites.forEach(p => byId.has(p) && visit(byId.get(p)!));
    out.push(n);
  };
  nodes.forEach(visit);
  return out;
}
