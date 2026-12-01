// Browser-safe: imported by both server and client.
import type { NodeState, Progress, Tree } from './types';

export function computeStates(tree: Tree, progress: Progress): Record<string, NodeState> {
  const out: Record<string, NodeState> = {};
  for (const n of tree.nodes) {
    const p = progress.nodes[n.id];
    if (p?.state === 'mastered') out[n.id] = 'mastered';
    else if (n.prerequisites.every(id => progress.nodes[id]?.state === 'mastered'))
      out[n.id] = p?.state === 'in-progress' ? 'in-progress' : 'available';
    else out[n.id] = p?.state === 'in-progress' ? 'in-progress' : 'locked'; // started early via "open anyway"
  }
  return out;
}

/** "You are here": most recently started unfinished node, else the first available one. */
export function currentNode(tree: Tree, progress: Progress, states = computeStates(tree, progress)): string | null {
  const started = tree.nodes.filter(n => states[n.id] === 'in-progress')
    .sort((a, b) => (progress.nodes[b.id]?.startedAt ?? '').localeCompare(progress.nodes[a.id]?.startedAt ?? ''));
  if (started[0]) return started[0].id;
  return tree.nodes.find(n => states[n.id] === 'available')?.id ?? null;
}
