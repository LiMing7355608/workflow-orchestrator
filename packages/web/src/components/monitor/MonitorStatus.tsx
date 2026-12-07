import { monitorStatus, type MonitorState } from './monitor-data';

export function MonitorStatus({ state, label }: { state: MonitorState; label?: string }) {
  return <span className="monitor-status" data-state={state}>
    <span aria-hidden="true" />{label ?? monitorStatus[state]}
  </span>;
}
