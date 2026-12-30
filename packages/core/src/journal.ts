import { browserScopeMatches } from './browser-scope.js';
import { addOptionalReReview,previewNodeControl,applyNodeControl, applyRework, nodeControlVersion, nodeControlReceipt, planMinimalRework } from './node-control.js';
import { archivedSupervisorNode, isHeld, scopeRepairCandidate, partialDeliveryFailure, retryableFailedNode, snapshotDelivery, supervisorNodeLocked, supervisorReceipt, type SupervisorCommandEvent } from './supervision.js';
import { freezeNodeHandoff } from './handoff.js';
import { grantedModel } from './model-grants.js';
import { canCompleteCoordinationTask, isRunSettled, pausedFinalDeliveryReady, coldReviewPauseTarget, coldReviewPauseMatches } from './scheduler.js';
import type {
  ApprovalStatus,
  ColdReviewPause, ReviewDecisionReceipt,
  DagAmendment,
  OrchestratorEvent,
  ProjectState,
  RunFacts,
} from './types.js';

function validColdDecision(state:ProjectState,run:RunFacts,event:{ at:string },binding:ColdReviewPause|undefined,
    receipt:ReviewDecisionReceipt|undefined,action:'rework'|'recheck',nodeId:string,approvalId:string|undefined,targets:string[]):boolean {
  return coldReviewPauseMatches(run,state.approvals,binding)&&binding!.reviewNodeId===nodeId&&binding!.approvalId===approvalId&&
    receipt?.phase==='decided'&&receipt.action===action&&!!receipt.pmCallId&&!!receipt.requestId&&!receipt.hostReason&&
    receipt.reviewNodeId===nodeId&&receipt.reviewCallId===binding!.reviewCallId&&
    receipt.coldPause?.pausedAt===binding!.pausedAt&&receipt.coldPause.approvalId===binding!.approvalId&&
    receipt.coldPause.graphVersion===binding!.graphVersion&&Date.parse(event.at)>=Date.parse(binding!.pausedAt)&&
    JSON.stringify(receipt.targets)===JSON.stringify(targets);
}

export function emptyState(): ProjectState {
  return { runs: {}, approvals: [] };
}

/** 浅拷贝一层 run 再改，保证 reduce 是纯函数。 */
function withRun(
  state: ProjectState,
  runId: string,
  mutate: (run: RunFacts) => void,
): ProjectState {
  const run = state.runs[runId];
  if (!run) {
    return state;
  }
  const next: RunFacts = { ...run, nodes: { ...run.nodes } };
  mutate(next);
  return { ...state, runs: { ...state.runs, [runId]: next } };
}

/**
 * 读出运行的目标目录，旧日志缺字段时压成空串。
 *
 * `workspaceRoot` 是后加的事实字段：早期 journal 里的 `run.created` 没有它，
 * 从磁盘解析出来是 `undefined`，而类型声明说是 `string`——不在这里收敛，
 * 那个 undefined 会一路漂到 `resolve()` 与缓存键上，表现为「历史运行一继续
 * 就崩」。空串是刻意选的哨兵值：它不可能是合法路径，读取侧（服务端的工作区
 * 分派）据此回落到默认根目录。
 */
function workspaceRootOf(run: RunFacts): string {
  return typeof run.workspaceRoot === 'string' ? run.workspaceRoot : '';
}

function withNode(
  state: ProjectState,
  runId: string,
  nodeId: string,
  mutate: (node: RunFacts['nodes'][string]) => void,
): ProjectState {
  if (state.runs[runId]?.supervisor && archivedSupervisorNode(state.runs[runId]!,nodeId)) return state;
  return withRun(state, runId, (run) => {
    const node = run.nodes[nodeId];
    if (!node) {
      return;
    }
    const next = { ...node };
    mutate(next);
    run.nodes[nodeId] = next;
  });
}

/** 找到某个节点的全部下游（传递闭包）。 */
export function downstreamIds(run: RunFacts, nodeId: string): string[] {
  const seen = new Set<string>();
  const queue = [nodeId];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    for (const id of run.nodeOrder) {
      const node = run.nodes[id];
      if (!node || seen.has(id)) {
        continue;
      }
      if (node.dependsOn.includes(current)) {
        seen.add(id);
        queue.push(id);
      }
    }
  }
  return [...seen];
}

/**
 * 退回重做：重置目标节点，并把已跑完的下游一并作废。
 *
 * 这一步是「回退不改变图结构」的关键——边集永远不动，
 * 只有事实被清空重新累积，因此 DAG 始终保持无环。
 */
function resetNode(run: RunFacts, nodeId: string, retryDelivery = false): string[] {
  const affected = [nodeId, ...downstreamIds(run, nodeId)].filter((id) => run.nodes[id]);
  for (const id of affected) {
    const node = run.nodes[id]!;
    run.nodes[id] = {
      ...node,
      externalImplementation:undefined, externalReview: undefined, completion: undefined, evidenceStale: undefined, controlHold: undefined,
      startedAt: undefined,
      finishedAt: undefined,
      verdict: undefined,
      failureReason: undefined,
      interruptedAt: undefined,
      escalated: undefined,
      handoff: undefined,
      dispatch: undefined,
      verification: undefined,
      artifactBytes: undefined,
      artifactFiles: undefined,
      delivery: undefined,
      // A recovery snapshot is attempt-scoped evidence.  Keeping it across a
      // confirmed reset leaves the node permanently classified as having
      // pending artifacts, so the next supervised rescue is rejected even
      // after the workspace cleanup succeeded.
      recovery: undefined,
      publishedCommit: undefined,
      publication: undefined,
      verifiedInputs: undefined,
      mergedBranch: retryDelivery && id === nodeId ? node.mergedBranch : undefined,
      mergeReceipt: retryDelivery && id === nodeId ? node.mergeReceipt : undefined,
      // A never-started downstream review has no verdict or round to invalidate.
      // Do not materialize a zero counter when simulating/resetting its dependency.
      ...(node.type==='review' && (node.reviewRounds!==undefined || node.attempts>0) && {reviewRounds:node.reviewRounds ?? node.attempts}),
      attempts: node.attempts + Number(id === nodeId),
    };
  }
  run.completedAt = undefined;
  return affected;
}

// A scoped repair may retain previously accepted siblings only when a
// pending review already covers this root in the current targeted rework.
export function scopeRepairAllowed(run:RunFacts,id:string):boolean {
  if(!scopeRepairCandidate(run,id)||isHeld(run,id))return false;
  const downstream=downstreamIds(run,id);
  const covered=downstream.some(d=>{
    const gate=run.nodes[d]!;
    return gate.type==='review' && gate.evidenceStale?.nodeIds.includes(id) && !supervisorNodeLocked(run,d);
  });
  return downstream.every(d=>{
    const n=run.nodes[d]!;
    return !supervisorNodeLocked(run,d) || (covered && n.type==='implement' && !!n.finishedAt &&
      !n.failureReason && !n.escalated && !n.interruptedAt && !archivedSupervisorNode(run,d));
  });
}

function resetNodeState(state: ProjectState, runId: string, nodeId: string, retryDelivery = false): ProjectState {
  const original = state.runs[runId];
  if (original?.supervisor && (original.completedAt || original.supervisor.awaitingConfirmation || archivedSupervisorNode(original,nodeId))) return state;
  let affected: string[] = [];
  const next = withRun(state, runId, (run) => {
    affected = resetNode(run, nodeId, retryDelivery);
  });
  return {
    ...next,
    approvals: next.approvals.map((record) =>
      record.runId === runId && record.status === 'pending' && affected.includes(record.nodeId)
        ? { ...record, status: 'superseded' }
        : record,
    ),
  };
}

