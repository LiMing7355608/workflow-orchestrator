import {createHash} from 'node:crypto';
import {deriveNodeStatus,downstreamIds,nodePublishedInputs,nodeRequestedModel,reduce,upstreamGateBlock,type AgentProfile,type NodeFacts,type RunFacts,type ProjectState} from '@orchestrator/core';

/** Do not infer a historical model or commit from today's settings. */
export function retryExecutionContext(run:RunFacts,node:NodeFacts,agent?:AgentProfile) {
  if(node.type!=='implement' && node.type!=='review')return undefined;
  const previous=node.dispatch && node.dispatch.at===node.startedAt ? node.dispatch : undefined;
  const currentModel=agent ? nodeRequestedModel(run,node,agent).model : undefined;
  const upstream=nodePublishedInputs(run,node);
  const recorded=previous ? node.handoff?.consumedInputs : undefined;
  const isSha=(value:string)=>/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value);
  const before=recorded?.every(({commit})=>isSha(commit)) ? recorded : undefined;
  const after=upstream.every(({commit})=>isSha(commit)) ? upstream : undefined;
  const changes=before && after ? (JSON.stringify(before)===JSON.stringify(after)?'same':'changed') : 'unknown';
  const oldCommits=new Map(before?.map(n=>[n.nodeId,n.commit]));
  const newCommits=new Map(after?.map(n=>[n.nodeId,n.commit]));
  const inputs=[...new Set([...newCommits.keys(),...oldCommits.keys()])].map(id=>({
    id,title:Object.hasOwn(run.nodes,id)?run.nodes[id]!.title:id,
    previousCommit:oldCommits.get(id),
    currentCommit:newCommits.get(id),
  }));
  return {
    specVersion:run.specVersion,
    previous:previous ? { agentId:previous.agentId, agentLabel:previous.agentLabel, model:previous.requestedModel } : undefined,
    current:node.agentId ? { agentId:node.agentId, agentLabel:agent?.label, model:currentModel } : undefined,
    // Compare only explicitly requested models, not the provider's runtime model resolution.
    modelChange:!previous?.requestedModel || !currentModel?'unknown':
      previous.agentId===node.agentId && previous.requestedModel===currentModel?'same':'changed',
    inputs, inputChange:changes, previousInputsRecorded:before!==undefined, currentInputsKnown:after!==undefined,
  } as const;
}

/** Preview exactly the persisted reset reducer. Nothing is written here. */
export function retryPreview(state:ProjectState,run:RunFacts,nodeId:string,busy:boolean,action:'retry'|'reset'='retry',agent?:AgentProfile) {
  const target=run.nodes[nodeId]!;
  const scope=new Set([nodeId,...downstreamIds(run,nodeId)]);
  const approvals=state.approvals.filter(a=>a.runId===run.id && scope.has(a.nodeId));
  const reset=reduce({runs:{[run.id]:run},approvals},{type:'node.reset',at:'preview',runId:run.id,nodeId,reason:'preview',...(action==='retry' && target.mergeReceipt && {retryDelivery:true})});
  const after=reset.runs[run.id]!;
  const nodes=run.nodeOrder.map(id=>{
    const n=run.nodes[id]!;
    const changed=JSON.stringify(n)!==JSON.stringify(after.nodes[id]) ||
      approvals.some((a,i)=>a.nodeId===id && a.status!==reset.approvals[i]?.status);
    const effect=id===nodeId?action:!scope.has(id)?'preserve':changed?'invalidate':'wait';
    return {id,title:n.title,status:deriveNodeStatus(run,n),effect};
  });
  const delivered=[...scope].some(id=>{const n=run.nodes[id]!;return n.action==='merge' && (n.delivery || n.mergedBranch || n.mergeReceipt) &&
    !(action==='retry' && id===nodeId && n.failureReason && n.mergeReceipt && !n.delivery);});
  const blockReason=delivered?'受影响的版本已经集成或交付，请新建迭代，不在原版本上修改。':
    action==='reset' ? (busy?'正在执行或恢复，请稍后刷新。':
      deriveNodeStatus(run,target)!=='completed'?'只能重置已完成的节点。':undefined):
    !target.failureReason?'此操作仅适用于失败节点。':busy?'正在执行或恢复，请稍后刷新。':
    target.dependsOn.some(id=>!run.nodes[id] || deriveNodeStatus(run,run.nodes[id]!)!=='completed')?'请先修复未完成的上游节点。':
    upstreamGateBlock(run,target)||undefined;
  const execution=action==='retry'?retryExecutionContext(run,target,agent):undefined;
  // Include only relevant run data, not volatile stream text or unrelated runs.
  const token=createHash('sha256').update(JSON.stringify([run.id,nodeId,run.nodeOrder,run.artifactGate,run.artifactExpectation,run.acceptanceCases,
    run.nodeOrder.map(id=>scope.has(id)||target.dependsOn.includes(id)?run.nodes[id]:[id,run.nodes[id]?.dependsOn]),
    approvals,nodes,blockReason,...(action==='retry'?[execution,run.specVersion,run.goal]:[])])).digest('hex');
  if(action==='reset'){
    // Never accept a retry token as a reset. Bind the exact task version and approvals.
    const resetToken=createHash('sha256').update(JSON.stringify(['reset:v1',token,run.createdAt,run.frozenAt,
      run.specVersion,run.goal,run.completedAt,run.pausedAt])).digest('hex');
    return {nodeId,token:resetToken,protectDelivered:delivered,allowed:!blockReason,...(blockReason && {blockReason}),nodes,
      supersededApprovals:approvals.filter(a=>a.status==='pending').length,execution:undefined};
  }
  return {nodeId,token,protectDelivered:delivered,allowed:!blockReason,...(blockReason && {blockReason}),nodes,execution};
}
