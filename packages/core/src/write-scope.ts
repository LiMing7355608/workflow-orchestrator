import type { NodeFacts } from './types.js';

type ScopedNode = Pick<NodeFacts, 'id' | 'type' | 'files'> & Partial<Pick<NodeFacts, 'action' | 'deliverables'>>;

// Return the longest *complete directory* before a wildcard. A partial segment
// such as "api-*" can match "api-v1", so it is never safe as a literal prefix.
function prefix(raw: string): string {
  const path = raw.trim().replace(/\\/g, '/').toLowerCase();
  if (!path || path.startsWith('/') || path.startsWith('!') || /[:\x00-\x1f~]/.test(path)) return '';
  const parts = path.split('/').filter(s => s && s !== '.');
  if (parts.some(s => s === '..' || /[. ]$/.test(s) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/.test(s))) return '';
  const glob = parts.findIndex(s => /[*?\[\]{}()!|]/.test(s));
  return (glob < 0 ? parts : parts.slice(0, glob)).join('/');
}

function scopes(node: ScopedNode): string[] {
  if (node.type === 'route' && node.action === 'merge') return [''];
  if (node.type !== 'implement') return [];
  return node.files?.length ? [...node.files, ...(node.deliverables ?? []).map(item => item.path)].map(prefix) : [''];
}

/** A normalized common prefix, or the empty string for a whole-repository reservation. */
function overlap(left: string[], right: string[]): string | undefined {
  for (const x of left) for (const y of right) {
    if (!x || !y) return '';
    if (x === y || y.startsWith(x + '/')) return x;
    if (x.startsWith(y + '/')) return y;
  }
  return undefined;
}

export function writeScopeConflict(left: ScopedNode, right: ScopedNode): boolean {
  return overlap(scopes(left), scopes(right)) !== undefined;
}

export type DispatchWait =
  | { id: string; reason: 'capacity' | 'boundary' }
  | { id: string; reason: 'write'; blocker: string; scope: string };

export interface DispatchPreview {
  limit: number;
  occupied: string[];
  eligible: string[];
  waiting: DispatchWait[];
}

/**
 * One admission rule for draft preview, live queue and actual dispatch.
 * Eligible means "would fit now", never evidence that an Agent has started.
 * Control steps can invalidate downstream results. Only implementation work
 * may refill a slot while other implementation workers are still active.
 */
export function planAdmission<T extends ScopedNode>(
  candidates: readonly T[], active: readonly ScopedNode[], concurrency: number,
): { picked: T[]; preview: DispatchPreview } {
  const limit = Number.isFinite(concurrency) ? Math.max(0, Math.floor(concurrency)) : 0;
  const occupied = new Map(active.map(node => [node.id, scopes(node)]));
  const controlActive = active.some(node => node.type !== 'implement');
  const picked: T[] = [];
  const waiting: DispatchWait[] = [];
  const seen = new Set(occupied.keys());
  const preview = { limit, occupied: [...occupied.keys()], eligible: [] as string[], waiting };
  for (const node of candidates) {
    const id = node.id;
    if (seen.has(id)) continue;
    seen.add(id);
    if (controlActive || (active.length && node.type !== 'implement')) {
      waiting.push({ id, reason: 'boundary' });
      continue;
    }
    const paths = scopes(node);
    let conflict: DispatchWait | undefined;
    for (const [blocker, held] of occupied) {
      const scope = overlap(paths, held);
      if (scope !== undefined) {
        conflict = { id, reason: 'write', blocker, scope };
        break;
      }
    }
    if (conflict) waiting.push(conflict);
    else if (occupied.size >= limit) waiting.push({ id, reason: 'capacity' });
    else {
      picked.push(node);
      preview.eligible.push(id);
      occupied.set(id, paths);
    }
  }
  return { picked, preview };
}

export function selectCompatibleBatch<T extends ScopedNode>(orderedCandidates: readonly T[], active: readonly T[], concurrency: number): T[] {
  return planAdmission(orderedCandidates, active, concurrency).picked;
}
