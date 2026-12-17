import { AgentMood } from '../agents/AgentMood';
import { monitorStatus, type MonitorState } from './monitor-data';

export function MonitorStatus({ state, label, face, receiving }: {
  state: MonitorState;
  label?: string;
  face?: boolean;
  receiving?: boolean;
}) {
  return <span className="monitor-status" data-state={state}
    data-receiving={state === 'running' && receiving || undefined}
    title={state === 'running' && receiving ? '已收到 Agent 输出' : undefined}>
    {face || state === 'running' ? <AgentMood state={state} companion /> : <span aria-hidden="true" />}{label ?? monitorStatus[state]}
  </span>;
}
