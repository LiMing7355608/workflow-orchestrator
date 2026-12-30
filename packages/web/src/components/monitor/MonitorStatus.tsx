import { Check, CircleAlert, CircleDashed, Clock3, GitBranch, Pause } from 'lucide-react';
import { monitorStatus, monitorWaitKind, type MonitorState } from './monitor-data';

const stateIcons = { completed: Check, failed: CircleAlert, pending: CircleDashed, waiting: Clock3, interrupted: Pause } as const;

export function MonitorStatus({ state, label, withIcon, receiving, quietDependency }: {
  state: MonitorState; label?: string; withIcon?: boolean; receiving?: boolean; quietDependency?: boolean;
}) {
  const waitKind=monitorWaitKind(state,label);
  const quiet = quietDependency && waitKind === 'dependency';
  const Icon = state === 'running' ? null : waitKind==='dependency' ? GitBranch : stateIcons[state];
  return <span className="monitor-status" data-state={state} data-wait-kind={waitKind}
    data-quiet-dependency={quiet || undefined} data-receiving={state === 'running' && receiving || undefined}
    title={quiet ? label : state === 'running' && receiving ? '已收到 Agent 输出' : undefined}>
    {!Icon ? <svg width="14" height="14" viewBox="0 0 14 14" data-status-icon="running" aria-hidden="true" focusable="false">
      <circle data-live-ring="" cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.1" />
      <circle cx="7" cy="7" r="2.3" fill="currentColor" />
    </svg> : withIcon || state==='waiting' || state==='pending' ? <Icon size={13} data-status-icon={waitKind==='dependency'?'waiting-dependency':state} aria-hidden="true" focusable="false" /> : <span aria-hidden="true" />}
    {quiet ? <span className="sr-only">{label}</span> : label ?? monitorStatus[state]}
  </span>;
}
