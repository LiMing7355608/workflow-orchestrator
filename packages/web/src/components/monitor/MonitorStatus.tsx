import { AgentMood } from '../agents/AgentMood';
import { monitorStatus, type MonitorState } from './monitor-data';

export function MonitorStatus({ state, label, face }: { state: MonitorState; label?: string; face?: boolean }) {
  return <span className="monitor-status" data-state={state}>
    {face ? <AgentMood state={state} /> : <span aria-hidden="true" />}{label ?? monitorStatus[state]}
  </span>;
}
