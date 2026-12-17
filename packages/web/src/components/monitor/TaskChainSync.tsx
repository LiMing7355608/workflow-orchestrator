import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, type WheelEvent } from 'react';
import { callState, memberKey, type MonitorAgent, type MonitorTask } from './monitor-data';
import type { AgentInterval } from '../../types/operations';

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

// Wide layouts have a dedicated monitor scroller; compact layouts let the
// document scroll. Reveal the projected card once, never on every SSE tick.
function revealMonitor(root: HTMLElement, cardTop: number, rowBottom: number, behavior: ScrollBehavior) {
  const panel = root.closest<HTMLElement>('.run-monitor-scroll');
  if (!panel) return;
  const nested = panel.scrollHeight > panel.clientHeight + 1;
  const host = nested ? panel : document.scrollingElement;
  if (!host || !host.clientHeight) return;
  const top = nested ? panel.getBoundingClientRect().top :
    document.querySelector('.studio-titlebar')?.getBoundingClientRect().bottom ?? 0;
  const bottom = nested ? Math.min(top + panel.clientHeight, window.innerHeight) : window.innerHeight;
  if (cardTop >= top && rowBottom <= bottom) return;
  const heading = root.querySelector('.monitor-agents')?.getBoundingClientRect().top ?? cardTop;
  const space = bottom - top - 24;
  const start = rowBottom - heading <= space ? heading :
    rowBottom - cardTop <= space ? cardTop : rowBottom - space;
  host.scrollTo({ top: Math.max(0, host.scrollTop + start - top - 12), behavior });
}

// Match IDs, not row numbers: each Agent sees only a subsequence of the DAG.
export function locateTask(root: HTMLElement, id: string, source?: HTMLElement, immediate = false, reveal = false) {
  // Read both columns before moving either. A visible row needs no recentering.
  const moves: Array<{ list: HTMLElement; top: number }> = [];
  let projected: { top: number; bottom: number } | undefined;
  function queue(list: HTMLElement | null, position: number, height: number) {
    if (!list || list === source || !list.clientHeight || list.scrollHeight <= list.clientHeight) return 0;
    const offset = position - list.getBoundingClientRect().top - list.clientTop;
    if (offset >= -1 && offset + height <= list.clientHeight + 1) return 0;
    const shift = height > list.clientHeight ? offset : offset - (list.clientHeight - height) / 2;
    const top = Math.max(0, Math.min(list.scrollTop + shift, list.scrollHeight - list.clientHeight));
    const delta = top - list.scrollTop;
    if (Math.abs(delta) <= 1) return 0;
    moves.push({ list, top });
    return delta;
  }
  for (const row of root.querySelectorAll<HTMLElement>('[data-flow-row]')) {
    const primary = row.dataset.flowRow === id;
    // Each open model lane follows its own running task. Only the newest task
    // steers the outer list and the shared DAG; never race two outer scrolls.
    if (!primary && (source || row.dataset.agentCurrent !== 'true')) continue;
    const list = row.closest<HTMLElement>(viewports);
    const fleet = primary && list !== source ? row.closest<HTMLElement>('[data-agent-fleet]') : null;
    if (row.closest('.monitor-agent-disclosure:not([open])')) {
      // The follow mode may reveal a collapsed card, never reopen it.
      const summary = row.closest('details')?.querySelector('summary')?.getBoundingClientRect();
      if (summary && list !== source) queue(fleet, summary.top, summary.height);
      continue;
    }
    const rect = row.getBoundingClientRect();
    const delta = queue(list, rect.top, rect.height);
    if (fleet) {
      const card = row.closest('.monitor-agent-card')?.getBoundingClientRect();
      const taskTop = rect.top - delta;
      const bottom = taskTop + rect.height;
      const start = card && bottom - card.top <= fleet.clientHeight ? card.top : taskTop;
      const outer = queue(fleet, start, card && card.height <= fleet.clientHeight ? card.height : bottom - start);
      if (reveal) projected = { top: start - outer, bottom: bottom - outer };
    }
  }
  if (!moves.length && !projected) return [];
  const instant = immediate || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = instant ? 'instant' : 'smooth';
  if (projected) revealMonitor(root, projected.top, projected.bottom, behavior);
  for (const { list, top } of moves) list.scrollTo({ top, behavior });
  return instant ? [] : moves.map(move => move.list);
}

