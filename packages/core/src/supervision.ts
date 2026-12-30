import { DEFAULT_AGENT_PROFILES } from './agents.js';
import type { DagAmendment, OrchestratorEvent, ProjectState, RunFacts } from './types.js';

export type SupervisorActor = 'user' | 'pm';
/** `dispatch_node` publishes a start intent for one ready node. It never edits the
 * task graph, so it keeps the graph version where it is. */
export type SupervisorCommandKind = 'hold' | 'release' | 'complete' | 'amend' | 'rescue' | 'extend' | 'confirm' | 'dispatch_node';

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
      /** Explicit user-selected browser matrix amendment; never implies a reset or pass. */
      browserScope?:import('./browser-scope.js').BrowserScopeProof;
      positions?:Record<string,{x:number;y:number}>;
      changes?:DagAmendment[]; holds?:Record<string,string|null>; rescueNodeId?:string;
      /** Failed terminal nodes may carry an atomic reset with a graph amendment.
       * This is deliberately separate from ordinary amendments so replay can
       * prove the retry was authorized and never unlock an active node. */
      retryNodeIds?:string[];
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

/**
 * A failed attempt is amendable only before it has produced any accepted or
 * recovery evidence.  This narrow predicate is used by the PM's atomic
 * amend-and-retry path; active, completed, interrupted, or published nodes
 * remain locked by `supervisorNodeLocked`.
 *
 * `allowRecovery` widens only the recovery-snapshot exclusion, and only for
 * callers that hand the retry back to the host's own workspace check: a failed
 * attempt may have saved a recovery snapshot before the scope check rejected
 * it, and such a node is still retryable once the host re-verifies the
 * worktree.  Amend and replay paths keep the strict default, because there a
 * recovery snapshot means the attempt already produced evidence that must not
 * be silently re-planned.
 */
// These strings are projected by the runner from a failure envelope, not arbitrary agent output.
const providerLabels=new Set([...DEFAULT_AGENT_PROFILES.map(p=>p.label),'CodeBuddy','OpenCode','Qoder','Z Code','Gemini CLI','Qwen Code']);
const providerMessage = (reason:string|undefined, detail:string) => {
  if(!reason)return false;
  const split=reason.indexOf('：');
  return split>0 && providerLabels.has(reason.slice(0,split)) && reason.slice(split+1)===detail;
};
export const rateLimitedFailure=(reason:string|undefined)=>!!reason && (
  /^(?:模型接口返回 )?HTTP 429\b/i.test(reason) ||
  providerMessage(reason,'服务端限制了本次请求，请稍后再试；这不一定是余额不足。'));
export const transientProviderFailure=(reason:string|undefined)=>!!reason && (
  /^(?:模型接口返回 )?HTTP (?:408|502|503|504)\b/i.test(reason) ||
  /^模型服务返回 HTTP (?:408|504) 超时$/.test(reason) ||
  /^(?:连接被重置|连接超时)[。！.!]?$/.test(reason) ||
  /^(?:(?:Error: )?(?:connect |read |write )?)?(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT)|socket hang up)\b/i.test(reason) ||
  providerMessage(reason,'无法连通模型服务或连接超时，请检查网络和代理。') ||
  providerMessage(reason,'模型服务暂不可用，请稍后再试。'));
export function supervisorAccountBlock(reason:string|undefined):'quota'|'auth'|undefined {
  if(!reason)return;
  if(providerMessage(reason,'服务端报告余额或额度不足，请检查当前账号的用量。') ||
    /^(?:模型接口返回 )?HTTP 402\b/i.test(reason) ||
    /^turn 状态 (?:failed|incomplete)；用量额度已用尽（codexErrorInfo 额度类）$/u.test(reason))return 'quota';
  if(/^(?:模型接口返回 )?HTTP (?:401|403)\b/i.test(reason) ||
    providerMessage(reason,'身份验证未通过。请检查此客户端的登录或凭据，再点「测试调用」。') ||
    providerMessage(reason,'当前账号没有所需权限，请检查模型访问权限。') ||
    reason==='CodeBuddy：登录已失效或尚未登录。请在本机终端运行 codebuddy，输入 /login；完成后再点「测试调用」。')return 'auth';
}

// Publication rejected the diff after the worker saved all declared evidence.
// Never infer permission to widen the write scope from a worker's error.
export function scopeRepairCandidate(run:RunFacts,id:string):boolean {
  const n=run.nodes[id], r=n?.recovery;
  if(!n?.failureReason?.startsWith('节点产物保存失败：节点改动超出声明的文件范围：') ||
     n.type!=='implement'||!n.startedAt||n.dispatch?.at!==n.startedAt||!n.finishedAt||
     !retryableFailedNode(run,id,{allowRecovery:true})||!n.files?.length||
     r?.storage!=='evidence'||r.recoveryMissing?.length!==0||r.removed?.length||
     !r.files.length||r.fileCount!==r.files.length||n.deliverables?.length!==r.files.length)return false;
  const paths=new Set(r.files.map(f=>f.path));
  return paths.size===r.files.length && n.deliverables.every(d=>d.kind!=='remove'&&paths.has(d.path));
}

