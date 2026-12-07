import { useEffect, useState, type RefObject } from 'react';
import type { MonitorState } from './monitor-data';

interface LinkPath {
  id: string;
  path: string;
  x: number;
  y: number;
  end: number;
  target: number;
  brand: string;
  state: MonitorState;
}

export function MonitorConnections({ topology, selected }: {
  topology: RefObject<HTMLDivElement>;
  selected?: string;
}) {
  const [paths, setPaths] = useState<LinkPath[]>([]);

  useEffect(() => {
    const root = topology.current;
    const center = root?.querySelector<HTMLElement>('[data-coordinator-port]');
    if (!root || !center) return;
    let frame = 0;

    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }

    function measure() {
      if (!root || !center) return;
      const origin = root.getBoundingClientRect();
      const hub = center.getBoundingClientRect();
      const list = root.querySelector('.monitor-agent-list')?.getBoundingClientRect();
      const next: LinkPath[] = [];

      function add(id: string, from: DOMRect, to: DOMRect, yFrom: number, yTo: number, brand: string, state: MonitorState) {
        const x = from.right - origin.left + 3;
        const end = to.left - origin.left - 4;
        if (end - x < 12) return;
        const y = yFrom - origin.top;
        const target = yTo - origin.top;
        const bend = (end - x) * 0.52;
        next.push({
          id, x, y, end, target, brand, state,
          path: 'M' + x + ' ' + y + ' C' + (x + bend) + ' ' + y + ' ' +
            (end - bend) + ' ' + target + ' ' + end + ' ' + target,
        });
      }

      const visible = [...root.querySelectorAll<HTMLElement>('[data-agent-port]')].map((element) => ({
        element, rect: element.getBoundingClientRect(),
      })).filter(({ rect }) => !list || (rect.top + rect.bottom) / 2 > list.top && (rect.top + rect.bottom) / 2 < list.bottom);
      visible.forEach(({ element, rect }, index) => {
        const track = hub.top + 58 + (index + 1) * Math.max(32, hub.height - 88) / (visible.length + 1);
        add(element.dataset.agentPort!, rect, hub, (rect.top + rect.bottom) / 2, track,
          element.dataset.brand ?? 'blue', (element.dataset.state ?? 'pending') as MonitorState);
      });

      for (const element of root.querySelectorAll<HTMLElement>('[data-delivery-port]')) {
        const target = element.getBoundingClientRect();
        const to = (target.top + target.bottom) / 2;
        const from = Math.min(hub.bottom - 18, Math.max(hub.top + 36, to));
        add(element.dataset.deliveryPort!, hub, target, from, to,
          element.dataset.deliveryPort === 'files' ? 'blue' : 'teal',
          (element.dataset.state ?? 'pending') as MonitorState);
      }

      setPaths((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }

    const observer = new ResizeObserver(schedule);
    const changes = new MutationObserver(schedule);
    observer.observe(root);
    for (const section of root.querySelectorAll(':scope > section')) {
      observer.observe(section);
      changes.observe(section, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
    }
    root.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      changes.disconnect();
      root.removeEventListener('scroll', schedule, true);
    };
  }, [topology]);

  return <svg className="monitor-connections" aria-hidden="true">
    {paths.map((link) => <g key={link.id} data-brand={link.brand} data-state={link.state}
      data-selected={link.id === selected} className="monitor-connection">
      <path d={link.path} className="monitor-link-base" />
      <path d={'M' + link.end + ' ' + link.target + ' l-5 -2.5 v5 Z'} fill="currentColor" />
      <circle cx={link.x} cy={link.y} r="2.2" />
      {link.state === 'running' && <path d={link.path} pathLength={100} className="monitor-link-motion" />}
    </g>)}
  </svg>;
}