/**
 * 把一次 `dag.amended` 的改动落到节点事实上。
 *
 * 这里刻意只认白名单字段（agentId / title / description / files / maxAttempts）：
 * 事件里的 `node` 是服务端算出来的新事实，但投影层不为它背书——一个越权的
 * 生产者也改不动 type 与执行事实（startedAt / attempts / verdict）。
 * dependsOn 只有在字段清单明确记录了这次变更时才投影，避免旧事件/伪造事件
 * 夹带节点依赖。「谁能改什么」因此只有一处判据，而且是可重放的判据。
 *
 * 返回结构上的新数组/对象：reduce 是纯函数，就地改会让上一次投影出来的快照
 * 跟着一起变，界面回退时就再也看不到改动前的图了。
 */
function applyAmendments(run: RunFacts, amendments: DagAmendment[], supervised = false): void {
  for (const amendment of amendments) {
    if (amendment.kind === 'add-node') {
      const added = amendment.node;
      // 没有节点事实的 add-node 是无效记账：不猜它想加什么
      if (!added || run.nodes[amendment.nodeId]) {
        continue;
      }
      run.nodes[amendment.nodeId] = { ...added };
      // 追加到末尾而不是插到中间：nodeOrder 的既有前缀代表「已经发生过的顺序」，
      // 新加进来的节点在时间上本来就排在最后。
      run.nodeOrder = [...run.nodeOrder, amendment.nodeId];
      continue;
    }

    if (amendment.kind === 'remove-node') {
      if (!run.nodes[amendment.nodeId]) {
        continue;
      }
      delete run.nodes[amendment.nodeId];
      run.nodeOrder = run.nodeOrder.filter((id) => id !== amendment.nodeId);
      continue;
    }

    const current = run.nodes[amendment.nodeId];
    const updated = amendment.node;
    if (!current || !updated) {
      continue;
    }
    const dependsOnChanged = amendment.fields?.some(({ field }) => field === 'dependsOn') === true;
    run.nodes[amendment.nodeId] = {
      ...current,
      title: updated.title,
      description: updated.description,
      files: updated.files,
      ...(dependsOnChanged ? { dependsOn: [...updated.dependsOn] } : {}),
      // Old events recorded a requested contract change without applying it.
      // Replaying those requests now would rewrite already-approved work.
      ...(amendment.contractVersion === 1
        ? { deliverables: updated.deliverables, acceptance: updated.acceptance }
        : {}),
      ...(supervised && amendment.fields?.some(f=>f.field === 'modelSlot') ? {modelSlot:updated.modelSlot} : {}),
      agentId: updated.agentId,
      maxAttempts: updated.maxAttempts,
    };
  }
}

/** A durable command includes its complete accepted effect. Never persist an
 * idempotency marker separately from a graph edit/reset/confirmation. */
