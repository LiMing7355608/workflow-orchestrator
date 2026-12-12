import { createContext, useContext, useEffect, useState, type FocusEvent, type ReactNode, type RefObject, type WheelEvent } from 'react';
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

// Match IDs, not row numbers: each Agent sees only a subsequence of the DAG.
export function locateTask(root: HTMLElement, id: string, source?: HTMLElement) {
  for (const row of root.querySelectorAll<HTMLElement>('[data-flow-row]')) {
    if (row.dataset.flowRow !== id) continue;
    const list = row.closest<HTMLElement>(viewports);
    if (!list || list === source || list.scrollHeight <= list.clientHeight) continue;
    const rect = row.getBoundingClientRect();
    const shift = rect.top - list.getBoundingClientRect().top - (list.clientHeight - rect.height) / 2;
    if (Math.abs(shift) > 1) list.scrollTo({
      top: list.scrollTop + shift,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }
}

function useTracking(root: RefObject<HTMLDivElement>, tasks: MonitorTask[]) {
  const [following, setFollowing] = useState(true);
  const [filter, setFilter] = useState('all');
  const current = latestRunningIndex(tasks);
  const target = tasks[current];
  const currentId = target ? 'task:' + target.id : undefined;
  useEffect(() => {
    if (following && root.current && currentId) locateTask(root.current, currentId);
  }, [root, currentId, current, target?.agentId, following, filter]);

  function pause() {
    if (!following || !root.current) return;
    for (const list of root.current.querySelectorAll<HTMLElement>(viewports)) {
      if (list.scrollHeight > list.clientHeight) list.scrollTo({ top: list.scrollTop, behavior: 'instant' });
    }
    setFollowing(false);
  }
  function selectFilter(value: string) {
    setFilter(value);
    if (value === 'all' || value === 'running') setFollowing(true);
    else pause();
    const chain = root.current?.querySelector<HTMLElement>('[data-task-chain]');
    if (chain) chain.scrollTop = 0;
  }
  const handlers = {
    onWheel: (event: WheelEvent) => { if (event.deltaY) pause(); },
    onTouchStart: pause,
    onPointerDown: pause,
    onKeyDown: pause,
    onFocusCapture(event: FocusEvent<HTMLDivElement>) {
      pause();
      const id = event.target.closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow;
      if (id && root.current) locateTask(root.current, id, event.currentTarget);
    },
  };
  return { currentId, following, filter, selectFilter, toggle: () => following ? pause() : setFollowing(true), handlers };
}

const Chain = createContext<ReturnType<typeof useTracking> | null>(null);
export function TaskChainSync({ root, tasks, children }: {
  root: RefObject<HTMLDivElement>; tasks: MonitorTask[]; children: ReactNode;
}) {
  const value = useTracking(root, tasks);
  return <Chain.Provider value={value}>{children}</Chain.Provider>;
}

export const useTaskChain = () => useContext(Chain);
