import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import type { MonitorState } from './monitor-data';

interface LinkPath {
  id: string;
  agent?: string;
  path: string;
  brand: string;
  state: MonitorState;
  members: string[];
  aggregated: boolean;
  current?: boolean;
}

type Port<T> = { element: T; ids: string[]; grouped: boolean };

/** Pair only real shared task IDs; multiple hidden tasks on the same two ports share a single route. */
export function monitorPortPairs<T>(starts: Port<T>[], ends: Port<T>[]) {
  const endById = new Map(ends.flatMap(port => port.ids.map(id => [id, port] as const)));
  return starts.flatMap(start => {
    const groups = new Map<Port<T>, { start: Port<T>; end: Port<T>; members: string[] }>();
    for (const id of new Set(start.ids)) {
      const end = endById.get(id);
      if (!end) continue;
      const group = groups.get(end) ?? { start, end, members: [] };
      group.members.push(id);
      groups.set(end, group);
    }
    return [...groups.values()];
  });
}

function portRecords(root: HTMLElement, side: 'start' | 'end'): Port<HTMLElement>[] {
  return [...root.querySelectorAll<HTMLElement>(`[data-flow-${side}],[data-flow-${side}-group]`)].map(element => {
    const single = element.getAttribute(`data-flow-${side}`);
    const ids = single !== null ? [single] : JSON.parse(element.getAttribute(`data-flow-${side}-group`) ?? '[]') as string[];
    return { element, ids, grouped: single === null };
  });
}

/** Movement marks one real running route, never a waiting or completed route. */
export function activeMonitorLink(paths: ReadonlyArray<Pick<LinkPath, 'id' | 'state' | 'agent' | 'current'>>, focused?: string, selected?: string) {
  const eligible = paths.filter(link => link.state === 'running' &&
    (focused ? link.id === focused : selected ? link.agent === selected : true));
  return (eligible.find(link => link.current) ?? eligible[0])?.id;
}

// Build topology only when rows or their states change. Scrolling only needs
// geometry for the few routes that can actually be painted.
function collectRoutes(root: HTMLElement) {
  return monitorPortPairs(portRecords(root, 'start'), portRecords(root, 'end')).map(pair => {
    const { element: start } = pair.start;
    const { element: end } = pair.end;
    const aggregated = pair.start.grouped || pair.end.grouped;
    const members = pair.members;
    const id = aggregated ? 'group:' + JSON.stringify(members) : members[0]!;
    const outlet = start.classList.contains('monitor-outlet-port');
    const row = start.closest<HTMLElement>('[data-flow-row]');
    const target = end.closest<HTMLElement>('[data-task-state]')?.dataset.taskState ?? end.closest<HTMLElement>('[data-state]')?.dataset.state;
    const state = aggregated ? 'pending' : (target === 'failed' || outlet ? target : row?.dataset.state) ?? 'pending';
    return { start, end, outlet, members, id, aggregated, state, current: row?.getAttribute('aria-current') === 'step' };
  });
}

// Cap both handles below half the gap so the curve cannot double back.
export function monitorRoutePath(x: number, y: number, toX: number, toY: number) {
  const span = toX - x;
  const bend = Math.min(span * .48, Math.max(span * .34, Math.abs(toY - y) * .17));
  const point = (a: number, b: number) => `${Math.round(a * 4) / 4} ${Math.round(b * 4) / 4}`;
  return `M${point(x, y)} C${point(x + bend, y)} ${point(toX - bend, toY)} ${point(toX, toY)}`;
}

export function visiblePort(port: HTMLElement, rect: DOMRect, bounds: (element: Element) => DOMRect) {
  if (rect.width === 0 || rect.height === 0 || port.closest('.monitor-agent-disclosure:not([open])')) return false;
  const selector = '.monitor-agent-jobs, .monitor-agent-list, .monitor-task-list, .route-wheel';
  // An inner job row can be fully visible in its card while the card itself is clipped.
  for (let scroll = port.closest(selector); scroll; scroll = scroll.parentElement?.closest(selector) ?? null) {
    const view = bounds(scroll);
    if (rect.top < view.top || rect.bottom > view.bottom || rect.left < view.left || rect.right > view.right) return false;
  }
  return true;
}

