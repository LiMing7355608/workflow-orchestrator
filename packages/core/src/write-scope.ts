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

export function writeScopeConflict(left: ScopedNode, right: ScopedNode): boolean {
  const a = scopes(left), b = scopes(right);
  return a.some(x => b.some(y => !x || !y || x === y || x.startsWith(y + '/') || y.startsWith(x + '/')));
}

// Call with the complete ordered ready set (not a pre-truncated batch).
// A blocked candidate does not consume a slot; candidates retain plan order.
export function selectCompatibleBatch<T extends ScopedNode>(orderedCandidates: readonly T[], active: readonly T[], concurrency: number): T[] {
  const occupied = new Map(active.map(n => [n.id, n]));
  const picked: T[] = [];
  const capacity = Number.isFinite(concurrency) ? Math.max(0, Math.floor(concurrency)) : 0;
  for (const node of orderedCandidates) {
    if (occupied.size >= capacity) break;
    if (occupied.has(node.id) || [...occupied.values()].some(other => writeScopeConflict(node, other))) continue;
    picked.push(node);
    occupied.set(node.id, node);
  }
  return picked;
}