/** Only a partial snapshot of this attempt's declared files is eligible.
 * The server also verifies the immutable Git publication and worktree before reset. */
export function partialDeliveryFailure(run:RunFacts,id:string):boolean {
  const n=run.nodes[id];
  if(scopeRepairCandidate(run,id))return true;
  // Older Windows builds classified an already-returned OpenCode turn as inactivity.
  // This only identifies a candidate; the server still compares every saved/missing artifact.
  const oldIdle = /^Agent 连续 [1-9][0-9]{0,7} 秒无可观察进展$/.test(n?.failureReason ?? '') &&
    n?.nativeSessionAgentId === 'opencode' && /^ses_[a-zA-Z0-9_-]{1,230}$/.test(n.nativeSessionId ?? '') &&
    n.dispatch?.agentId === 'opencode' && n.nativeDispatch?.agentId === 'opencode' && !!n.dispatch.requestedModel &&
    n.nativeDispatch.model === n.dispatch.requestedModel && !n.publication && !n.publishedCommit && Array.isArray(n.recovery?.recoveryMissing);
  const notStarted=n?.failureReason==='调用不在本次运行的模型许可内，未启动客户端。' &&
    n.dispatch?.agentId==='codex' && n.agentId==='opencode' && !n.publication && !n.publishedCommit && Array.isArray(n.recovery?.recoveryMissing);
  if(!n || n.type!=='implement' || !n.dispatch || n.dispatch.at!==n.startedAt ||
     (!n.failureReason?.startsWith('节点产物保存失败：未找到已写入的交付文件。') && !rateLimitedFailure(n.failureReason) && !transientProviderFailure(n.failureReason) && !oldIdle && !notStarted) ||
     !n.recovery?.files.length || !n.finishedAt || n.recovery.storage!=='evidence')return false;
  const expected=new Set(n.deliverables?.filter(d=>d.kind!=='remove').map(d=>d.path));
  return (notStarted || oldIdle || rateLimitedFailure(n.failureReason) || transientProviderFailure(n.failureReason) || n.recovery.files.length<expected.size) && n.recovery.files.every(f=>expected.has(f.path));
}

export function retryableFailedNode(run: RunFacts, nodeId: string, options?: { allowRecovery?: boolean }): boolean {
  const n = run.nodes[nodeId];
  return !!n && !!n.failureReason && !!n.finishedAt &&
    !(n.startedAt && !n.finishedAt) &&
    !n.publication && !n.publishedCommit && !n.delivery && (options?.allowRecovery === true || !n.recovery) &&
    !n.mergeReceipt && !(n.artifactBytes ?? 0) && !n.artifactFiles?.length &&
    !archivedSupervisorNode(run, nodeId);
}

/** Only an inherited version mismatch, never an arbitrary Git conflict. */
export function staleMergeSource(run:RunFacts,failedId:string):string|undefined {
  const failed=run.nodes[failedId];
  if(!run.supervisor || !failed || failed.dispatch || failed.startedAt!==failed.finishedAt || failed.recovery || failed.publishedCommit ||
     failed.publication || failed.delivery || failed.type!=='implement')return;
  const id=/^工作区准备失败：无法将上游节点「([^」]+)」与「[^」]+」汇合：Git 合并冲突文件：/.exec(failed.failureReason??'')?.[1];
  if(!id || !Object.hasOwn(run.nodes,id))return;
  const upstream=(root:string)=>{
    const seen=new Set<string>(),queue=[root];
    for(const key of queue)for(const d of run.nodes[key]?.dependsOn??[])if(!seen.has(d)){seen.add(d);queue.push(d);}
    return seen;
  };
  const source=run.nodes[id]!;
  if(!upstream(failedId).has(id)||source.type!=='implement'||!source.finishedAt||source.failureReason||
     !source.publishedCommit||source.handoff?.observed.publishedCommit!==source.publishedCommit)return;
  const parents=upstream(id);
  if(source.handoff.consumedInputs.some(i=>parents.has(i.nodeId)&&i.commit&&run.nodes[i.nodeId]?.publishedCommit &&
      run.nodes[i.nodeId]?.finishedAt&&!run.nodes[i.nodeId]?.failureReason&&run.nodes[i.nodeId]?.publishedCommit!==i.commit))return id;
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
