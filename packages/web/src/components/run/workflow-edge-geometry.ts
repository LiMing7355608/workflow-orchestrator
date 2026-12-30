/** The dependency canvas always leaves a lower port and enters an upper port.
 * Geometry depends only on current ports/clearance, never focus, status or drag
 * history. A collinear cubic is intentionally straight (not a gratuitous wave). */
export const rankGap = 48;
export interface CurveLane { x: number; top: number; bottom: number }
const segment = (x: number, y: number, tx: number, ty: number) => {
  const tangent = (ty - y) / 2;
  return ` C ${x} ${y + tangent}, ${tx} ${ty - tangent}, ${tx} ${ty}`;
};

export function dependencyCurve(x: number, y: number, tx: number, ty: number, lane?: CurveLane, nodeWidth = 266) {
  const start = `M ${x} ${y}`;
  if (ty <= y) {
    // The lower and upper ports now face away from each other. Turn outside
    // the two cards instead of doubling back through them.
    const side = lane?.x ?? Math.max(x, tx) + nodeWidth / 2 + 20;
    const lift = Math.max(18, Math.min(64, Math.abs(x - side) / 2));
    const drop = Math.max(18, Math.min(64, Math.abs(tx - side) / 2));
    return start + ` C ${x} ${y + lift}, ${side} ${y + lift}, ${side} ${y}`
      + segment(side, y, side, ty)
      + ` C ${side} ${ty - drop}, ${tx} ${ty - drop}, ${tx} ${ty}`;
  }
  if (!lane || (lane.x === x && lane.x === tx)) return start + segment(x, y, tx, ty);
  const entry = Math.max(y, Math.min(ty, lane.top));
  const exit = Math.max(entry, Math.min(ty, lane.bottom));
  if (entry <= y || exit >= ty) return start + segment(x, y, tx, ty);
  // A rank-skipping edge enters its free corridor before the first intervening
  // card, then leaves it after the last. Every join has the same vertical tangent.
  return start + segment(x, y, lane.x, entry)
    + (exit > entry ? segment(lane.x, entry, lane.x, exit) : '')
    + segment(lane.x, exit, tx, ty);
}

/** Keep a small gap in the under-stroke only where independent links cross;
 * a shared port must not appear disconnected. */
export function crossingWindow(sourceY: number, targetY: number, lane?: {top:number;bottom:number}) {
  const inset = Math.min(15, (targetY - sourceY) / 3);
  const top = lane ? Math.max(sourceY + inset, lane.top + 9) : sourceY + inset;
  const bottom = lane ? Math.min(targetY - inset, lane.bottom - 9) : targetY - inset;
  return top < bottom ? { top, bottom } : undefined;
}