function applySupervisorCommand(state: ProjectState, e: SupervisorCommandEvent): ProjectState {
  const run = state.runs[e.runId];
  // Legacy runs can opt into *user* versioned graph edits without changing
  // scheduler mode, lifecycle or final-confirmation behavior.
  if(run && !run.supervisor && e.receipt?.actor==='user' && e.receipt.kind==='amend'){
    const fake={enabled:true as const,graphVersion:nodeControlVersion(run),deliveryVersion:1,awaitingConfirmation:false,receipts:[],holds:{},deliveries:[],rescueUsed:{}};
    const guarded={...state,runs:{...state.runs,[run.id]:{...run,supervisor:fake}}};
    const next=applySupervisorCommand(guarded,e);
    if(next===guarded)return state;
    const updated={...next.runs[run.id]!};delete updated.supervisor;
    updated.controlVersion=e.receipt.graphVersion;updated.controlReceipts=[...(run.controlReceipts??[]),e.receipt];
    return {...next,runs:{...next.runs,[run.id]:updated}};
  }
  const s = run?.supervisor;
  const r = e.receipt;
  const pausedReceipt = !!run && r?.kind==='confirm' && r.actor==='user' && pausedFinalDeliveryReady(run,state.approvals);
  // A paused browser-scope change is a narrow user contract revision,
  // never an implicit unpause or retry. The full proof, old failure,
  // exact contract and unstarted downstream are checked again below.
  const pausedBrowserScope = !!run?.pausedAt && r?.kind==='amend' && r.actor==='user' &&
      e.browserScope?.pausedAt===run.pausedAt && Number.isFinite(Date.parse(e.at)) && Date.parse(e.at)>=Date.parse(run.pausedAt);
  if (!run || !s || !r || !run.frozenAt || (run.pausedAt && !pausedReceipt && !pausedBrowserScope) || run.completedAt ||
      !['user','pm'].includes(r.actor) || !r.requestId || !r.fingerprint || r.at !== e.at ||
      !Array.isArray(r.nodeIds) || nodeControlReceipt(run,r.actor,r.requestId) ||
      e.expectedGraphVersion !== s.graphVersion ||
      // A start request publishes intent only; it never rewrites the task graph,
      // so its receipt keeps the current graph version instead of bumping it.
      r.graphVersion !== s.graphVersion + (r.kind === 'dispatch_node' ? 0 : 1) ||
      r.deliveryVersion !== s.deliveryVersion + (r.kind === 'extend' ? 1 : 0)) return state;
  const u = e.rescueUpdate;
  if (u !== undefined && (r.kind !== 'rescue' || !u || typeof u !== 'object' || !Object.keys(u).length ||
      Object.entries(u).some(([k,v]) => !['instructions','agentId','modelSlot'].includes(k) ||
        typeof v !== 'string' || !v.trim() || v.length > (k === 'instructions' ? 8000 : 128)))) return state;
  const deliveryOp = r.kind === 'confirm' || r.kind === 'extend';
  if (s.awaitingConfirmation !== deliveryOp || (deliveryOp && (r.actor !== 'user' ||
      s.deliveries.at(-1)?.version !== s.deliveryVersion || !isRunSettled(run) ||
      state.approvals.some(a => a.runId === run.id && a.status === 'pending')))) return state;
  const entries = Object.entries(e.holds ?? {});
  const changes = e.changes ?? [];
  const onlyNodes = (ids:string[]) => ids.length === r.nodeIds.length && new Set(ids).size === ids.length &&
    ids.every(id => r.nodeIds.includes(id));
  const known = (id:string) => Object.hasOwn(run.nodes,id);
  if(e.preserveHolds!==undefined&&(r.actor!=='user'||r.kind!=='amend'||typeof e.preserveHolds!=='boolean'))return state;
  const positions=Object.entries(e.positions??{});
  const retryNodeIds=e.retryNodeIds??[];
  const retrySet=new Set(retryNodeIds);
  const browserScope=e.browserScope;
  if(browserScope && (r.kind!=='amend'||r.actor!=='user'||!e.preserveHolds||retryNodeIds.length||positions.length||
      changes.length!==1||entries.length||state.approvals.some(a=>a.runId===run.id&&a.status==='pending')||
      !browserScopeMatches(run,browserScope,changes[0]!)))return state;
  if(retryNodeIds.length!==retrySet.size || retryNodeIds.some(id=>!known(id)) ||
     (retryNodeIds.length && r.kind!=='amend'))return state;
  if(positions.length && (r.kind!=='amend'||positions.some(([id,p])=>!p || typeof p!=='object' ||
      ![p.x,p.y].every(v=>Number.isFinite(v)&&Math.abs(v)<=1_000_000) ||
      id in Object.prototype || (!known(id)&&!changes.some(c=>c.kind==='add-node'&&c.nodeId===id)) ||
      changes.some(c=>c.kind==='remove-node'&&c.nodeId===id))))return state;
  let next = state;
  switch (r.kind) {
    case 'hold':
    case 'release':
      if (!entries.length || changes.length || e.rescueNodeId || !onlyNodes(entries.map(([id]) => id)) ||
          entries.some(([id, reason]) => !known(id) || supervisorNodeLocked(run,id) ||
            (r.kind === 'hold' ? typeof reason !== 'string' || !reason.trim() : reason !== null || !Object.hasOwn(s.holds,id)))) return state;
      break;
    case 'complete': {
      const id = r.nodeIds[0];
      if (!id || !onlyNodes([id]) || !r.reason?.trim() || changes.length || entries.length || e.rescueNodeId ||
          !canCompleteCoordinationTask(run, id)) return state;
      next = withNode(state, run.id, id, node => { node.finishedAt = e.at; });
      break;
    }
    case 'amend':
    case 'extend':
      if (entries.length || e.rescueNodeId || (!changes.length&&!positions.length) ||
          new Set(changes.map(c=>c.nodeId)).size!==changes.length ||
          !onlyNodes([...new Set([...changes.map(c=>c.nodeId),...positions.map(([id])=>id)])]) ||
          changes.some(c => {
            if (c.kind === 'add-node') return known(c.nodeId) || c.nodeId in Object.prototype || c.node?.id !== c.nodeId ||
              !!(c.node.startedAt || c.node.finishedAt || c.node.publication || c.node.delivery || c.node.attempts ||
                 c.node.verdict || c.node.failureReason || c.node.mergeReceipt || c.node.publishedCommit ||
                 c.node.controlEpoch || c.node.controlHold || c.node.completion || c.node.lastControl || c.node.evidenceStale);
            if (r.kind === 'extend' || !known(c.nodeId) ||
                (supervisorNodeLocked(run,c.nodeId) &&
                 !(r.kind === 'amend' && (retrySet.has(c.nodeId) && retryableFailedNode(run,c.nodeId) || browserScope && c.nodeId===browserScope.nodeId)))) return true;
            if(c.kind==='remove-node')return run.nodeOrder.some(id=>run.nodes[id]!.dependsOn.includes(c.nodeId) &&
              !changes.some(d=>d.nodeId===id&&(d.kind==='remove-node'||(d.kind==='update-node'&&d.fields?.some(f=>f.field==='dependsOn')&&!d.node?.dependsOn.includes(c.nodeId)))));
            return c.kind !== 'update-node' || c.node?.id !== c.nodeId;
          }) || retryNodeIds.some(id=>!changes.some(c=>c.kind==='update-node'&&c.nodeId===id) ||
            !retryableFailedNode(run,id) || downstreamIds(run,id).some(d=>supervisorNodeLocked(run,d)))) return state;
      break;
    case 'rescue': {
      const id = e.rescueNodeId;
      const n = id && known(id) ? run.nodes[id] : undefined;
      if (!id || !n || !onlyNodes([id]) || changes.length || entries.length ||
          !n.failureReason || s.rescueUsed[id] || archivedSupervisorNode(run,id) ||
          n.delivery || (n.recovery && !partialDeliveryFailure(run,id)) || n.publication || n.publishedCommit || n.mergeReceipt ||
          (n.artifactBytes ?? 0) > 0 || n.artifactFiles?.length ||
          (scopeRepairCandidate(run,id) ? !scopeRepairAllowed(run,id) :
            downstreamIds(run,id).some(d => supervisorNodeLocked(run,d)))) return state;
      if (u) {
        if (n.type !== 'implement' && n.type !== 'review') return state;
        if (u.agentId || u.modelSlot) {
          const effective = {...n,agentId:u.agentId ?? n.agentId,modelSlot:u.modelSlot ?? n.modelSlot};
          if (run.modelGrants ? !grantedModel(run.modelGrants,effective) : u.modelSlot !== undefined) return state;
        }
      }
      if(scopeRepairCandidate(run,id)){
        const reason=r.reason || '修正写入范围';
        const plan=previewNodeControl(run,{kind:'reset_node',scope:'self',nodeId:id,reason});
        if(plan.active.length || state.approvals.some(a=>a.runId===run.id && !a.supersededAt &&
            (a.nodeId===id || plan.approvals.includes(a.nodeId))))return state;
        const changed={...run,nodes:{...run.nodes}};
        const approvals=applyRework(changed,state.approvals,plan,[id],e.at,reason);
        next={...state,runs:{...state.runs,[run.id]:changed},approvals};
      }else next = resetNodeState(state,run.id,id);
      if (u) next = withNode(next,run.id,id,node=>{
        const assignmentChanged = (u.agentId !== undefined && u.agentId !== node.agentId) ||
          (u.modelSlot !== undefined && u.modelSlot !== node.modelSlot);
        // Preserve the original task instead of replacing its acceptance contract.
        if (u.instructions) node.description += '\n\n补救补充要求：' + u.instructions.trim();
        if (u.agentId) node.agentId = u.agentId;
        if (u.modelSlot) node.modelSlot = u.modelSlot;
        if (assignmentChanged) {
          delete node.nativeSessionId; delete node.nativeSessionAgentId; delete node.lastResumeSessionId; delete node.nativeDispatch;
          node.sessionStartAttempt = node.attempts;
        }
      });
      break;
    }
    case 'confirm':
      if (entries.length || changes.length || e.rescueNodeId || r.nodeIds.length) return state;
      break;
    case 'dispatch_node': {
      // The host proved readiness when it accepted the command. The journal only
      // proves that the receipt it replays still has the shape of a start
      // request for one existing, unheld work node.
      const id = r.nodeIds[0];
      const n = id && known(id) ? run.nodes[id] : undefined;
      if (!id || !n || !onlyNodes([id]) || changes.length || entries.length || e.rescueNodeId ||
          !['implement','review'].includes(n.type) || isHeld(run, id)) return state;
      break;
    }
    default: return state;
  }
  // Apply the atomic retry reset before the final graph mutation so the
  // callback below receives the reset state (and cannot accidentally write
  // amendments onto a stale pre-reset clone).
  if(changes.length)for(const id of retryNodeIds)next=resetNodeState(next,run.id,id);
  return withRun(next, run.id, updated => {
    const holds = {...s.holds};
    for (const [id,reason] of entries) {
      if (reason === null) {
        delete holds[id];const n=updated.nodes[id];if(n?.controlHold)updated.nodes[id]={...n,controlHold:undefined};
      } else holds[id] = reason;
    }
    if (changes.length) {
      // A failed-node scope correction and its retry are one journal
      // transaction. The retry reset was applied immediately above.
      applyAmendments(updated,changes,true);
      updated.amendments = [...(updated.amendments ?? []), ...changes];
      // A validated edit releases only affected nodes, not unrelated holds.
      if(!e.preserveHolds)for(const c of changes) {
        delete holds[c.nodeId];const n=updated.nodes[c.nodeId];if(n?.controlHold)updated.nodes[c.nodeId]={...n,controlHold:undefined};
      }
    }
    if (positions.length || changes.some(c=>c.kind==='remove-node')){
      const layout={...run.canvasPositions,...e.positions};
      for(const c of changes)if(c.kind==='remove-node')delete layout[c.nodeId];
      updated.canvasPositions=layout;
    }
    if (r.kind === 'complete') delete holds[r.nodeIds[0]!];
    if (r.kind === 'confirm') {updated.completedAt = e.at; delete updated.pausedAt;}
    updated.supervisor = {...s, holds, receipts:[...s.receipts,r],
      graphVersion:r.graphVersion, deliveryVersion:r.deliveryVersion,
      awaitingConfirmation:false,
      rescueUsed:e.rescueNodeId ? {...s.rescueUsed,[e.rescueNodeId]:true} : s.rescueUsed};
  });
}

