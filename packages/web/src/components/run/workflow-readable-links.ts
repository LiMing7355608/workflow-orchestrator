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

/** Choose the nearest clear corridor among the actual intervening rectangles.
 * Using row equality here would make a one-pixel drag split a rank and reroute
 * otherwise unrelated edges. Only cards between the *ports* can be obstacles. */
export function localChannels(edges: readonly Link[], pos: ReadonlyMap<string, Point>, width: number, height: number, expanded: string | null, expandedHeight: number, reference: ReadonlyMap<string, Point> = pos) {
  const cards = [...pos].map(([id,p]) => ({id, left:p.x, right:p.x + width, top:p.y,
    bottom:p.y + (id === expanded ? expandedHeight : height)}));
  const rects = new Map(cards.map(card => [card.id, card]));
  const byTop = cards.sort((a,b) => a.top - b.top || a.left - b.left);
  function firstTopAtLeast(y: number) {
    let lo = 0, hi = byTop.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (byTop[mid]!.top < y) lo = mid+1; else hi = mid; }
    return lo;
  }
  const result = new Map<string,{x:number;top:number;bottom:number}>();
  for (const edge of edges) {
    const a = rects.get(edge.source), b = rects.get(edge.target);
    if (!a || !b) continue;
    const sy = a.bottom + 3, ty = b.top - 3; // 6px centred handles
    const reverse = sy >= ty;
    let top = Infinity, bottom = -Infinity;
    const obstacles: typeof cards = [];
    // In an ordinary adjacent rank these bounds enclose zero rows.
    const start = firstTopAtLeast(reverse ? ty - Math.max(expandedHeight, height) : sy + 2);
    for (let i=start; i<byTop.length; i++) {
      const c=byTop[i]!;
      if (c.top >= (reverse ? sy : ty - 2)) break;
      if (reverse) { if (c.bottom >= ty) obstacles.push(c); }
      else if (c.id !== a.id && c.id !== b.id && Math.min(c.bottom,ty) - c.top > 12) {
        obstacles.push(c); top = Math.min(top,c.top); bottom = Math.max(bottom,c.bottom);
      }
    }
    if (!obstacles.length) continue;
    const desired = (a.left + b.left + width) / 2;
    obstacles.sort((l,r) => l.left-r.left);
    // Pick the side of an obstacle against the stable topology, not the mouse.
    // Project the live midpoint into that corridor so both ends still track
    // continuously. Equal-cost corridors have a deterministic left-hand tie.
    const ar=reference.get(edge.source), br=reference.get(edge.target);
    const anchor=ar && br ? (ar.x + br.x + width)/2 : desired;
    let score=Infinity, x=desired, right=obstacles[0]!.right;
    function consider(lo:number,hi:number) {
      const distance=Math.abs(Math.max(lo,Math.min(anchor,hi))-anchor);
      if(distance < score) { score=distance; x=Math.max(lo,Math.min(desired,hi)); }
    }
    consider(-Infinity,obstacles[0]!.left-20);
    for (let i=1;i<obstacles.length;i++) {
      const c=obstacles[i]!, gap=c.left-right;
      if (gap >= 32) {
        const pad=Math.min(20,gap/2);
        consider(right+pad,c.left-pad);
      }
      right=Math.max(right,c.right);
    }
    consider(right+20,Infinity);
    result.set(edge.id, {x, top:reverse ? sy : Math.max(sy+1, top-2),
      bottom:reverse ? ty : Math.min(ty-1, bottom+2)});
  }
  return result;
}
