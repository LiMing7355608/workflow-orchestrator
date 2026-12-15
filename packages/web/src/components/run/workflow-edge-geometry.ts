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

/** Both the card layout and the renderer use this gutter. An expanded
 * source is taller than its siblings; averaging each pair of handle Ys
 * separately would leave some stems hanging above the shared crossbar. */
export const rankGap = 48;
export function railY(targetY: number) {
  return targetY - (rankGap / 2 - 3); // the 6px upper handle faces outwards
}

/** A crossover may interrupt another line, but never erase a sibling at
 * a shared port. Keep both shoulders, including bypass turns, ink-only. */
export function crossingWindow(sourceY: number, targetY: number, lane?: {top:number;bottom:number}) {
  const inset = Math.min(15, (targetY - sourceY) / 3);
  const top = lane ? Math.max(sourceY + inset, lane.top + 9) : sourceY + inset;
  const bottom = lane ? Math.min(targetY - inset, lane.bottom - 9) : targetY - inset;
  return top < bottom ? { top, bottom } : undefined;
}

export type SharedRail = { from: boolean; to: boolean; span?: [number, number] };
type RailEdge = { id: string; source: string; target: string; state: string };
type PositionXY = { x: number; y: number };

/** Bundle only a complete bipartite fan between adjacent ranks. Never invent
 * A→Y because A→X and B→X/Y exist. Distinct inks keep exact curves.
 * Positions are top-lefts of equal-width cards. Span offsets are relative to
 * a real handle, so the renderer never needs to guess its absolute position.
 */
export function sharedDependencyRails(edges: readonly RailEdge[], positions: ReadonlyMap<string, PositionXY>, structural = false) {
  const rails = new Map<string, SharedRail>();
  const ranks = [...new Set([...positions.values()].map(p => p.y))].sort((a,b) => a-b);
  const rankIndex = new Map(ranks.map((y,i) => [y,i]));
  const outgoingCount = new Map<string, number>();
  const incoming = new Map<string, RailEdge[]>();
  for (const edge of edges) {
    outgoingCount.set(edge.source, (outgoingCount.get(edge.source) ?? 0) + 1);
    const row = incoming.get(edge.target);
    if (row) row.push(edge); else incoming.set(edge.target,[edge]);
  }
  const groups = new Map<string, RailEdge[][]>();
  for (const [target, row] of incoming) {
    const first = row[0]!, dst = positions.get(target), src = positions.get(first.source);
    if (!dst || !src || new Set(row.map(e=>e.source)).size !== row.length) continue;
    if ((rankIndex.get(src.y) ?? -2) + 1 !== rankIndex.get(dst.y)) continue;
    // Structure view paints all non-running branches uniformly. In particular,
    // a stopped/failed fork must not fall back to overlaid individual curves.
    if (first.state === 'running' || (!structural && first.state !== 'passed' && first.state !== 'pending')) continue;
    // In the structure view the *ink* is shared, not the node states.
    // Preserve each edge's real status and never absorb a running stroke.
    if (!row.every(e => (structural ? e.state !== 'running' : e.state === first.state) &&
      positions.get(e.source)?.y === src.y)) continue;
    const key = JSON.stringify([dst.y, structural ? null : first.state, row.map(e=>e.source).sort()]);
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key,[row]);
  }
  // Two unrelated overlapping rails would imply a false junction. Choose the
  // left-most eligible rail deterministically; retain individual routes elsewhere.
  const occupied = new Map<number, Array<[number,number]>>();
  const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const candidates = [...groups.values()].filter(group => {
    // An isolated fork or join is also a complete fan. Never bundle a partial
    // diamond (an outside branch would appear to join the common rail).
    const sources = group[0]!;
    if (sources.length > 1 && group.length > 1) return true;
    return (sources.length > 1 || group.length > 1) &&
      sources.every(edge => outgoingCount.get(edge.source) === group.length);
  }).map(group=>{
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


/** A fixed-radius double bend overshoots when a handle and bypass lane
 * coincide within a pixel. Clamp both corners together, omit empty bends,
 * and leave a straight stem before the arrow. */
function elbow(from: number, to: number, y: number, clearance: number): string {
  const dx = to - from;
  if (dx === 0) return '';
  const r = Math.min(9, Math.abs(dx) / 2, Math.max(0, clearance));
  const offset = Math.sign(dx) * r;
  const start = from + offset, end = to - offset;
  return ' V' + (y-r) + ' Q' + from + ',' + y + ' ' + start + ',' + y
    + (Math.abs(dx) > 2*r ? ' H' + end : '')
    + ' Q' + to + ',' + y + ' ' + to + ',' + (y+r);
}

/** A selected single edge can share its source with a bypass. Leave the
 * port vertically, then turn in the gap just above the destination rank. */
export function focusedDependencyPath(x:number,y:number,tx:number,ty:number) {
  const gap=ty-y;
  if (gap <= 0) return undefined;
  const half = Math.min(24, gap/2);
  return 'M' + x + ',' + y + elbow(x,tx,ty-half,half/2) + ' V' + ty;
}

export function bypassDependencyPath(
  x: number, y: number, tx: number, ty: number, lane: {x:number;top:number;bottom:number},
) {
  const half = (lane.bottom-lane.top)/2;
  return 'M' + x + ',' + y
    + elbow(x, lane.x, lane.top, Math.min(half, lane.top-y-3))
    + elbow(lane.x, tx, lane.bottom, Math.min(half, ty-lane.bottom-6))
    + ' V' + ty;
}

/** One selected node can have two independent fans: direct predecessors,
 * then direct successors. Only adjacent, non-bypass links sharing that
 * endpoint belong to a bus. Background edges retain their separate paths. */
export function focusedRails(
  edges: readonly {id:string;source:string;target:string;detour?:unknown}[],
  focus: string, positions: ReadonlyMap<string, PositionXY>,
) {
  const direct = edges.filter(e => !e.detour && (e.source === focus || e.target === focus));
  return sharedDependencyRails(direct.map(e => ({...e, state:'pending'})), positions);
}
