// Only the narrow selection marker travels. Never animate or remount the page/graph.
export function moveNavigationMarker(
  previous: HTMLElement | null,
  next: HTMLElement | null,
  reducedMotion: boolean,
): Animation | undefined {
  if (!previous || !next || previous === next || reducedMotion || typeof next.animate !== 'function') return;
  const from = previous.getBoundingClientRect();
  const to = next.getBoundingClientRect();
  if (!from.width || !to.width) return;
  const x = from.left - to.left;
  const y = from.top - to.top;
  if (Math.abs(x) + Math.abs(y) < 1) return;
  return next.animate(
    [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }],
    { duration: 190, easing: 'cubic-bezier(.22, .74, .24, 1)' },
  );
}
