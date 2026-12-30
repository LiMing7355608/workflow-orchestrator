import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { MonitorState } from './monitor-data';
import { useDeliveryPulses, type DeliverySignalEvidence } from './monitor-delivery-pulse';

interface LinkPath {
  id: string;
  agent?: string;
  path: string;
  brand: string;
  state: MonitorState;
  members: string[];
  aggregated: boolean;
  current?: boolean;
  wheelFocused?: boolean;
  dispatched?:boolean;
  returned?:string;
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
    const evidence=end.closest<HTMLElement>('[data-task-state]');
    return { start, end, outlet, members, id, aggregated, state, dispatched:evidence?.dataset.relaySent==='true',returned:evidence?.dataset.relayReturn,current: row?.getAttribute('aria-current') === 'step' };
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

/** The floating wheel can move by several card heights within one commit. Existing SVG
 * geometry follows the measured positions immediately, before the next React render.
 * React still owns group membership and event evidence. Never show a stale group. */
export function repaintMonitorGeometry(overlay: SVGSVGElement | null, links: ReadonlyArray<Pick<LinkPath, 'id' | 'path'>>) {
  if (!overlay) return;
  const next = new Map(links.map(link => [link.id, link.path]));
  for (const group of overlay.querySelectorAll<SVGGElement>('g[data-link]')) {
    const path = next.get(group.dataset.link ?? '');
    if (path === undefined) {
      if (group.getAttribute('visibility') !== 'hidden') group.setAttribute('visibility', 'hidden');
      continue;
    }
    for (const shape of group.querySelectorAll('path')) {
      if (shape.getAttribute('d') !== path) shape.setAttribute('d', path);
    }
    if (group.hasAttribute('visibility')) group.removeAttribute('visibility');
  }
}
const usePaintEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const viewportSelector = '.monitor-agent-jobs, .monitor-agent-list, .monitor-task-list, .route-wheel';
const clippingBoxes = (port: HTMLElement) => {
  const boxes: HTMLElement[] = [];
  for (let scroll = port.closest<HTMLElement>(viewportSelector); scroll; scroll = scroll.parentElement?.closest<HTMLElement>(viewportSelector) ?? null) boxes.push(scroll);
  return boxes;
};

type DrawGroup = { group: SVGGElement; shapes: SVGPathElement[]; path?: string; shown: boolean };
function sameLinks(a: LinkPath[], b: LinkPath[]) {
  return a.length === b.length && a.every((old,index) => {
    const item = b[index]!;
    return old.id===item.id && old.agent===item.agent && old.brand===item.brand &&
      old.state===item.state && old.current===item.current && old.wheelFocused===item.wheelFocused &&
      old.dispatched===item.dispatched && old.returned===item.returned && old.aggregated===item.aggregated;
  });
}

export const MonitorConnections = memo(function MonitorConnections({ topology, selected, focused: externalFocus, quiet = false, runId, deliveryEvidence }: {
  topology: RefObject<HTMLDivElement>;
  selected?: string;
  focused?: string;
  quiet?: boolean;
  runId: string; deliveryEvidence: DeliverySignalEvidence | null;
}) {
  const overlay = useRef<SVGSVGElement>(null);
  const deliveryPulses = useDeliveryPulses(runId,deliveryEvidence);
  const [hover, setHover] = useState<string>();
  const focused = externalFocus ?? hover;
  // React owns actual membership, evidence and selection. Geometry is an
  // independent paint-only channel: changing a Bézier never renders React.
  const [paths, setPaths] = useState<LinkPath[]>([]);
  const topologyState = useRef<LinkPath[]>([]);
  const latestGeometry = useRef<ReadonlyMap<string,string>>(new Map());
  const groups = useRef<Map<string,DrawGroup>>(new Map());
  function draw(geometry: ReadonlyMap<string,string>) {
    for (const [id, target] of groups.current) {
      const path = geometry.get(id);
      if (path === undefined) {
        if (target.shown) { target.group.setAttribute('visibility','hidden'); target.shown = false; }
        continue;
      }
      if (target.path !== path) {
        for (const shape of target.shapes) shape.setAttribute('d',path);
        target.path = path;
      }
      if (!target.shown) { target.group.removeAttribute('visibility'); target.shown = true; }
    }
  }
  // A newly mounted group starts hidden. The layout effect applies the latest
  // verified geometry before it can be visible, even across rapid key presses.
  usePaintEffect(() => {
    groups.current = new Map([...overlay.current?.querySelectorAll<SVGGElement>('g[data-link]') ?? []].map(group => {
      const shapes = [...group.querySelectorAll('path')];
      const d=shapes[0]?.getAttribute('d');
      return [group.dataset.link ?? '',{group,shapes,path:d && shapes.every(shape=>shape.getAttribute('d')===d)?d:undefined,shown:group.getAttribute('visibility')!=='hidden'}];
    }));
    draw(latestGeometry.current);
  }, [paths, focused, selected, quiet, deliveryPulses]);
  const scope = useRef({ focused, quiet });
  const redraw = useRef<() => void>();
  useEffect(() => { scope.current = { focused, quiet }; redraw.current?.(); }, [focused, quiet]);

  useEffect(() => {
    const root = topology.current;
    if (!root) return;
    let frame = 0, fallback = 0;
    let routes: ReturnType<typeof buildRouteGeometry> | undefined;
    let pointerFocus: string | undefined;
    const measuredScroll = new WeakMap<HTMLElement,number>();
    function publish(next: LinkPath[]) {
      if (sameLinks(topologyState.current,next)) return;
      topologyState.current = next; setPaths(next);
    }
    function schedule() {
      if (frame || fallback) return;
      frame = requestAnimationFrame(measure);
      fallback = window.setTimeout(measure,120);
    }
    function cancelPending() {
      cancelAnimationFrame(frame); clearTimeout(fallback); fallback = frame = 0;
    }
    function buildRouteGeometry(host: HTMLElement) {
      return collectRoutes(host).flatMap(route => {
        const {start,end,outlet} = route;
        // Collapsed task lists contain real data, but their hidden ports never
        // belong to the geometry hot path. The "open" observer rebuilds on toggle.
        if(start.closest('.monitor-agent-disclosure:not([open])') || end.closest('.monitor-agent-disclosure:not([open])')) return [];
        const sourcePanel = start.closest(outlet ? '.monitor-coordinator' : '.monitor-agent-card,.monitor-agent-overflow');
        const targetPanel = end.closest(outlet ? '[data-delivery-port]' : '.monitor-coordinator');
        if (!sourcePanel || !targetPanel) return [];
        return [{
          ...route,sourcePanel,targetPanel,sourceSeat:start.closest<HTMLElement>('[data-wheel-seat]'),
          targetSeat:end.closest<HTMLElement>('[data-wheel-seat]'),sourceClips:clippingBoxes(start),targetClips:clippingBoxes(end),
          agent:start.closest<HTMLElement>('[data-agent-port]')?.dataset.agentPort,
          brand:start.closest<HTMLElement>('[data-brand]')?.dataset.brand ?? 'blue',
        }];
      });
    }
    function measure() {
      cancelPending();
      const rects = new Map<Element, DOMRect>();
      const bounds = (element: Element) => {
        const known = rects.get(element);
        if (known) return known;
        const rect = element.getBoundingClientRect();
        rects.set(element,rect); return rect;
      };
      const matrix = overlay.current?.getScreenCTM();
      if (!matrix || matrix.a * matrix.d === matrix.b * matrix.c) {
        latestGeometry.current = new Map(); draw(latestGeometry.current);
        return;
      }
      const inverse = matrix.inverse();
      const anchor = (rect: DOMRect) => new DOMPoint(rect.left + rect.width/2,rect.top + rect.height/2).matrixTransform(inverse);
      const geometry = new Map<string,string>();
      const next: LinkPath[] = [];
      const scrollBoxes = new Set<HTMLElement>();
      const fits = (rect: DOMRect, boxes: HTMLElement[]) => rect.width>0 && rect.height>0 && boxes.every(box => {
        const view = bounds(box);
        return rect.top>=view.top && rect.bottom<=view.bottom && rect.left>=view.left && rect.right<=view.right;
      });
      // Fast reject an entirely clipped transformed seat before querying its
      // individual nested port. The +/-8 margin covers the exposed port dot.
      const seatVisible = (seat: HTMLElement | null, boxes: HTMLElement[]) => {
        if (!seat || !boxes.length) return true;
        const view = bounds(boxes[boxes.length-1]!), r = bounds(seat);
        return r.bottom >= view.top-8 && r.top <= view.bottom+8;
      };
      routes ??= buildRouteGeometry(root!);
      const { focused, quiet } = scope.current;
      for (const route of routes) {
        const {start,end,outlet,members,id,aggregated,state,current,dispatched,returned,sourcePanel,targetPanel,
          sourceSeat,targetSeat,sourceClips,targetClips,agent,brand} = route;
        if (quiet && !outlet && (focused ? !members.includes(focused) : state!=='running' && state!=='failed')) continue;
        for (const box of sourceClips) scrollBoxes.add(box);
        for (const box of targetClips) scrollBoxes.add(box);
        next.push({id,members,aggregated,current,dispatched,returned,agent,brand,state:state as MonitorState,path:'',
          wheelFocused:Boolean(sourceSeat?.dataset.wheelCentered==='true' && targetSeat?.dataset.wheelCentered==='true')});
        // Keep the SVG's real topology stable as rows enter/leave the viewport.
        // Hidden groups are not painted, but no React membership churn is needed.
        if (!seatVisible(sourceSeat,sourceClips) || !seatVisible(targetSeat,targetClips)) continue;
        const source = bounds(start), target = bounds(end);
        if (!fits(source,sourceClips) || !fits(target,targetClips)) continue;
        const {x,y}=anchor(source), {x:toX,y:toY}=anchor(target);
        if (bounds(targetPanel).left < bounds(sourcePanel).right || toX-x<14) continue;
        geometry.set(id,monitorRoutePath(x,y,toX,toY));
      }
      for (const box of scrollBoxes) measuredScroll.set(box,box.scrollTop);
      latestGeometry.current = geometry;
      draw(geometry);
      publish(next);
    }

    const resize = new ResizeObserver(measure);
    const changedRoutes = (records: MutationRecord[]) => records.some(record => record.type==='attributes' ||
      [...record.addedNodes,...record.removedNodes].some(node=>node.nodeType===1));
    const changes = new MutationObserver(records => {
      // Actual DOM membership/evidence changes are rare, unlike wheel frames.
      // Hide/repaint outdated groups in this microtask before the next paint.
      if (changedRoutes(records)) { routes = undefined; measure(); }
    });
    function wheelLayout() {
      // Both decks have committed their scroll and perspective writes. The
      // exact paths are painted once, in this frame, without a state render.
      if (changedRoutes(changes.takeRecords())) routes = undefined;
      measure();
    }
    function scroll(event: Event) {
      // The linked reel's own frame owns its geometry. Nested job scrolling
      // and other monitor scrolling still use the standard batched painter.
      const target=event.target as HTMLElement;
      if (target.matches?.(viewportSelector)) {
        const measured=measuredScroll.get(target);
        // Do not leave a route visibly attached to a previous compositor
        // position between a scroll event and the real geometry transaction.
        if (measured!==undefined && Math.abs(measured-target.scrollTop)>.55) {
          latestGeometry.current=new Map(); draw(latestGeometry.current);
        }
      }
      if (!target.matches?.('[data-wheel-list]')) schedule();
    }
    function highlight(id?: string) {
      if (pointerFocus!==id) { pointerFocus=id; setHover(id); }
    }
    function targetFocus(target: EventTarget | null) {
      return (target as HTMLElement | null)?.closest?.<HTMLElement>('[data-flow-row]')?.dataset.flowRow;
    }
    const pointerMove=(event:PointerEvent)=>highlight(targetFocus(event.target));
    const pointerLeave=()=>highlight(undefined);
    const focusIn=(event:FocusEvent)=>highlight(targetFocus(event.target));
    const focusOut=(event:FocusEvent)=>{ if (!root!.contains(event.relatedTarget as Node | null)) highlight(undefined); };
    resize.observe(root);
    for (const section of root.querySelectorAll(':scope > section')) {
      resize.observe(section);
      changes.observe(section,{subtree:true,childList:true,attributes:true,attributeFilter:['open','data-state','data-task-state','data-relay-sent','data-relay-return','aria-current','data-brand','data-agent-port','data-flow-start','data-flow-end','data-flow-start-group','data-flow-end-group']});
    }
    redraw.current=schedule;
    root.addEventListener('scroll',scroll,true);
    root.addEventListener('monitor-wheel-layout',wheelLayout);
    // Only real pointer movement changes hover. Scrolling a card beneath a
    // stationary mouse must not re-render the entire three-column run page.
    root.addEventListener('pointermove',pointerMove,{passive:true});
    root.addEventListener('pointerleave',pointerLeave);
    root.addEventListener('wheel',pointerLeave,{passive:true,capture:true});
    root.addEventListener('focusin',focusIn);
    root.addEventListener('focusout',focusOut);
    window.addEventListener('resize',schedule);
    measure();
    return () => {
      cancelPending(); redraw.current=undefined; resize.disconnect(); changes.disconnect();
      window.removeEventListener('resize',schedule);
      root.removeEventListener('scroll',scroll,true);
      root.removeEventListener('monitor-wheel-layout',wheelLayout);
      root.removeEventListener('pointermove',pointerMove);
      root.removeEventListener('pointerleave',pointerLeave);
      root.removeEventListener('wheel',pointerLeave,true);
      root.removeEventListener('focusin',focusIn);
      root.removeEventListener('focusout',focusOut);
    };
  }, [topology]);

  const tracer = activeMonitorLink(paths.filter(link=>link.id!=='files'&&link.id!=='reports'), focused, selected);
  const painted = quiet ? paths.filter(link => link.id === 'files' || link.id === 'reports' ||
    (focused ? link.members.includes(focused) : link.state === 'running' || link.state === 'failed')) : paths;
  return <svg ref={overlay} className="monitor-connections" aria-hidden="true">
    {painted.map((link) => {
      const outlet = link.id === 'files' || link.id === 'reports';
      const pulse = outlet ? deliveryPulses[link.id as 'files'|'reports'] : undefined;
      return <g key={link.id} data-link={link.id} data-brand={link.brand} data-state={link.state}
      data-aggregated={link.aggregated || undefined} data-link-count={link.members.length}
      data-real-dispatch={link.dispatched||undefined} data-real-return={link.returned} data-delivery-pulse={pulse}
      data-selected={Boolean(focused && link.members.includes(focused)) || Boolean(selected && link.agent === selected) || link.wheelFocused}
      data-dimmed={Boolean(focused && !link.members.includes(focused))} visibility="hidden" className="monitor-connection">
      <path className="monitor-link-base" />
      {!outlet && (tracer === link.id || link.state === 'running') && <path pathLength={100} className="monitor-link-tracer" />}
      {pulse && <path key={pulse} pathLength={100} className="monitor-delivery-pulse" />}
    </g>;})}
  </svg>;
});
