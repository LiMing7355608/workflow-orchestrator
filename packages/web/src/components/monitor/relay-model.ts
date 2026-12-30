import { cliProcessStatusText } from '../../../../core/src/execution';
import type { AgentInterval } from '../../types/operations';
import type { MonitorTask, MonitorState } from './monitor-data';

export type ReturnEvidence = 'result' | 'failure' | 'progress';
export interface RelayEvidence { sent:boolean; returned?:ReturnEvidence; at?:string }

/** A complete graph node is not necessarily a model reply: users and the PM can
 * mark it complete/skip it. Only an actual call or an explicitly agent-authored
 * completion is a return; queued/skipped calls don't imply dispatch. */
const processOnly = new Set<string>(Object.values(cliProcessStatusText));
export function intervalEvidence(call?: AgentInterval): RelayEvidence {
  if (!call || call.skipped || call.queue) return { sent: false };
  return {
    sent: true, at:call.finishedAt??call.observedAt??call.startedAt,
    returned: call.status === 'completed' ? 'result' : call.status === 'failed' ? 'failure' :
      call.status === 'running' && call.progress?.trim() && !processOnly.has(call.progress.trim()) ? 'progress' : undefined,
  };
}
export function taskEvidence(task: MonitorTask, runId: string, calls: readonly AgentInterval[]): RelayEvidence {
  const n = task.node;
  // The node can be reviewed successfully by an external executor after an
  // actual failed CLI call. Never draw the earlier CLI attempt as that return.
  if (!n || !task.agentId || n.externalReview) return { sent: false };
  if (!n.startedAt && ['pending','ready','retry'].includes(n.status)) return {sent:false};
  const dispatched = n.dispatch?.agentId === task.agentId && !!n.startedAt && n.dispatch.at === n.startedAt;
  const floor = Math.max(Date.parse(n.startedAt ?? '') || 0, dispatched ? Date.parse(n.dispatch!.at) || 0 : 0);
  const attempt = calls.filter(c => c.runId === runId && c.nodeId === n.id && c.agentId === task.agentId &&
    c.role === n.type && Date.parse(c.startedAt) >= floor && !c.skipped && (!n.interruptedAt || c.status !== 'running'));
  const latest = attempt.reduce<AgentInterval | undefined>((best, call) =>
    !best || Date.parse(call.startedAt) > Date.parse(best.startedAt) ? call : best, undefined);
  const e = intervalEvidence(latest);
  return { sent: !!dispatched || e.sent, at:e.at??n.completion?.at, returned: e.returned ??
    (n.completion?.actor === 'agent' && n.completion.mode === 'agent' ? 'result' : undefined) };
}
/** Distinguish concurrent observed calls from assigned or dependency-ready work.
 * Every member must match the active attempt and a real, unqueued call. */
export function concurrentTasks(tasks: readonly MonitorTask[], runId:string, calls:readonly AgentInterval[]) {
  const latest=new Map<string,AgentInterval>();
  for(const call of calls){
    if(call.runId!==runId||!call.nodeId||call.skipped)continue;
    const key=JSON.stringify([call.nodeId,call.agentId,call.role]);
    const prev=latest.get(key);
    if(!prev||Date.parse(call.startedAt)>Date.parse(prev.startedAt))latest.set(key,call);
  }
  return tasks.filter(t=>{
    if(t.state!=='running'||!t.node?.startedAt||t.node.interruptedAt)return false;
    const c=latest.get(JSON.stringify([t.id,t.agentId,t.node.type]));
    return c?.status==='running'&&!c.queue&&Date.parse(c.startedAt)>=Date.parse(t.node.startedAt);
  });
}
export interface RelayJob {
  id: string; title: string; state: MonitorState; label: string; owner?: string;
  evidence: RelayEvidence; onOpen: () => void; detail?: string;
}
export const returnLabels: Record<ReturnEvidence, string> = { result:'结果已回传', failure:'失败回执', progress:'进度回传' };
export const priority: Record<MonitorState, number> = {running:0, failed:1, interrupted:2, pending:3, waiting:4, completed:5};
export function leadJob(jobs: readonly RelayJob[], previous?: string) {
  const current = jobs.find(j => j.id === previous);
  // Don't wander between equally active jobs when a metric refreshes.
  if (current?.state === 'running') return current;
  return jobs.reduce<RelayJob | undefined>((lead,j) => !lead || priority[j.state] < priority[lead.state] ? j : lead, undefined);
}
/** Choose one contiguous 3/4-member window (never clone the ends, even for
 * one member). Center the handoff when there are further members to its right. */
export function relayWindow<T>(pool: readonly T[], index: number, limit: number) {
  const from = Math.max(0, Math.min(index - 1, pool.length - limit));
  return { from, seats: pool.slice(from, from + limit) };
}
