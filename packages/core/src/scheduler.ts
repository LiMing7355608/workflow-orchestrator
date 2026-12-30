import { deriveNodeStatusFor } from './derive.js';
import { selectCompatibleBatch, writeScopeConflict } from './write-scope.js';
import { isHeld, supervisorNodeLocked, snapshotDelivery } from './supervision.js';
import type { ColdReviewPause, NodeFacts, RunFacts, OrchestratorEvent, ProjectState, PublishedInput } from './types.js';

/** 默认并发上限。真实值由配置控制，避免一次拉起太多 Agent 进程。 */
export const DEFAULT_CONCURRENCY = 3;

/** Conservative comparison of the declared scope of two implementation nodes. */
export function filesConflict(left: string[], right: string[]): boolean {
  return writeScopeConflict({ id: 'left', type: 'implement', files: left },
    { id: 'right', type: 'implement', files: right });
}

/** A PM assertion cannot create implementation, review, approval or merge evidence. */
export function canCompleteCoordinationTask(run: RunFacts, id: string): boolean {
  const node = Object.hasOwn(run.nodes, id) ? run.nodes[id] : undefined;
  if (!node || supervisorNodeLocked(run, id) || node.files.length || node.deliverables?.length || node.acceptance?.length) return false;
  const coordination = node.type === 'route' && node.action !== 'merge';
  const noOutputTask = node.type === 'implement' && !run.requireDeliverables && !run.artifactGate;
  if (!coordination && !noOutputTask) return false;
  const holds = { ...run.supervisor?.holds };
  delete holds[id];
  const input = run.supervisor ? { ...run, supervisor: { ...run.supervisor, holds } } : run;
  return deriveNodeStatusFor(input)(node) === 'ready';
}

/** 节点的依赖已就绪，且调度器可以自动派发。 */
export function readyNodes(run: RunFacts): NodeFacts[] {
  if(Object.values(run.nodes).some(n=>n.ownerReviewGate))return [];
  const status = deriveNodeStatusFor(run);
  return run.nodeOrder
    .map((id) => run.nodes[id])
    .filter((node): node is NodeFacts => Boolean(node))
    .filter((node) => !isHeld(run, node.id) && (!run.supervisor || node.action !== 'checkpoint') && status(node) === 'ready');
}

/**
 * 从就绪集合里挑出这一批可以并行执行的节点。
 *
 * 规则：按并发上限截断，且批内实现节点的独占文件范围必须互不相交。
 * 审查与审批节点没有文件范围，不参与冲突检查。
 */
export function pickBatch(
  run: RunFacts,
  concurrency: number = DEFAULT_CONCURRENCY,
  active: readonly NodeFacts[] = [],
): NodeFacts[] {
  return selectCompatibleBatch(readyNodes(run), active, concurrency);
}

/**
 * 审查被驳回的次数是否已经超限。
 * 超限后不再自动回退，而是升级到人工审批。
 */
export function shouldEscalate(node: NodeFacts): boolean {
  return node.attempts > node.maxAttempts;
}

/**
 * 一轮调度之后，是否应当宣告整次运行结束。
 * 判据是事实：所有节点都已完成，且没有节点还在跑。
 */
export function isRunSettled(run: RunFacts): boolean {
  const nodes = Object.values(run.nodes);
  if (nodes.length === 0) {
    return false;
  }
  const status = deriveNodeStatusFor(run);
  // Workflow progress is not a certification of a promised deliverable,
  // even on a malformed graph with no downstream merge gate.
  if(nodes.some(n=>missingManualDelivery(run,n)))return false;
  return nodes.every((node) => status(node) === 'completed');
}

/** A final acknowledgement is not resuming or executing work. A historical
 * shutdown pause can coexist with an already frozen, fully settled Git delivery.
 * This narrow exception is shared by the HTTP command and journal replay.
 * Physical archive/ref verification remains the host's responsibility. */