export const MonitorConnections = memo(function MonitorConnections({ topology, selected, focused, quiet = false }: {
  topology: RefObject<HTMLDivElement>;
  selected?: string;
  focused?: string;
  quiet?: boolean;
}) {
  const overlay = useRef<SVGSVGElement>(null);
  const [paths, setPaths] = useState<LinkPath[]>([]);
  const scope = useRef({ focused, quiet });
  const redraw = useRef<() => void>();
  useEffect(() => {
    scope.current = { focused, quiet };
    redraw.current?.();
  }, [focused, quiet]);

  useEffect(() => {
    const root = topology.current;
    if (!root) return;
    let frame = 0;
    let fallback = 0;
    let routes: ReturnType<typeof collectRoutes> | undefined;

    function schedule() {
      if (frame || fallback) return;
      frame = requestAnimationFrame(measure);
      // One bounded fallback per pending frame, never a polling loop.
      fallback = window.setTimeout(measure, 120);
    }

    function cancelPending() {
      cancelAnimationFrame(frame);
      clearTimeout(fallback);
      fallback = 0;
      frame = 0;
    }

    function measure() {
      cancelPending();
      if (!root) return;
      const rects = new Map<Element, DOMRect>();
      const bounds = (element: Element) => {
        const known = rects.get(element);
        if (known) return known;
        const rect = element.getBoundingClientRect();
        rects.set(element, rect);
        return rect;
      };
      // The SVG starts inside the panel border. DOMRects are screen-space;
      // subtracting the outer card rect drifts after a zoom or transform.
      const matrix = overlay.current?.getScreenCTM();
      if (!matrix || matrix.a * matrix.d === matrix.b * matrix.c) {
        setPaths(previous => previous.length ? [] : previous);
        return;
      }
      const inverse = matrix.inverse();
      const anchor = (rect: DOMRect) => new DOMPoint(rect.left + rect.width / 2, rect.top + rect.height / 2).matrixTransform(inverse);
      const next: LinkPath[] = [];

      routes ??= collectRoutes(root);
      const { focused, quiet } = scope.current;
      for (const { start, end, outlet, members, id, aggregated, state, current } of routes) {
        if (quiet && !outlet && (focused ? !members.includes(focused) : state !== 'running' && state !== 'failed')) continue;
        const source = bounds(start);
        const target = bounds(end);
        if (!visiblePort(start, source, bounds) || !visiblePort(end, target, bounds)) continue;
        const { x, y } = anchor(source);
        const { x: toX, y: toY } = anchor(target);
        const span = toX - x;
        const sourcePanel = start.closest(outlet ? '.monitor-coordinator' : '.monitor-agent-card,.monitor-agent-overflow');
        const targetPanel = end.closest(outlet ? '[data-delivery-port]' : '.monitor-coordinator');
        if (!sourcePanel || !targetPanel || bounds(targetPanel).left < bounds(sourcePanel).right ||
          span < 14) continue;
        next.push({
          id, members, aggregated, current, agent: start.closest<HTMLElement>('[data-agent-port]')?.dataset.agentPort,
          brand: start.closest<HTMLElement>('[data-brand]')?.dataset.brand ?? 'blue', state: state as MonitorState,
          path: monitorRoutePath(x, y, toX, toY),
        });
      }
      setPaths((previous) => previous.length === next.length && previous.every((old, index) => {
        const item = next[index]!;
        return old.id === item.id && old.agent === item.agent && old.path === item.path &&
          old.brand === item.brand && old.state === item.state && old.current === item.current;
      }) ? previous : next);
    }

    const resize = new ResizeObserver(measure);
    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'attributes' ||
          [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === 1))) {
        routes = undefined;
        schedule();
      }
    });
    resize.observe(root);
    for (const section of root.querySelectorAll(':scope > section')) {
      resize.observe(section);
      changes.observe(section, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'data-state', 'data-task-state', 'aria-current', 'data-brand', 'data-agent-port', 'data-flow-start', 'data-flow-end', 'data-flow-start-group', 'data-flow-end-group'] });
    }
    redraw.current = schedule;
    root.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      cancelPending();
      redraw.current = undefined;
      resize.disconnect();
      changes.disconnect();
      window.removeEventListener('resize', schedule);
      root.removeEventListener('scroll', schedule, true);
    };
  }, [topology]);

  const tracer = activeMonitorLink(paths, focused, selected);
  const painted = quiet ? paths.filter(link => link.id === 'files' || link.id === 'reports' ||
    (focused ? link.members.includes(focused) : link.state === 'running' || link.state === 'failed')) : paths;
  return <svg ref={overlay} className="monitor-connections" aria-hidden="true">
    {painted.map((link) => <g key={link.id} data-link={link.id} data-brand={link.brand} data-state={link.state}
      data-aggregated={link.aggregated || undefined} data-link-count={link.members.length}
      data-selected={Boolean(focused && link.members.includes(focused)) || Boolean(selected && link.agent === selected)}
      data-dimmed={Boolean(focused && !link.members.includes(focused))} className="monitor-connection">
      <path d={link.path} className="monitor-link-halo" />
      <path d={link.path} className="monitor-link-base" />
      {(tracer === link.id || link.state === 'running') && <path d={link.path} pathLength={100} className="monitor-link-tracer" />}
    </g>)}
  </svg>;
});
