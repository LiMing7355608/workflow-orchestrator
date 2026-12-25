import { Activity, Check, CircleAlert, CircleDashed, Clock3, Pause } from 'lucide-react';
import { monitorStatus, type MonitorState } from './monitor-data';

const stateIcons = { running: Activity, completed: Check, failed: CircleAlert, pending: CircleDashed, waiting: Clock3, interrupted: Pause } as const;

export function MonitorStatus({ state, label, withIcon, receiving }: {
  state: MonitorState; label?: string; withIcon?: boolean; receiving?: boolean;
}) {
  const Icon = stateIcons[state];
  return <span className="monitor-status" data-state={state}
    data-receiving={state === 'running' && receiving || undefined}
    title={state === 'running' && receiving ? '已收到 Agent 输出' : undefined}>
    {withIcon || state === 'running' ? <Icon size={13} data-status-icon={state} aria-hidden="true" focusable="false" /> : <span aria-hidden="true" />}
    {label ?? monitorStatus[state]}
  </span>;
}
