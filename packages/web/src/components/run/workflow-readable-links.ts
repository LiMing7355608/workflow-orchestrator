type Link = { id: string; source: string; target: string };
type Point = { x: number; y: number };

/** Presentation only. An edge can be folded only after proving reachability
 * through another immediate successor. Unknown/cyclic and duplicate relations
 * are retained; reaching the work budget conservatively retains more lines. */
export function shortcutIds(nodes: readonly string[], edges: readonly Link[]) {
  const result = new Set<string>();
  const out = new Map(nodes.map(id => [id, [] as Link[]]));
  const indegree = new Map(nodes.map(id => [id, 0]));
  for (const edge of edges) {
    if (!out.has(edge.source) || !out.has(edge.target)) return result;
    out.get(edge.source)!.push(edge);
    indegree.set(edge.target, indegree.get(edge.target)! + 1);
  }
  const order = nodes.filter(id => !indegree.get(id));
  for (let i = 0; i < order.length; i++) {
    for (const e of out.get(order[i]!)!) {
      indegree.set(e.target, indegree.get(e.target)! - 1);
      if (!indegree.get(e.target)) order.push(e.target);
    }
  }
  if (order.length !== nodes.length) return result;
  const rank = new Map(order.map((id,i) => [id,i]));
  let budget = 500000;
  for (const links of out.values()) {
    if (links.length < 2) continue;
    const sorted = [...links].sort((a,b) => rank.get(a.target)! - rank.get(b.target)!);
    const seen = new Set<string>();
    let previous: string | undefined;
    for (let i=0; i<sorted.length; i++) {
      const e = sorted[i]!;
      if (e.target === previous) continue;
      previous = e.target;
      if (seen.has(e.target)) { result.add(e.id); continue; }
      if (i === sorted.length-1) break;
      const stack = [e.target];
      while (stack.length) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        for (const n of out.get(id)!) {
          if (--budget < 0) return result;
          if (rank.get(n.target)! <= rank.get(sorted[sorted.length-1]!.target)!) stack.push(n.target);
        }
      }
    }
  }
  return result;
}

/** For a rank-skipping edge, seek the closest free channel across the
 * intervening cards only, never the bounding box of the entire graph. */
export function localChannels(edges: readonly Link[], pos: ReadonlyMap<string, Point>, width: number, height: number, expanded: string | null, expandedHeight: number) {
  const rows = new Map<number, Array<{id:string;x:number}>>();
  for (const [id,p] of pos) {
    const row = rows.get(p.y) ?? [];
    row.push({id,x:p.x}); rows.set(p.y,row);
  }
  const ys = [...rows.keys()].sort((a,b)=>a-b);
  const index = new Map(ys.map((y,i)=>[y,i]));
  const result = new Map<string,{ x:number; top:number; bottom:number }>();
  for (const e of edges) {
    const a = pos.get(e.source), b = pos.get(e.target);
    if (!a || !b) continue;
    const i = index.get(a.y)!, j = index.get(b.y)!;
    if (j <= i+1) continue;
    const ax = a.x + width/2, bx = b.x + width/2, desired = (ax+bx)/2;
    // The standard 36px column gutter fits one route, but not two 20px
    // exclusion zones. Reserve a centred lane there before going outside.
    // Merge all intervening rows: an expanded sibling can still block it.
    const spans = ys.slice(i+1,j).flatMap(y => rows.get(y)!.map(p => p.x)).sort((a,b) => a-b);
    let x = spans[0]! - 20;
    let right = spans[0]! + width;
    function consider(candidate: number) {
      if (Math.abs(candidate - desired) <= Math.abs(x - desired)) x = candidate;
    }
    consider(Math.min(desired, x));
    for (const left of spans.slice(1)) {
      const gap = left - right;
      if (gap >= 32) {
        const margin = Math.min(20, gap / 2);
        consider(Math.max(right + margin, Math.min(desired, left - margin)));
      }
      right = Math.max(right, left + width);
    }
    consider(Math.max(desired, right + 20));
    const top = a.y + (rows.get(a.y)!.some(n=>n.id===expanded) ? expandedHeight : height) + 17;
    result.set(e.id,{x,top,bottom:b.y-17});
  }
  return result;
}
