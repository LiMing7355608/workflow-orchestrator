import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, type WheelEvent } from 'react';
import type { MonitorTask } from './monitor-data';

// Newest start wins. Simultaneous branches retain DAG order, independent of polling order.
export function latestRunningIndex(tasks: MonitorTask[]) {
  let index = -1;
  let latest = -Infinity;
  tasks.forEach((task, i) => {
    if (task.state !== 'running') return;
    const time = Date.parse(task.node?.startedAt ?? '');
    const started = Number.isFinite(time) ? time : -Infinity;
    if (index < 0 || started > latest) {
      index = i;
      latest = started;
    }
  });
  return index;
}

const viewports = '[data-agent-chain], [data-task-chain]';
const usePositionEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Match IDs, not row numbers: each Agent sees only a subsequence of the DAG.
export function locateTask(root: HTMLElement, id: string, source?: HTMLElement, immediate = false) {
  // Read both columns before moving either. A visible row needs no recentering.
  const moves: Array<{ list: HTMLElement; top: number; far: boolean }> = [];
  function queue(list: HTMLElement | null, position: number, height: number) {
    if (!list || list === source || !list.clientHeight || list.scrollHeight <= list.clientHeight) return 0;
    const offset = position - list.getBoundingClientRect().top - list.clientTop;
    if (offset >= -1 && offset + height <= list.clientHeight + 1) return 0;
    const shift = height > list.clientHeight ? offset : offset - (list.clientHeight - height) / 2;
    const top = Math.max(0, Math.min(list.scrollTop + shift, list.scrollHeight - list.clientHeight));
    const delta = top - list.scrollTop;
    if (Math.abs(delta) <= 1) return 0;
    moves.push({ list, top, far: Math.abs(shift) > list.clientHeight });
    return delta;
  }
  for (const row of root.querySelectorAll<HTMLElement>('[data-flow-row]')) {
    if (row.dataset.flowRow !== id) continue;
    const list = row.closest<HTMLElement>(viewports);
    const fleet = row.closest<HTMLElement>('[data-agent-fleet]');
    if (row.closest('.monitor-agent-disclosure:not([open])')) {
      // The follow mode may reveal a collapsed card, never reopen it.
      const summary = row.closest('details')?.querySelector('summary')?.getBoundingClientRect();
      if (summary && list !== source) queue(fleet, summary.top, summary.height);
      continue;
    }
    const rect = row.getBoundingClientRect();
    const delta = queue(list, rect.top, rect.height);
    if (fleet && list !== source) queue(fleet, rect.top - delta, rect.height);
  }
  if (!moves.length) return [];
  const instant = immediate || document.hidden || moves.some(move => move.far) || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  for (const { list, top } of moves) list.scrollTo({ top, behavior: instant ? 'instant' : 'smooth' });
  return instant ? [] : moves.map(move => move.list);
}

function useTracking(root: RefObject<HTMLDivElement>, tasks: MonitorTask[]) {
  const [following, setFollowing] = useState(true);
  const [filter, setFilter] = useState('all');
  const current = latestRunningIndex(tasks);
  const target = tasks[current];
  const currentId = target ? 'task:' + target.id : undefined;
  const previous = useRef<string>();
  const moving = useRef<HTMLElement[]>([]);
  function stopMotion() {
    for (const list of moving.current) list.scrollTo({ top: list.scrollTop, behavior: 'instant' });
    moving.current = [];
  }
  usePositionEffect(() => {
    if (!following || !currentId) { previous.current = undefined; return; }
    let disposed = false;
    let resize: ResizeObserver | undefined;
    const position = () => {
      if (disposed || !root.current) return;
      const container = root.current;
      moving.current = locateTask(container, currentId, undefined, !previous.current);
      previous.current = currentId;
      // Observe the actual scrolling boxes, not just the outer window. An
      // occluded Electron window may withhold animation frames indefinitely.
      const heights = new Map<Element,number>();
      resize = new ResizeObserver(entries => {
        if (disposed) return;
        let changed = false;
        for (const { target } of entries) {
          if (heights.get(target) !== target.clientHeight) changed = true;
          heights.set(target, target.clientHeight);
        }
        if (changed) locateTask(container, currentId, undefined, true);
      });
      for (const row of container.querySelectorAll('[data-flow-row][aria-current=step]')) {
        const list = row.closest(viewports);
        if (list) { heights.set(list,list.clientHeight); resize.observe(list); }
        const fleet = row.closest<HTMLElement>('[data-agent-fleet]');
        if (fleet && !heights.has(fleet)) { heights.set(fleet, fleet.clientHeight); resize.observe(fleet); }
      }
    };
    // On initial mount the parent's host ref attaches after child layout effects.
    if (root.current) position(); else queueMicrotask(position);
    return () => { disposed = true; resize?.disconnect(); stopMotion(); };
  }, [root, currentId, target?.agentId, following, filter]);

  function pause() {
    if (!following || !root.current) return;
    stopMotion();
    setFollowing(false);
  }
  function selectFilter(value: string) {
    setFilter(value);
    if (value !== 'all' && value !== 'running') pause();
    const chain = root.current?.querySelector<HTMLElement>('[data-task-chain]');
    if (chain) chain.scrollTop = 0;
  }
  const handlers = {
    onWheel: (event: WheelEvent) => {
      if (event.deltaY && !event.ctrlKey && event.currentTarget.scrollHeight > event.currentTarget.clientHeight) pause();
    },
    onTouchStart: pause,
    onPointerDown: pause,
    onKeyDown: (event: KeyboardEvent) => {
      if (['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key)) pause();
    },
    onFocusCapture(event: FocusEvent<HTMLDivElement>) {
      pause();
      const id = event.target.closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow;
      if (id && root.current && event.target.matches(':focus-visible')) locateTask(root.current, id, event.currentTarget);
    },
  };
  const fleetHandlers = {
    onWheel: handlers.onWheel, onTouchStart: handlers.onTouchStart,
    onPointerDown: handlers.onPointerDown, onKeyDown: handlers.onKeyDown,
  };
  return { currentId, following, filter, selectFilter, toggle: () => following ? pause() : setFollowing(true), handlers, fleetHandlers };
}

const Chain = createContext<ReturnType<typeof useTracking> | null>(null);
export function TaskChainSync({ root, tasks, children }: {
  root: RefObject<HTMLDivElement>; tasks: MonitorTask[]; children: ReactNode;
}) {
  const value = useTracking(root, tasks);
  return <Chain.Provider value={value}>{children}</Chain.Provider>;
}

export const useTaskChain = () => useContext(Chain);