function useTracking(root: RefObject<HTMLDivElement>, tasks: MonitorTask[], agents?: MonitorAgent[], coordinationCalls?: AgentInterval[]) {
  // Pausing freezes automatic disclosures too: the reader must not lose their
  // place when another model starts. Explicit choices survive live snapshots.
  const [paused, setPaused] = useState<ReadonlyMap<string, boolean>>();
  const following = !paused;
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [request, setRequest] = useState(0);
  const [filter, setFilter] = useState('all');
  const current = latestRunningIndex(tasks);
  const target = tasks[current];
  const call = !tasks.length && coordinationCalls?.find(entry => callState(entry) === 'running');
  const currentId = target ? 'task:' + target.id : call ? 'call:' + call.id : undefined;
  const currentAgent = target?.agentId ? memberKey(target.agentId, target) :
    call ? agents?.find(agent => agent.calls.includes(call))?.id : undefined;
  // A delayed model receipt can split a CLI into several cards while the
  // current task ID stays constant. A clock tick alone never restarts motion.
  const layout = JSON.stringify(agents?.map(agent => [agent.id, agent.tasks.length,
    agent.tasks[latestRunningIndex(agent.tasks)]?.id, Boolean(agent.calls.length)]));
  const revealed = useRef<number>();
  const revealWindow = useRef<{ request: number; until: number }>();
  const moving = useRef<HTMLElement[]>([]);
  function stopMotion() {
    for (const list of moving.current) list.scrollTo({ top: list.scrollTop, behavior: 'instant' });
    moving.current = [];
  }
  usePositionEffect(() => {
    if (!following || !currentId) return;
    let disposed = false;
    let resize: ResizeObserver | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const position = () => {
      if (disposed || !root.current) return;
      const container = root.current;
      const needsReveal = revealed.current !== request && Boolean(currentAgent);
      const firstReveal = needsReveal && revealWindow.current?.request !== request;
      if (firstReveal) revealWindow.current = { request, until: performance.now() + 500 };
      moving.current = locateTask(container, currentId, undefined, false, firstReveal);
      if (needsReveal && revealWindow.current?.request === request) {
        // Incoming call metadata and the progress rail can change box geometry
        // while the initial smooth scroll settles. Correct the outer viewport
        // once without extending this window on each event.
        settle = setTimeout(() => {
          if (disposed || root.current !== container) return;
          locateTask(container, currentId, undefined, true);
          // Read final coordinates after the immediate nested scroll. The earlier
          // projection is useful for animation but may differ from native clipping.
          const row = [...container.querySelectorAll<HTMLElement>('[data-agent-fleet] [data-flow-row]')]
            .find(item => item.dataset.flowRow === currentId);
          const summary = row?.closest('.monitor-agent-card')?.querySelector('.monitor-agent-top');
          if (summary && row && row.closest('details')?.open) {
            revealMonitor(container, summary.getBoundingClientRect().top, row.getBoundingClientRect().bottom, 'instant');
          }
          revealed.current = request;
          moving.current = [];
        }, Math.max(0, revealWindow.current.until - performance.now()));
      }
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
      for (const row of container.querySelectorAll('[data-flow-row][aria-current=step], [data-agent-current=true]')) {
        const list = row.closest(viewports);
        if (list) { heights.set(list,list.clientHeight); resize.observe(list); }
        const fleet = row.closest<HTMLElement>('[data-agent-fleet]');
        if (fleet && !heights.has(fleet)) { heights.set(fleet, fleet.clientHeight); resize.observe(fleet); }
      }
    };
    // On initial mount the parent's host ref attaches after child layout effects.
    if (root.current) position(); else queueMicrotask(position);
    return () => { disposed = true; clearTimeout(settle); resize?.disconnect(); stopMotion(); };
  }, [root, currentId, currentAgent, following, filter, request, layout, overrides]);

  function pause() {
    if (!following || !root.current) return;
    stopMotion();
    // Cancel only on manual input, not effect cleanup: late model telemetry
    // can regroup the rail while the one-time page reveal is still settling.
    const pane = root.current.closest<HTMLElement>('.run-monitor-scroll');
    if (pane && (revealed.current === request || revealWindow.current?.request === request)) {
      const host = pane.scrollHeight > pane.clientHeight + 1 ? pane : document.scrollingElement;
      if (host) host.scrollTo({ top: host.scrollTop, behavior: 'instant' });
    }
    const open = new Map<string, boolean>();
    for (const list of root.current.querySelectorAll<HTMLElement>('[data-agent-chain]')) {
      open.set(list.dataset.agentChain!, Boolean(list.closest('details')?.open));
    }
    setPaused(open);
  }
  function resume() {
    if (currentAgent) setOverrides(previous => {
      if (!previous.has(currentAgent)) return previous;
      const next = new Map(previous);
      next.delete(currentAgent);
      return next;
    });
    if (filter !== 'running' && filter !== 'all') setFilter('all');
    setPaused(undefined);
    setRequest(n => n + 1);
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
    onFocusCapture(event: FocusEvent<HTMLDivElement>) {
      if (event.target.matches(':focus-visible')) pause();
    },
  };
  return { currentId, following, filter, selectFilter, toggle: following ? pause : resume, handlers, fleetHandlers,
    resume, pause, paused, overrides, setOverrides };
}

const Chain = createContext<ReturnType<typeof useTracking> | null>(null);
export function TaskChainSync({ root, tasks, agents, coordinationCalls, children }: {
  root: RefObject<HTMLDivElement>; tasks: MonitorTask[]; agents?: MonitorAgent[]; coordinationCalls?: AgentInterval[]; children: ReactNode;
}) {
  const value = useTracking(root, tasks, agents, coordinationCalls);
  return <Chain.Provider value={value}>{children}</Chain.Provider>;
}

export const useTaskChain = () => useContext(Chain);
