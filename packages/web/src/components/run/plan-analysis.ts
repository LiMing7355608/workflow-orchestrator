/** Structural levels, not a live schedule. Unresolved dependencies must never be shown as parallel. */
export function analyzePlan<T extends { id: string; dependsOn: string[] }>(tasks: T[]) {
  const known = new Set(tasks.map(t => t.id));
  const reached = new Set<string>();
  const layers: T[][] = [];
  let remaining = [...tasks];
  if (known.size === tasks.length) {
    while (remaining.length) {
      const ready = remaining.filter(t => t.dependsOn.every(id => reached.has(id)));
      if (!ready.length) break;
      layers.push(ready);
      for (const t of ready) reached.add(t.id);
      remaining = remaining.filter(t => !reached.has(t.id));
    }
  }
  return { layers, unresolved: remaining,
    missing: [...new Set(remaining.flatMap(t => t.dependsOn.filter(id => !known.has(id))))],
    parallelLayers: layers.filter(layer => layer.length > 1).length };
}
