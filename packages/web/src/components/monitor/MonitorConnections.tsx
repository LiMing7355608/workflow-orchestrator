import { useEffect, useState, type RefObject } from 'react';
import type { MonitorState } from './monitor-data';

interface LinkPath {
  id: string;
  agent?: string;
  path: string;
  brand: string;
  state: MonitorState;
}

function visiblePort(port: HTMLElement) {
  const scroll = port.closest('.monitor-agent-list, .monitor-task-list');
  if (!scroll) return true;
  const viewport = scroll.getBoundingClientRect();
  const rect = port.getBoundingClientRect();
  return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
}

export function MonitorConnections({ topology, selected, focused }: {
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
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    }

    function measure() {
      if (!root) return;
      const origin = root.getBoundingClientRect();
      const ends = new Map([...root.querySelectorAll<HTMLElement>('[data-flow-end]')]
        .map((port) => [port.dataset.flowEnd, port]));
      const next: LinkPath[] = [];

      for (const start of root.querySelectorAll<HTMLElement>('[data-flow-start]')) {
        const id = start.dataset.flowStart!;
        const end = ends.get(id);
        if (!end || !visiblePort(start) || !visiblePort(end)) continue;
        const source = start.getBoundingClientRect();
        const target = end.getBoundingClientRect();
        const x = source.left + source.width / 2 - origin.left;
        const y = source.top + source.height / 2 - origin.top;
        const toX = target.left + target.width / 2 - origin.left;
        const toY = target.top + target.height / 2 - origin.top;
        const span = toX - x;
        const outlet = start.classList.contains('monitor-outlet-port');
        const sourcePanel = start.closest(outlet ? '.monitor-coordinator' : '.monitor-agent-card');
        const targetPanel = end.closest(outlet ? '[data-delivery-port]' : '.monitor-coordinator');
        if (!sourcePanel || !targetPanel || targetPanel.getBoundingClientRect().left < sourcePanel.getBoundingClientRect().right ||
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
      setPaths((previous) => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }

    const resize = new ResizeObserver(schedule);
    const changes = new MutationObserver(schedule);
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

  return <svg className="monitor-connections" aria-hidden="true">
    {paths.map((link) => <g key={link.id} data-link={link.id} data-brand={link.brand} data-state={link.state}
      data-selected={link.id === focused || Boolean(selected && link.agent === selected)}
      data-dimmed={Boolean(focused && link.id !== focused)} className="monitor-connection">
      <path d={link.path} className={link.state === 'running' ? 'monitor-link-base monitor-link-motion' : 'monitor-link-base'} />
    </g>)}
  </svg>;
}
