import { useSyncExternalStore } from 'react';

/** One presentation clock for visible time labels, not a data poller.
 * Subscribers can update their text without rerendering the task topology. */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
function tick() {
  now = Date.now();
  for (const notify of listeners) notify();
}
function updateVisibility() {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
  if (document.hidden || !listeners.size) return;
  tick();
  timer = setInterval(tick, 1_000);
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', updateVisibility);
    updateVisibility();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      document.removeEventListener('visibilitychange', updateVisibility);
    }
  };
}
const readClock = () => now;
const noSubscription = () => () => {};

export function useMonitorClock(running: boolean) {
  return useSyncExternalStore(running ? subscribe : noSubscription, readClock, readClock);
}
