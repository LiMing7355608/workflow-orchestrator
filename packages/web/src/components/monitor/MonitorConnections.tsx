import { memo, useEffect, useState, type RefObject } from 'react';
import type { MonitorState } from './monitor-data';

interface LinkPath {
  id: string;
  agent?: string;
  path: string;
  brand: string;
  state: MonitorState;
}

function visiblePort(port: HTMLElement, rect: DOMRect, bounds: (element: Element) => DOMRect) {
  const scroll = port.closest('.monitor-agent-list, .monitor-task-list');
  if (!scroll) return true;
  const viewport = bounds(scroll);
  return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
}

export const MonitorConnections = memo(function MonitorConnections({ topology, selected, focused }: {
  topology: RefObject<HTMLDivElement>;
  selected?: string;
  focused?: string;
}) {
  const [paths, setPaths] = useState<LinkPath[]>([]);

  useEffect(() => {
    const root = topology.current;
    if (!root) return;
    let frame = 0;

    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    function measure() {
      frame = 0;
      if (!root) return;
      const rects = new Map<Element, DOMRect>();
      const bounds = (element: Element) => {
        const known = rects.get(element);
        if (known) return known;
        const rect = element.getBoundingClientRect();
        rects.set(element, rect);
        return rect;
      };
      const origin = bounds(root);
      const ends = new Map([...root.querySelectorAll<HTMLElement>('[data-flow-end]')]
        .map((port) => [port.dataset.flowEnd, port]));
      const next: LinkPath[] = [];

      for (const start of root.querySelectorAll<HTMLElement>('[data-flow-start]')) {
        const id = start.dataset.flowStart!;
        const end = ends.get(id);
        if (!end) continue;
        const source = bounds(start);
        const target = bounds(end);
        if (!visiblePort(start, source, bounds) || !visiblePort(end, target, bounds)) continue;
        const x = source.left + source.width / 2 - origin.left;
        const y = source.top + source.height / 2 - origin.top;
        const toX = target.left + target.width / 2 - origin.left;
        const toY = target.top + target.height / 2 - origin.top;
        const span = toX - x;
        const outlet = start.classList.contains('monitor-outlet-port');
        const sourcePanel = start.closest(outlet ? '.monitor-coordinator' : '.monitor-agent-card');
        const targetPanel = end.closest(outlet ? '[data-delivery-port]' : '.monitor-coordinator');
        if (!sourcePanel || !targetPanel || bounds(targetPanel).left < bounds(sourcePanel).right ||
          span < 14) continue;
        const bend = span * 0.63;
        const sourceRow = start.closest<HTMLElement>('[data-flow-row]');
        const targetState = end.closest<HTMLElement>('[data-state]')?.dataset.state;
        const state = (targetState === 'failed' || outlet ? targetState : sourceRow?.dataset.state) ?? 'pending';
        next.push({
          id, agent: start.closest<HTMLElement>('[data-agent-port]')?.dataset.agentPort,
          brand: sourceRow?.dataset.brand ?? 'blue', state: state as MonitorState,
          path: 'M' + x + ' ' + y + ' C' + (x + bend) + ' ' + y + ' ' +
            (toX - bend) + ' ' + toY + ' ' + toX + ' ' + toY,
        });
      }
      setPaths((previous) => previous.length === next.length && previous.every((old, index) => {
        const item = next[index]!;
        return old.id === item.id && old.agent === item.agent && old.path === item.path &&
          old.brand === item.brand && old.state === item.state;
      }) ? previous : next);
    }

    const resize = new ResizeObserver(schedule);
    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'attributes' ||
          [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === 1))) schedule();
    });
    resize.observe(root);
    for (const section of root.querySelectorAll(':scope > section')) {
      resize.observe(section);
      changes.observe(section, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
    }
    root.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      changes.disconnect();
      root.removeEventListener('scroll', schedule, true);
    };
  }, [topology]);

  const active = new Set(paths.filter(({ state }) => state === 'running').slice(0, 8).map(({ id }) => id));
  return <svg className="monitor-connections" aria-hidden="true">
    {paths.map((link) => <g key={link.id} data-link={link.id} data-brand={link.brand} data-state={link.state}
      data-selected={link.id === focused || Boolean(selected && link.agent === selected)}
      data-dimmed={Boolean(focused && link.id !== focused)} className="monitor-connection">
      <path d={link.path} className="monitor-link-base" />
      {active.has(link.id) && <path d={link.path} pathLength={100} className="monitor-link-tracer" />}
    </g>)}
  </svg>;
});
