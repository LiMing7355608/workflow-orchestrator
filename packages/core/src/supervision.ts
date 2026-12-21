import type { DagAmendment, OrchestratorEvent, ProjectState, RunFacts } from './types.js';

export type SupervisorActor = 'user' | 'pm';
export type SupervisorCommandKind = 'hold' | 'release' | 'complete' | 'amend' | 'rescue' | 'extend' | 'confirm';

export interface SupervisorReceipt {
  actor: SupervisorActor;
  requestId: string;
  /** Compare at the service boundary; not part of public views. */
  fingerprint: string;
  kind: SupervisorCommandKind;
  graphVersion: number;
  deliveryVersion: number;
  at: string;
  reason?: string;
  nodeIds: string[];
}

export interface SupervisorDelivery {
  version: number;
  graphVersion: number;
  at: string;
  /** Immutable membership of the completed graph at the time of settlement. */
  nodeIds: string[];
  outputs: Array<{nodeId: string; revision?: string; commit?: string}>;
  approvalIds: string[];
}

export interface SupervisorFacts {
  enabled: true;
  /** Immutable provider identity, not a URL, credential or client configuration. */
  pmService?: string;
  reviewService?: string;
  graphVersion: number;
  deliveryVersion: number;
  awaitingConfirmation: boolean;
  /** A request and its effect are a single journal line, including after replay. */
  receipts: SupervisorReceipt[];
  holds: Record<string, string>;
  rescueUsed: Record<string, boolean>;
  deliveries: SupervisorDelivery[];
}

export type SupervisorEvent =
  | { type:'supervisor.delivery.ready'; runId:string; at:string; graphVersion:number; deliveryVersion:number }
  | { type:'supervisor.command'; runId:string; at:string; expectedGraphVersion:number; receipt:SupervisorReceipt;
      preserveHolds?:boolean;
      positions?:Record<string,{x:number;y:number}>;
      changes?:DagAmendment[]; holds?:Record<string,string|null>; rescueNodeId?:string;
      rescueUpdate?:{instructions?:string;agentId?:string;modelSlot?:string} }
  | { type:'attempt.instruction'; runId:string; at:string; nodeId:string; attemptId:string; requestId:string;
      actor:'user'|'supervisor'; status:'pending'|'acknowledged'|'unconfirmed'|'unsupported'|'expired'; fingerprint:string };

export function newSupervisorFacts(): SupervisorFacts {
  return {enabled:true, graphVersion:1, deliveryVersion:1, awaitingConfirmation:false,
    receipts:[], holds:{}, rescueUsed:{}, deliveries:[]};
}

export function supervisorReceipt(run: RunFacts, actor: SupervisorActor, requestId: string): SupervisorReceipt | undefined {
  return run.supervisor?.receipts.find(r => r.actor === actor && r.requestId === requestId);
}

export function archivedSupervisorNode(run: RunFacts, nodeId: string): boolean {
  // Each version contains the cumulative graph. No need to scan every historical delivery.
  return run.supervisor?.deliveries.at(-1)?.nodeIds.includes(nodeId) ?? false;
}

export function supervisorNodeLocked(run: RunFacts, nodeId: string): boolean {
  if (!Object.hasOwn(run.nodes, nodeId)) return false;
  const n = run.nodes[nodeId]!;
  if (n.controlEpoch && n.evidenceStale && !n.startedAt && !n.finishedAt && !n.failureReason && !n.publication &&
      !n.delivery && !archivedSupervisorNode(run,nodeId))return false;
  return !!(n.startedAt || n.finishedAt || n.interruptedAt || n.attempts || n.verdict || n.failureReason ||
    n.publication || n.publishedCommit || n.delivery || n.recovery || n.verifiedInputs || n.mergeReceipt ||
    n.everStarted || archivedSupervisorNode(run, nodeId));
}

export function isHeld(run: RunFacts, nodeId: string): boolean {
  return !!run.nodes[nodeId]?.controlHold || (!!run.supervisor && Object.hasOwn(run.supervisor.holds, nodeId));
}

export function snapshotDelivery(run: RunFacts, at: string, approvals: ProjectState['approvals']): SupervisorDelivery {
  const s = run.supervisor!;
  return {version:s.deliveryVersion, graphVersion:s.graphVersion, at, nodeIds:[...run.nodeOrder],
    outputs:run.nodeOrder.flatMap(nodeId => {
      const n = run.nodes[nodeId];
      const revision = n?.delivery?.revision;
      const commit = n?.mergeReceipt?.commit ?? n?.delivery?.archive?.commit ?? n?.publishedCommit;
      return revision || commit ? [{nodeId, ...(revision && {revision}), ...(commit && {commit})}] : [];
    }),
    approvalIds:approvals.filter(a => a.runId === run.id && a.status === 'approved' && !a.supersededAt).map(a => a.id)};
}

export function supervisorPhaseBlock(run: RunFacts, nodeId: string): string | undefined {
  if(run.nodes[nodeId]?.controlHold)return '该节点已暂缓：'+run.nodes[nodeId]!.controlHold;
  if (!run.supervisor) return;
  if (!run.frozenAt) return '请先确认计划并开工。';
  if (run.pausedAt) return '运行已暂停。';
  if (run.completedAt) return '本轮已经确认完成。';
  if (run.supervisor.awaitingConfirmation || archivedSupervisorNode(run, nodeId)) return '该版本已交付，不能修改历史节点。';
  if (isHeld(run, nodeId)) return '该节点已暂缓：' + run.supervisor.holds[nodeId];
}

export type SupervisorCommandEvent = Extract<OrchestratorEvent, {type:'supervisor.command'}>;