export function pausedFinalDeliveryReady(run:RunFacts, allApprovals:ProjectState['approvals']):boolean {
  const s=run.supervisor, delivered=s?.deliveries.at(-1), nodes=Object.values(run.nodes);
  if (!run.pausedAt || !run.frozenAt || run.completedAt || !s?.awaitingConfirmation || !delivered ||
      Object.keys(s.holds).length || !isRunSettled(run) ||
      delivered.graphVersion!==s.graphVersion || delivered.version!==s.deliveryVersion ||
      nodes.some(n=>!n.finishedAt||n.failureReason||n.evidenceStale||n.controlHold||n.interruptedAt))return false;
  const current=snapshotDelivery(run,delivered.at,allApprovals);
  const output=(d:typeof current)=>d.outputs.map(o=>[o.nodeId,o.revision??null,o.commit??null]);
  if(!nodes.length || delivered.nodeIds.length!==nodes.length || new Set(delivered.nodeIds).size!==nodes.length ||
    JSON.stringify(delivered.nodeIds)!==JSON.stringify(current.nodeIds) ||
    JSON.stringify(output(delivered))!==JSON.stringify(output(current)) ||
    JSON.stringify([...delivered.approvalIds].sort())!==JSON.stringify([...current.approvalIds].sort()))return false;
  const merge=nodes.filter(n=>n.action==='merge'&&n.mergeReceipt?.commit&&n.delivery?.archive)
    .sort((a,b)=>b.finishedAt!.localeCompare(a.finishedAt!))[0];
  const archive=merge?.delivery?.archive,oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if(!merge||!archive||merge.delivery?.storage!=='project'||!merge.delivery.revision||
      archive.algorithm!=='sha256'||archive.commit!==merge.mergeReceipt?.commit||!oid.test(archive.commit)||
      !/^[a-f0-9]{64}$/.test(archive.digest)||!Number.isSafeInteger(archive.bytes)||archive.bytes<22)return false;
  const currentApprovals=allApprovals.filter(a=>a.runId===run.id&&!a.supersededAt);
  if(allApprovals.some(a=>a.runId===run.id&&a.status==='pending'))return false;
  const inputKey=(list:readonly PublishedInput[]|undefined)=>JSON.stringify((list??[]).map(i=>[i.nodeId,i.commit]).sort((a,b)=>a[0]!.localeCompare(b[0]!)));
  const ancestors=(node:NodeFacts)=>{
    const seen=new Set<string>(),queue=[...node.dependsOn];
    while(queue.length){const id=queue.pop()!;if(seen.has(id))continue;seen.add(id);queue.push(...(run.nodes[id]?.dependsOn??[]));}
    return nodes.flatMap(n=>seen.has(n.id)&&n.type==='implement'&&n.publishedCommit?[{nodeId:n.id,commit:n.publishedCommit}]:[]);
  };
  for(const n of nodes){
    if(n.verifiedInputs?.some(i=>!oid.test(i.commit)||run.nodes[i.nodeId]?.publishedCommit!==i.commit) ||
      n.verifiedInputs && new Set(n.verifiedInputs.map(i=>i.nodeId)).size!==n.verifiedInputs.length)return false;
    if(n.type==='review'||n.type==='approval'){
      if(inputKey(n.verifiedInputs)!==inputKey(ancestors(n)))return false;
      if(n.type==='review'&&n.verdict!=='approved')return false;
      if(n.type==='approval'){
        const records=currentApprovals.filter(a=>a.nodeId===n.id&&a.status==='approved');
        if(records.length!==1||inputKey(records[0]?.verifiedInputs)!==inputKey(n.verifiedInputs))return false;
      }
    }
    if(n.externalReview && (n.externalReview.verdict!=='approved'||!oid.test(n.externalReview.reviewHead)||!n.verifiedInputs?.length))return false;
  }
  return true;
}

/** This exception never revives an ordinary user pause or unrelated ready work. */
export function coldReviewPauseTarget(run:RunFacts, approvals:ProjectState['approvals'], binding:ColdReviewPause):boolean {
  const s=run.supervisor,n=run.nodes[binding.reviewNodeId],pending=approvals.filter(a=>a.runId===run.id&&a.status==='pending');
  const a=pending[0],status=deriveNodeStatusFor(run);
  return Boolean(run.frozenAt&&!run.completedAt&&!run.externalRework&&s&&!s.awaitingConfirmation&&
    s.graphVersion===binding.graphVersion&&Object.keys(s.holds).length===0&&n&&n.type==='review'&&n.escalated&&
    !n.externalReview&&!n.controlHold&&n.verdict==='changes_requested'&&status(n)==='waiting_approval'&&
    pending.length===1&&a?.id===binding.approvalId&&a.nodeId===n.id&&a.reworkOnly&&
    Number.isFinite(Date.parse(binding.pausedAt))&&Date.parse(a.requestedAt)<=Date.parse(binding.pausedAt)&&
    !!a.verifiedInputs?.length&&a.verifiedInputs.every(v=>run.nodes[v.nodeId]?.publishedCommit===v.commit)&&
    Object.values(run.nodes).every(v=>v===n||(!v.controlHold&&!v.interruptedAt&&!v.publication&&
      ['completed','pending'].includes(status(v)))));
}
export function coldReviewPauseMatches(run:RunFacts, approvals:ProjectState['approvals'], binding:ColdReviewPause|undefined):boolean {
  const saved=run.coldReviewPause;
  return !!binding&&!!saved&&run.pausedAt===binding.pausedAt&&saved.pausedAt===binding.pausedAt&&
    saved.graphVersion===binding.graphVersion&&saved.approvalId===binding.approvalId&&saved.reviewNodeId===binding.reviewNodeId&&
    saved.reviewCallId===binding.reviewCallId&&coldReviewPauseTarget(run,approvals,binding);
}

/** 是否存在需要人工介入的节点（审批等待或审查超限升级）。 */
export function pendingHumanWork(run: RunFacts): NodeFacts[] {
  const status = deriveNodeStatusFor(run);
  return Object.values(run.nodes).filter(
    (node) => status(node) === 'waiting_approval',
  );
}


/** Preserve automatic legacy completion, but never let the supervisor or scheduler
 * supply the user's final signature. Bind settlement to the graph it observed. */
export function runSettlementEvent(run: RunFacts, at: string): OrchestratorEvent | undefined {
  if (run.completedAt || run.pausedAt || !isRunSettled(run)) return;
  const s = run.supervisor;
  if (!s) return {type:'run.completed', runId:run.id, at};
  if (!run.frozenAt || s.awaitingConfirmation || Object.keys(s.holds).length) return;
  return {type:'supervisor.delivery.ready', runId:run.id, at,
    graphVersion:s.graphVersion, deliveryVersion:s.deliveryVersion};
}

export function missingManualDelivery(run:RunFacts,n:NodeFacts){
  return n.type==='implement' && n.completion && n.completion.mode!=='agent' &&
    (n.deliverables?.length || run.requireDeliverables || run.artifactGate) && !n.publishedCommit;
}