function recordRework(run:RunFacts,source:'review'|'approval'|'integration',id:string,at:string,ids:string[]){
  const version=nodeControlVersion(run)+1;
  run.controlVersion=version;
  if(run.supervisor)run.supervisor={...run.supervisor,graphVersion:version};
  run.reworkBoundaries=[...(run.reworkBoundaries??[]),{source,id,at,nodeIds:[...new Set(ids)]}];
}

/**
 * 事件的唯一投影入口。所有状态变化都必须经过这里，
 * 时间戳一律来自事件自身的 `at`，投影过程不生成任何新时间。
 */
export function reduce(
  state: ProjectState,
  event: OrchestratorEvent,
): ProjectState {
  const locked=state.runs[event.runId];
  if(locked&&Object.values(locked.nodes).some(n=>n.ownerReviewGate)){
    // Freeze dispatch and edits, not settling sibling workers or their real usage/audit.
    // This check applies on replay too: a PM already mid-turn cannot win a late write.
    if(['node.reset','node.controlled','node.started','dag.amended','supervisor.command','run.completed',
       'supervisor.delivery.ready','run.resumed','review.external','external.rework_opened'].includes(event.type))return state;
    if(event.type==='approval.decided'&&!event.ownerChoice)return state;
    if(event.type==='review.verdict'&&(event.minimalRework||event.rework?.nodeId))return state;
    if('nodeId' in event&&event.nodeId&&locked.nodes[event.nodeId]?.ownerReviewGate&&
       ['node.completed','node.failed','node.interrupted','review.escalated'].includes(event.type))return state;
  }
  // New worker events carry the epoch captured before dispatch. Old logs
  // have no control epochs and replay unchanged. A delayed final after a
  // manual edit cannot certify that edit or a newer attempt.
  if('nodeId' in event && typeof event.nodeId==='string'){
    const n=state.runs[event.runId]?.nodes[event.nodeId];
    const worker=/^(?:node[.](?:started|completed|failed|published|publication[.]prepared|merged|artifact|recovery[.]saved|resumed_session)|review[.](?:verdict|escalated)|agent[.]session)$/.test(event.type);
    if(n?.controlEpoch && worker && (!('controlEpoch' in event)||event.controlEpoch!==n.controlEpoch))return state;
    if(n?.controlEpoch && event.type==='node.interrupted' && !n.startedAt)return state;
  }
  switch (event.type) {
    case 'node.controlled':return applyNodeControl(state,event);
    case 'monitor.calls_hidden': return withRun(state,event.runId,r=>{r.monitorHiddenCallIds=[...new Set([...(r.monitorHiddenCallIds??[]),...event.callIds])];});
    case 'external.rework_opened': {
      const old=state.runs[event.runId], p=event.plan, a=old?.nodes[p.reviewId]?.externalReview;
      if(!old?.supervisor || old.externalRework || old.pausedAt || old.completedAt || old.supervisor.awaitingConfirmation ||
         !a || a.receiptId!==p.priorReceipt || a.reviewHead!==p.previousHead || a.verdict!=='changes_requested' ||
         p.targets.some(t=>old.nodes[t.id]?.publishedCommit!==t.priorCommit || old.nodes[t.id]?.failureReason)) return state;
      const roots=p.targets.map(t=>t.id), scope=planMinimalRework(old,p.reviewId,roots,'self');
      if(!scope || scope.active.length)return state;
      const run={...old,nodes:{...old.nodes},externalRework:p};
      const approvals=applyRework(run,state.approvals,scope,roots,event.at,'外部具名复验发现阻断；按原范围修订并重新审查');
      return {...state,runs:{...state.runs,[run.id]:run},approvals};
    }
    case 'review.external': {
      const r=state.runs[event.runId], n=r?.nodes[event.nodeId];
      const repaired=!!(r?.externalRework && r.externalRework.reviewId===event.nodeId && r.externalRework.at===event.failedAt && !n?.startedAt &&
        r.externalRework.targets.every(t=>r.nodes[t.id]?.externalImplementation?.bundleId===r.externalRework!.bundleId&&!!r.nodes[t.id]?.publishedCommit&&!r.nodes[t.id]?.failureReason));
      const required=r?Object.values(r.nodes).filter(x=>x.type==='implement'):[], children=r?Object.values(r.nodes).filter(x=>x.dependsOn.includes(event.nodeId)):[];
      if (!r || !n || !r.frozenAt || !r.supervisor || !event.body || event.body.checks.length!==n.acceptance?.length || r.pausedAt || r.completedAt || r.supervisor.awaitingConfirmation || n.type!=='review' ||
          children.length!==1 || event.gate!==children[0]?.id || children[0]?.type!=='approval' || children[0].startedAt || children[0].dependsOn.length!==1 || children[0].controlHold ||
          !!r.supervisor.holds[event.gate] || !!r.supervisor.holds[event.nodeId] ||
          required.length!==event.verifiedInputs.length || new Set(event.verifiedInputs.map(i=>i.nodeId)).size!==required.length ||
          required.some(x=>!event.verifiedInputs.some(i=>i.nodeId===x.id)) ||
          n.controlHold || n.escalated || (!repaired && (n.finishedAt!==event.failedAt || !n.failureReason)) ||
          (n.controlEpoch??0)!==event.controlEpoch || n.externalReview?.receiptId===event.summary.receiptId ||
          !event.verifiedInputs.length || event.verifiedInputs.some(i=>!i.commit || r.nodes[i.nodeId]?.publishedCommit!==i.commit ||
              r.nodes[i.nodeId]?.failureReason || !r.nodes[i.nodeId]?.finishedAt)) return state;
      const s=repaired?withRun(state,event.runId,run=>{run.externalRework=undefined;}):state;
      return withNode(s,event.runId,event.nodeId,node=>{
        const ok=event.summary.verdict==='approved'; node.externalReview={...event.summary};node.startedAt??=event.at; node.finishedAt=event.at;
        node.verdict=event.summary.verdict; node.completion=undefined; node.interruptedAt=undefined;
        node.verifiedInputs=ok?event.verifiedInputs:undefined; node.evidenceStale=undefined;
        node.handoff=ok?freezeNodeHandoff(node,event.verifiedInputs):undefined;
        node.failureReason=ok?undefined:'外部独立复验未通过；请查看具名收据中的阻断事实。';
      });
    }
    case 'run.deleted': {
      const runs = { ...state.runs };
      delete runs[event.runId];
      return { runs, approvals: state.approvals.filter((approval) => approval.runId !== event.runId) };
    }

    case 'run.created':
      /**
       * `workspaceRoot` 在这里归一化，而不是让每个读取方自己判空。
       *
       * 归约是唯一的事实入口：把兼容逻辑放在这一天，重放旧日志、从磁盘恢复、
       * 新写入三条路径都会得到同一个形状；放在读取侧则要保证每个调用点都记得判。
       */
      return {
        ...state,
        runs: {
          ...state.runs,
          [event.run.id]: {
            ...event.run,
            workspaceRoot: workspaceRootOf(event.run),
          },
        },
      };

    case 'run.frozen':
      return withRun(state, event.runId, (run) => {
        /**
         * 节点图随冻结事件一起落地——这是异步拆解唯一的交付物。
         *
         * 深拷贝一层是必须的：投影之后 `resetNode` 会就地改写节点事实，而
         * 事件对象还留在 journal 的内存数组里。共用引用等于让后来的重置去
         * 篡改一条历史事件，重放时同一份日志会得出不同的结果。
         */
        if (event.nodes && event.nodes.length > 0) {
          run.nodeOrder = event.nodes.map((node) => node.id);
          run.nodes = Object.fromEntries(
            event.nodes.map((node) => [
              node.id,
              { ...node, dependsOn: [...node.dependsOn], files: [...node.files] },
            ]),
          );
        }
        if (run.planDraft) {
          run.frozenPlanDraft = { revision: run.planDraft.revision, hash: run.planDraftHash };
        }
        run.planDraft = undefined;
        run.planDraftHash = undefined;
        run.planCheckingAt = undefined;
        run.planCheckpointHash = undefined;
        run.frozenAt = event.at;
        run.stage = 'execute';
      });

    case 'plan.started':
      /**
       * 重新拆解开始：上一轮的失败结论立刻作废。
       *
       * 不清掉的话，从「点了重新拆解」到「新图生出来」这几十秒里，
       * `deriveRunStatus` 会继续报 `failed`——用户看到的是同一个失败徽标，
       * 会以为按钮没生效。
       */
      return withRun(state, event.runId, (run) => {
        run.planFailure = undefined;
        run.planDraft = undefined;
        run.planDraftHash = undefined;
        run.planCheckingAt = undefined;
        run.planCheckpointHash = undefined;
      });

    case 'plan.checking':
      return withRun(state, event.runId, (run) => {
        run.planCheckingAt = event.at;
        run.planCheckpointHash = event.checkpointHash;
      });

    case 'plan.drafted':
      return withRun(state, event.runId, (run) => {
        run.planDraft = { revision: event.revision, at: event.at };
        run.planDraftHash = event.contentHash;
        run.planCheckingAt = undefined;
        run.planCheckpointHash = undefined;
      });

    case 'plan.failed':
      // 失败是结论而不是噪音：它必须进事实，否则这个运行除了「创建过」
      // 之外没有任何可派生状态，界面上会永远停在「运行中」。
      return withRun(state, event.runId, (run) => {
        run.planDraft = undefined;
        run.planDraftHash = undefined;
        run.planCheckingAt = undefined;
        run.planCheckpointHash = undefined;
        run.planFailure = {
          at: event.at,
          message: event.message,
          issues: event.issues,
        };
      });

    case 'run.paused':
      return withRun(state, event.runId, (run) => {
        run.coldReviewPause=!run.pausedAt&&event.coldReviewPause?.pausedAt===event.at&&coldReviewPauseTarget(run,state.approvals,event.coldReviewPause)?event.coldReviewPause:undefined;
        run.pausedAt = event.at;
      });

    case 'run.resumed':
      return withRun(state, event.runId, (run) => {
        run.pausedAt = undefined;
        run.coldReviewPause=undefined;
      });

    case 'attempt.instruction': return state; // append-only transport evidence, not a node/worker acknowledgement
    case 'supervisor.command': return applySupervisorCommand(state,event);
    case 'supervisor.delivery.ready': {
      const run = state.runs[event.runId], s = run?.supervisor;
      if (!run || !s || !run.frozenAt || run.pausedAt || run.completedAt || s.awaitingConfirmation ||
          event.graphVersion !== s.graphVersion || event.deliveryVersion !== s.deliveryVersion ||
          Object.keys(s.holds).length || !isRunSettled(run) ||
          state.approvals.some(a => a.runId === run.id && a.status === 'pending')) return state;
      return withRun(state, run.id, next => {
        next.supervisor = {...s,awaitingConfirmation:true,deliveries:[...s.deliveries,snapshotDelivery(run,event.at,state.approvals)]};
      });
    }
    case 'run.completed':
      // The ordinary scheduler cannot attest to user confirmation, including on replay.
      if (state.runs[event.runId]?.supervisor) return state;
      if(state.runs[event.runId]?.controlVersion&&!isRunSettled(state.runs[event.runId]!))return state;
      return withRun(state, event.runId, (run) => {
        run.completedAt = event.at;
      });

    case 'node.publication.prepared':
      return withNode(state, event.runId, event.nodeId, (node) => {
        if (node.type === 'implement' && node.startedAt && !node.finishedAt)
          node.publication = {commit:event.intent.commit, fingerprint:event.intent.fingerprint, prepared:event.intent};
      });
    case 'node.published':
      return withNode(state, event.runId, event.nodeId, (node) => {
        if (node.type === 'implement' && node.startedAt && !node.finishedAt)
          node.publication = {commit:event.commit, fingerprint:event.fingerprint};
      });
    case 'node.started': {
      const run = state.runs[event.runId];
      if(run?.nodes[event.nodeId]?.controlHold)return state;
      if (run?.supervisor && (run.pausedAt || run.completedAt || run.supervisor.awaitingConfirmation ||
          Object.hasOwn(run.supervisor.holds,event.nodeId) || archivedSupervisorNode(run,event.nodeId))) return state;
      const next = withRun(state, event.runId, (run) => { run.completedAt = undefined; });
      return withNode(next, event.runId, event.nodeId, (node) => {
        node.startedAt = event.at;
        node.completion=undefined;node.evidenceStale=undefined;
        if (run?.supervisor) node.everStarted = true;
        if (!event.restoring) node.publication = undefined;
        if (event.dispatch && !event.restoring) node.nativeDispatch = {agentId:event.dispatch.agentId,model:event.dispatch.requestedModel};
        node.externalImplementation=event.externalImplementation;
        node.dispatch = event.dispatch;
        node.verdict = undefined;
        node.verification = undefined;
        node.finishedAt = undefined;
        node.handoff = event.handoff;
        node.delivery = undefined;
        node.publishedCommit = undefined;
        node.externalReview = undefined;
        node.verifiedInputs = undefined;
        node.failureReason = undefined;
        // 重新开始意味着「待恢复」这个展示不再成立：不清掉它，看板会一直
        // 说这个节点已停止，而它正在跑
        node.interruptedAt = undefined;
      });
    }

    case 'node.completed':
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.finishedAt = event.at;
        if(node.dispatch&&(node.type==='implement'||node.type==='review'))node.completion={actor:'agent',mode:'agent',at:event.at,reason:'执行器已返回完成回执'};
        node.evidenceStale=undefined;
        node.handoff = event.handoff;
        node.delivery = event.delivery;
        node.publication = undefined;
        node.verification = event.verification;
        node.publishedCommit = event.publishedCommit;
        node.failureReason = undefined;
        node.interruptedAt = undefined;
      });

    case 'node.recovery.saved':
      return withNode(state, event.runId, event.nodeId, (node) => { node.recovery = event.delivery; });

    case 'node.failed':
      return withNode(state, event.runId, event.nodeId, (node) => {
        if (event.beforeDispatch) { node.dispatch = undefined; node.verdict = undefined; }
        node.failureReason = event.reason;
        node.publication = undefined;
        node.verification = event.verification;
        node.startedAt = node.startedAt ?? event.at;
        node.finishedAt = event.at;
      });

    case 'node.interrupted':
      /**
       * 被停止：把这一轮的执行事实整体抹掉，只留一个时刻用于展示。
       *
       * 清 `startedAt` / `finishedAt` 是这次修复的核心：留着它们，节点在
       * `deriveNodeStatus` 里要么是 running、要么是 completed，`readyNodes`
       * 永远不会再挑到它，用户点「继续」也续不上。清掉之后它自然回到
       * ready（依赖已满足）或 pending（依赖未满足），与「这一轮没跑过」等价。
       *
       * `attempts` 保持不变：这不是一次重试，是被打断。把它算进尝试次数会让
       * 审查的退回额度被用户的停止按钮消耗掉。
       */
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.startedAt = undefined;
        node.finishedAt = undefined;
        node.failureReason = undefined;
        node.handoff = undefined;
        node.dispatch = undefined;
        node.verification = undefined;
        node.interruptedAt = event.at;
      });

    case 'node.reset': {
      if(event.scope==='self' && event.integrationRecovery){
        const before=state.runs[event.runId],recovery=event.integrationRecovery;
        if(!before||before.completedAt||before.supervisor?.awaitingConfirmation||archivedSupervisorNode(before,event.nodeId)||!Object.hasOwn(before.nodes,event.nodeId))return state;
        const cold=!!recovery.coldPause;
        if(cold ? !before.pausedAt||!validColdDecision(state,before,event,recovery.coldPause,recovery.decisionReceipt,'recheck',event.nodeId,recovery.sourceApprovalId,[])||
          before.reworkBoundaries?.some(b=>b.id===recovery.fingerprint) : !!before.pausedAt)return state;
        const p=previewNodeControl(before,{kind:'reset_node',scope:'self',nodeId:event.nodeId,reason:event.reason});
        if(p.active.length)return state;
        const changed={...before,nodes:{...before.nodes},...(cold&&{pausedAt:undefined,coldReviewPause:undefined})};
        const approvals=applyRework(changed,state.approvals,p,[event.nodeId],event.at,event.reason);
        recordRework(changed,'integration',event.integrationRecovery.fingerprint,event.at,[...p.reset,...p.revalidate]);
        return {...state,runs:{...state.runs,[before.id]:changed},approvals};
      }
      return resetNodeState(state, event.runId, event.nodeId, event.retryDelivery);
    }

    case 'dag.amended':
      if (state.runs[event.runId]?.supervisor) return state; // all supervised writes require a version and receipt
      // 图结构改动走独立事件，并在 facts 里留一条审计流水。
      // 不复用 node.reset：那条的语义是「审查驳回退回重做」，它清执行事实、
      // 不动结构；这一条恰好相反，只动结构、绝不清执行事实。
      return withRun(state, event.runId, (run) => {
        applyAmendments(run, event.changes);
        // 空改动不记账：一次「没有需要修改的地方」的对话不该在审计里留痕
        if (event.changes.length > 0) {
          run.controlVersion=nodeControlVersion(run)+1;
          run.amendments = [...(run.amendments ?? []), ...event.changes];
          run.completedAt = undefined;
        }
      });

    case 'orchestrator.message':
      if(event.ownerTrial){
        const t=event.ownerTrial,r=state.runs[event.runId],a=state.approvals.find(x=>x.runId===event.runId&&x.id===t.approvalId);
        const n=r?.nodes[t.reviewId],g=r?.nodes[t.gateId],m=r?.nodes[t.mergeId];
        if(!r?.supervisor||r.completedAt||!n||n.ownerReviewGate!==t.approvalId||a?.ownerChoice?.kind!=='waive'||a.ownerChoice.token!==t.token||
          !a.ownerReview||r.supervisor.graphVersion!==t.graphVersion||!/^[a-f0-9]{64}$/.test(t.projection)||
          !g||g.type!=='approval'||!g.dependsOn.includes(n.id)||g.startedAt||g.finishedAt||
          !m||m.action!=='merge'||!m.dependsOn.includes(g.id)||m.startedAt||m.finishedAt||
          a.verifiedInputs?.some(i=>r.nodes[i.nodeId]?.publishedCommit!==i.commit))return state;
        if(t.stage==='accepted'?(event.role!=='user'||!!a.ownerTrial||!!t.package):
          (t.stage!=='merged'||event.role!=='orchestrator'||a.ownerTrial?.stage!=='accepted'||a.ownerTrial.projection!==t.projection||
           !t.package||!/^[a-f0-9]{64}$/.test(t.package.digest)||!Number.isSafeInteger(t.package.bytes)||t.package.bytes<=0||
           !Number.isSafeInteger(t.package.fileCount)||t.package.fileCount<=0))return state;
        return {...state,approvals:state.approvals.map(record=>record===a?{...a,ownerTrial:t}:record)};
      }
      /**
       * 对话是历史，不是状态：没有任何运行事实由它派生。
       *
       * 它必须进 journal——「人当初怎么说的」要能随日志一起被重放出来；但绝不
       * 能写进 `RunFacts`：`run.created` 里的 goal 已经是第一条消息，再记一份
       * 就变成两份可能分叉的真相。所以归约不动，读时由 `deriveConversation`
       * 把事件流组装成会话。
       */
      return state;

    case 'node.message':
      /**
       * 节点会话里的一句话：历史，不是状态。
       *
       * 与 `orchestrator.message` 完全同理——它必须能被重放出来（「人在这个
       * 节点跑着的时候要求过什么」是审计问题），但一个字都不进 `NodeFacts`。
       * 想让它变成「这条要求生效了吗」，只有一条合法路径：它进提示词，然后
       * 由 `node.started` / `node.completed` 这些真正的执行事实说话。
       *
       * 特别提醒：`interrupt: true` 那条**看起来**像状态（「它打断了执行」），
       * 但它描述的是这句话的来历，不是执行现状。真正的打断事实是紧随其后的
       * `node.interrupted`，清事实的活由那一分支干。在这里顺手清 startedAt
       * 会让同一件事有两个写入点，重放时谁先谁后就决定了结果。
       */
      return state;

    case 'review.verdict': {
      if(event.ownerGate){
        const r=state.runs[event.runId],n=r?.nodes[event.nodeId],g=event.ownerGate,pm=event.decisionReceipt;
        if(!r?.supervisor||r.pausedAt||r.completedAt||r.supervisor.graphVersion!==g.graphVersion||
          !n||n.type!=='review'||!n.startedAt||n.finishedAt||n.ownerReviewGate||n.escalated||
          !['approved','changes_requested'].includes(event.verdict)||!event.callId||!g.id||event.minimalRework||event.rework?.nodeId||
          event.recoveredApprovalId||event.coldPause||!Array.isArray(event.verifiedInputs)||
          (pm&&(pm.reviewCallId!==event.callId||pm.reviewNodeId!==n.id)) ||
          state.approvals.some(a=>a.id===g.id||a.runId===r.id&&a.nodeId===n.id&&a.status==='pending'))return state;
        const next=withNode(state,r.id,n.id,out=>{
          out.ownerReviewGate=g.id;out.verdict=event.verdict;out.escalated=true;
          out.verifiedInputs=event.verifiedInputs;out.reviewRounds=(out.reviewRounds??out.attempts)+1;
        });
        return {...next,approvals:[...next.approvals,{id:g.id,runId:r.id,nodeId:n.id,status:'pending',requestedAt:event.at,
          reworkOnly:true,verifiedInputs:event.verifiedInputs,
          ownerReview:{graphVersion:g.graphVersion,callId:event.callId,verdict:event.verdict,issues:event.issues??[],...(pm&&{receipt:pm})}}]};
      }
      if(state.runs[event.runId]?.nodes[event.nodeId]?.ownerReviewGate)return state;
      if(event.recoveredApprovalId!==undefined){
        const run=state.runs[event.runId], review=run?.nodes[event.nodeId];
        if(!run?.supervisor || run.completedAt || !review?.escalated ||
          (event.coldPause ? !run.pausedAt||!validColdDecision(state,run,event,event.coldPause,event.decisionReceipt,'rework',event.nodeId,event.recoveredApprovalId,event.minimalRework?.nodeIds??[]) : !!run.pausedAt) ||
          !event.minimalRework || event.verdict!=='changes_requested' ||
          !state.approvals.some(a=>a.id===event.recoveredApprovalId && a.runId===event.runId &&
            a.nodeId===event.nodeId && a.reworkOnly && a.status==='pending'))return state;
      }
      if(event.coldPause&&!event.recoveredApprovalId)return state;
      const next = withNode(state, event.runId, event.nodeId, (node) => {
        node.verdict = event.verdict;
        node.verifiedInputs = event.verdict === 'approved' ? event.verifiedInputs : undefined;
        if (!event.rework) {
          node.finishedAt = node.finishedAt ?? event.at;
        }
        if (event.verdict === 'changes_requested') {
          if(!event.recoveredApprovalId){
            node.reviewRounds = (node.reviewRounds ?? node.attempts) + 1;
            node.attempts += 1;
          }
        }
      });
      if(event.minimalRework && event.verdict==='changes_requested'){
        const run=next.runs[event.runId]!;
        const roots=event.minimalRework.nodeIds;
        const plan=planMinimalRework(run,event.nodeId,roots,event.minimalRework.scope);
        if(!plan||plan.active.some(id=>id!==event.nodeId))return state;
        const changed={...run,nodes:{...run.nodes},...(event.coldPause&&{pausedAt:undefined,coldReviewPause:undefined})};
        const approvals=applyRework(changed,next.approvals,plan,roots,event.at,
          (event.decisionReceipt?.items?.filter(d=>d.disposition==='fix'&&roots.includes(event.issues?.[d.index]?.nodeId??'')).map(d=>
            event.issues![d.index]!.nodeId+'：'+d.basis).join('；') ??
            event.issues?.filter(i=>roots.includes(i.nodeId)).map(i=>i.nodeId+'：'+i.reason).join('；'))||'审查要求返工');
        recordRework(changed,'review',event.callId??event.nodeId,event.at,[...plan.reset,...plan.revalidate]);
        return {...next,runs:{...next.runs,[run.id]:changed},approvals};
      }
      return event.rework?.nodeId
        ? resetNodeState(next, event.runId, event.rework.nodeId)
        : next;
    }

    case 'review.escalated': {
      // A user asking a PM to assess an old blocked receipt has NOT approved a reset.
      // Upgrade that same pending request in place; never infer an opinion from a fresh start or old prose.
      const adopted=event.record,og=adopted?.ownerReview;
      if(adopted&&og){
        const r=state.runs[event.runId],n=r?.nodes[event.nodeId],prior=state.approvals.find(x=>x.id===adopted.id&&x.runId===event.runId&&x.nodeId===event.nodeId);
        if(!r?.supervisor||r.completedAt||r.supervisor.graphVersion!==og.graphVersion||!n?.escalated||n.ownerReviewGate||
          n.verdict!=='changes_requested'||og.verdict!=='changes_requested'||!prior?.reworkOnly||prior.status!=='pending'||prior.ownerReview||
          adopted.status!=='pending'||adopted.runId!==r.id||adopted.nodeId!==n.id||adopted.requestedAt!==prior.requestedAt||
          !og.callId||og.receipt?.reviewCallId!==og.callId||og.receipt.reviewNodeId!==n.id||
          !Array.isArray(og.issues)||JSON.stringify(adopted.verifiedInputs)!==JSON.stringify(prior.verifiedInputs))return state;
        const next=withNode(state,r.id,n.id,out=>{out.ownerReviewGate=prior.id;});
        return {...next,approvals:next.approvals.map(a=>a===prior?{...prior,ownerReview:og}:a)};
      }
      if (event.record && (event.record.runId !== event.runId || event.record.nodeId !== event.nodeId ||
        state.runs[event.runId]?.nodes[event.nodeId]?.type !== 'review' ||
        state.approvals.some(a => a.runId === event.runId && (a.id === event.record!.id ||
          a.nodeId === event.nodeId && a.status === 'pending')))) return state;
      const next = withNode(state, event.runId, event.nodeId, (node) => {
        node.escalated = true;
        if (event.record) {
          node.verifiedInputs = event.record.verifiedInputs;
          node.finishedAt = undefined;
        }
      });
      return event.record ? { ...next, approvals: [...next.approvals, event.record] } : next;
    }

    case 'approval.requested': {
      const run = state.runs[event.runId],node=run?.nodes[event.record.nodeId];
      if (!node || event.record.runId !== event.runId || event.record.status !== 'pending' ||
        state.approvals.some(a => a.runId === event.runId && (a.id === event.record.id ||
          a.nodeId === event.record.nodeId && a.status === 'pending'))) return state;
      if(node?.controlEpoch && event.controlEpoch!==node.controlEpoch || node?.controlHold)return state;
      if (run?.supervisor && (run.completedAt || run.pausedAt || run.supervisor.awaitingConfirmation ||
          Object.hasOwn(run.supervisor.holds,event.record.nodeId) || archivedSupervisorNode(run,event.record.nodeId))) return state;
      const next = withNode(state, event.runId, event.record.nodeId, (node) => {
        if (state.runs[event.runId]?.supervisor) node.everStarted = true;
        node.startedAt = node.startedAt ?? event.at;
        node.finishedAt = undefined;
        node.verifiedInputs = event.record.verifiedInputs;
      });
      return { ...next, approvals: [...next.approvals, event.record] };
    }

    case 'approval.decided': {
      const record = state.approvals.find((item) => item.id === event.approvalId && item.runId === event.runId);
      if (!record || record.status !== 'pending' || (event.expectedGraphVersion!==undefined && event.expectedGraphVersion!==nodeControlVersion(state.runs[event.runId]!))) {
        return state;
      }
      if (event.nodeId && event.nodeId !== record.nodeId) return state;
      // No legacy approve/reject/handoff, PM command or model verdict can decide this owner's gate.
      if(record.ownerReview || event.ownerChoice){
        const q=event.ownerChoice,g=record.ownerReview,r=state.runs[event.runId],n=r?.nodes[record.nodeId],pm=g?.receipt;
        if(!q||!g||!n||!r?.supervisor||r.completedAt||n.ownerReviewGate!==record.id||!n.escalated||
          n.verdict!==(g.verdict??'changes_requested')||g.graphVersion!==r.supervisor.graphVersion||q.graphVersion!==g.graphVersion||
          event.nodeId!==n.id||event.expectedGraphVersion!==g.graphVersion||q.reviewCallId!==g.callId||
          q.requestId!==(pm?.requestId??record.id)||q.pmCallId!==pm?.pmCallId||!event.reason?.trim()||
          event.decision!=='reject'||event.actor!=='local-workbench-owner'||event.rework||event.resetNodeId||
          event.pmRework||event.nextRecord||!/^[a-f0-9]{64}$/.test(q.token)||
          !Array.isArray(q.roots)||!Array.isArray(q.reset)||!Array.isArray(q.revalidate)||
          !record.verifiedInputs?.length||record.verifiedInputs.some(i=>r.nodes[i.nodeId]?.publishedCommit!==i.commit))return state;
        const decided=state.approvals.map(a=>a!==record?a:{...a,status:'rejected' as const,actor:event.actor,decidedAt:event.at,reason:event.reason,ownerChoice:q});
        if(q.kind==='waive'&&q.scope==='conditional-only'&&!q.roots.length&&!q.reset.length&&!q.revalidate.length)
          return {...state,approvals:decided}; // original gate stays CLOSED; branch is awaiting separate conditional acceptance
        if(q.kind!=='rerun'||q.scope!=='formal-rerun'||pm?.phase!=='decided'||!pm.pmCallId||pm.hostReason||!['rework','recheck'].includes(pm.action??''))return state;
        const roots=pm.action==='recheck'?[n.id]:pm.targets;
        const plan=pm.action==='recheck'?previewNodeControl(r,{kind:'reset_node',nodeId:n.id,scope:'self',reason:event.reason!}):planMinimalRework(r,n.id,roots);
        if(!plan||plan.active.length||JSON.stringify(roots)!==JSON.stringify(q.roots)||JSON.stringify(plan.reset)!==JSON.stringify(q.reset)||
          JSON.stringify(plan.revalidate)!==JSON.stringify(q.revalidate)||
          [...plan.reset,...plan.revalidate].some(id=>id!==n.id&&(r.nodes[id]?.ownerReviewGate||r.nodes[id]?.mergeReceipt||
             (r.nodes[id]?.type==='approval'&&r.nodes[id]?.finishedAt))))return state;
        const changed={...r,nodes:{...r.nodes},pausedAt:undefined,coldReviewPause:undefined};
        const revised=applyRework(changed,decided,plan,roots,event.at,event.reason!);
        recordRework(changed,pm.action==='recheck'?'integration':'approval',q.fingerprint??record.id,event.at,[...plan.reset,...plan.revalidate]);
        return {...state,approvals:revised,runs:{...state.runs,[r.id]:changed}};
      }
      if (event.nextRecord && (event.decision !== 'handoff' || event.nextRecord.runId !== event.runId ||
        event.nextRecord.nodeId !== record.nodeId || event.nextRecord.status !== 'pending' ||
        state.approvals.some(a => a.id === event.nextRecord!.id))) return state;
      const pmDenial=event.pmRework===true && event.decision==='reject' && !!event.reason?.trim() &&
        !!state.runs[event.runId]?.supervisor && !event.rework && !event.resetNodeId && !!event.nodeId;
      if(record.reworkOnly && (event.decision==='approve' || event.decision==='reject'&&!event.rework&&!pmDenial ||
          event.decision==='handoff'&&!event.nextRecord?.reworkOnly))return state;
      const status: ApprovalStatus = event.decision === 'approve' ? 'approved'
        : event.decision === 'reject' ? 'rejected' : 'handed_off';
      const approvals = state.approvals.map((item) => item === record
        ? { ...item, status, actor: event.actor, reason: event.reason, decidedAt: event.at }
        : item);
      const next: ProjectState = { ...state, approvals };
      if (!event.nodeId) {
        return next;
      }
      if (event.nextRecord) {
        return { ...next, approvals: [...approvals, event.nextRecord] };
      }
      if(event.rework){
        if(event.decision!=='reject'||record.nodeId!==event.nodeId)return state;
        const run=next.runs[event.runId]!;
        const roots=event.rework.nodeIds;
        const plan=planMinimalRework(run,event.nodeId,roots,event.rework.scope,event.rework.requestReReview);
        if(!plan||plan.active.length)return state;
        const changed={...run,nodes:{...run.nodes}};
        const revised=applyRework(changed,approvals,plan,roots,event.at,event.reason??'人工审批驳回');
        addOptionalReReview(changed,event.nodeId,plan,roots,event.reason??'人工要求复审');
        recordRework(changed,'approval',event.approvalId,event.at,[...plan.reset,...plan.revalidate]);
        return {...next,runs:{...next.runs,[run.id]:changed},approvals:revised};
      }
      if (event.resetNodeId) {
        return resetNodeState(next, event.runId, event.resetNodeId);
      }
      return withNode(next, event.runId, event.nodeId, (node) => {
        node.finishedAt = event.at;
        if(pmDenial)node.pmReworkRequestedAt=event.at;
        else if(event.decision==='approve') { node.pmReworkRequestedAt=undefined; node.evidenceStale=undefined; }
        node.verifiedInputs = event.decision === 'approve' ? record.verifiedInputs : undefined;
        node.escalated = undefined;
        node.failureReason = event.decision === 'reject'
          ? event.reason ?? '人工审批驳回'
          : undefined;
        if (node.type === 'review' && event.decision === 'approve') {
          node.verdict = 'approved';
        }
      });
    }

    case 'agent.output':
      // 输出走事件流，不改变任何事实。
      return state;

    case 'agent.session':
      // 会话 id 是唯一需要落事实的 Agent 输出：它是后续续跑唯一的锚点，
      // 只活在事件流里的话，重启重放后就会永远拿不到。
      if (!event.nodeId) return state;
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.nativeSessionId = event.sessionId;
        node.nativeSessionAgentId = event.agentId;
      });

    case 'node.resumed_session':
      // 只记「这一轮用了哪个会话」，绝不动 nativeSessionId：
      // 覆盖它等于伪造平台的捕获结果，下一轮 hooked 派生就会拿派生值当原生值用。
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.lastResumeSessionId = event.sessionId;
      });

    case 'node.artifact':
      // 产物只统计量入事实，不改变节点状态机：采集成功与否
      // 都不该影响「这个节点是否完成」，否则一次 git 抖动就能
      // 把已完成的节点改判成失败。
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.artifactBytes = event.bytes;
        node.artifactFiles = event.files;
      });

    case 'node.merged':
      // 记录合并结果供交付重试使用。完成态由 node.completed 负责——
      // 合并成功与节点完成是两件事，虽然正常情况下它们成对出现。
      return withNode(state, event.runId, event.nodeId, (node) => {
        node.mergedBranch = event.branch;
        node.mergeReceipt = { merged: event.merged, commit: event.commit };
      });

    case 'node.merge_conflict':
      // 冲突不改完成态：这条事件只负责把冲突文件摆到台面上，
      // 真正的失败判定由编排器补发的 node.failed 决定。
      // 在这里顺手写 failureReason 会让同一次失败被记两遍，
      // 且与「失败一律经过 node.failed」的投影约定相冲突。
      return state;

    default:
      return state;
  }
}

export function replay(events: OrchestratorEvent[]): ProjectState {
  return events.reduce(reduce, emptyState());
}

/* ------------------------------------------------------------------ *
 * 事件总线：CDC 的降级版。编排层只发布，看板只订阅。
 * ------------------------------------------------------------------ */

export type EventListener = (event: OrchestratorEvent) => void;

export class EventBus {
  private readonly listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: OrchestratorEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 单个订阅者出错不能拖垮编排器
      }
    }
  }
}
