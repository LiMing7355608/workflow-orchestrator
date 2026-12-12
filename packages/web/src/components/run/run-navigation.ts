export type RunView = 'graph' | 'plan' | 'board' | 'events' | 'monitor';
export const runViews: RunView[] = ['plan', 'graph', 'board', 'monitor', 'events'];

export function availableViews(planning: boolean, draft: boolean) {
  return runViews.filter(view => !planning || view === 'events' || view === 'monitor' || draft && view === 'plan');
}

// Moving focus never mounts an expensive canvas. Enter/Space use the button's native click.
export function nextView(allowed: RunView[], current: RunView, key: string): RunView | undefined {
  const index = allowed.indexOf(current);
  if (index === -1) return;
  if (key === 'Home') return allowed[0];
  if (key === 'End') return allowed[allowed.length - 1];
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
  return allowed[(index + (key === 'ArrowLeft' ? -1 : 1) + allowed.length) % allowed.length];
}
