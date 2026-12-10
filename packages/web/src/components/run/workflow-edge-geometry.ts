/**
 * Normal DAG links leave the lower port vertically and enter the upper port
 * vertically. Keeping both controls between the ranks prevents overshoot in
 * narrow gaps; reversed/sideways links retain React Flow's routed fallback.
 */
export function forwardDependencyCurve(
  x0: number, y0: number, x1: number, y1: number,
  sourceSide: string, targetSide: string,
): string | undefined {
  const gap = y1 - y0;
  if (sourceSide !== 'bottom' || targetSide !== 'top' || gap <= 0) return undefined;
  const tangent = Math.min(gap / 2, 22 + Math.abs(x1 - x0) * 0.22);
  return `M ${x0} ${y0} C ${x0} ${y0 + tangent}, ${x1} ${y1 - tangent}, ${x1} ${y1}`;
}

export type SharedRail = { from: boolean; to: boolean; span?: [number, number] };
type RailEdge = { id: string; source: string; target: string; state: string };
type PositionXY = { x: number; y: number };

/** Bundle only a complete bipartite fan between adjacent ranks. Never invent
 * A→Y because A→X and B→X/Y exist. Temporal/mixed states keep exact curves.
 * Positions are top-lefts of equal-width cards. Span offsets are relative to
 * a real handle, so the renderer never needs to guess its absolute position.
 */
export function sharedDependencyRails(edges: readonly RailEdge[], positions: ReadonlyMap<string, PositionXY>) {
  const rails = new Map<string, SharedRail>();
  const ranks = [...new Set([...positions.values()].map(p => p.y))].sort((a,b) => a-b);
  const rankIndex = new Map(ranks.map((y,i) => [y,i]));
  const incoming = new Map<string, RailEdge[]>();
  for (const edge of edges) {
    const row = incoming.get(edge.target);
    if (row) row.push(edge); else incoming.set(edge.target,[edge]);
  }
  const groups = new Map<string, RailEdge[][]>();
  for (const [target, row] of incoming) {
    const first = row[0]!, dst = positions.get(target), src = positions.get(first.source);
    if (!dst || !src || row.length < 2 || new Set(row.map(e=>e.source)).size !== row.length) continue;
    if ((rankIndex.get(src.y) ?? -2) + 1 !== rankIndex.get(dst.y)) continue;
    if (first.state !== 'passed' && first.state !== 'pending') continue;
    if (!row.every(e => e.state === first.state && positions.get(e.source)?.y === src.y)) continue;
    const key = JSON.stringify([dst.y, first.state, row.map(e=>e.source).sort()]);
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key,[row]);
  }
  // Two unrelated overlapping rails would imply a false junction. Choose the
  // left-most eligible rail deterministically; retain individual routes elsewhere.
  const occupied = new Map<number, Array<[number,number]>>();
  const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const candidates = [...groups.values()].filter(group=>group.length > 1).map(group=>{
    const links = group.flat().sort((a,b)=>compareId(a.source,b.source) || compareId(a.target,b.target));
    const xs = links.flatMap(e=>[positions.get(e.source)!.x,positions.get(e.target)!.x]);
    return {links, left: Math.min(...xs), right: Math.max(...xs), y: positions.get(links[0]!.target)!.y};
  }).sort((a,b)=>a.y-b.y || a.left-b.left || a.right-b.right || compareId(a.links[0]!.id,b.links[0]!.id));
  for (const {links, left, right, y} of candidates) {
    const used = occupied.get(y) ?? [];
    if (used.some(([l,r])=>left <= r && right >= l)) continue;
    used.push([left,right]); occupied.set(y,used);
    const sources = new Set<string>(), targets = new Set<string>();
    links.forEach((e,i) => {
      const x = positions.get(e.source)!.x;
      rails.set(e.id,{from:!sources.has(e.source),to:!targets.has(e.target),...(i===0 ? {span:[left-x,right-x] as [number,number]} : {})});
      sources.add(e.source); targets.add(e.target);
    });
  }
  return rails;
}
