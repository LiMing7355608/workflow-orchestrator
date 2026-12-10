import {createHash} from 'node:crypto';
import {deriveNodeStatus,downstreamIds,reduce,upstreamGateBlock,type RunFacts,type ProjectState} from '@orchestrator/core';

/** Preview exactly the persisted reset reducer. Nothing is written here. */
export function retryPreview(state:ProjectState,run:RunFacts,nodeId:string,busy:boolean) {
  const target=run.nodes[nodeId]!;
  const scope=new Set([nodeId,...downstreamIds(run,nodeId)]);
  const approvals=state.approvals.filter(a=>a.runId===run.id && scope.has(a.nodeId));
  const reset=reduce({runs:{[run.id]:run},approvals},{type:'node.reset',at:'preview',runId:run.id,nodeId,reason:'preview',...(target.mergeReceipt && {retryDelivery:true})});
  const after=reset.runs[run.id]!;
  const nodes=run.nodeOrder.map(id=>{
    const n=run.nodes[id]!;
    const changed=JSON.stringify(n)!==JSON.stringify(after.nodes[id]) ||
      approvals.some((a,i)=>a.nodeId===id && a.status!==reset.approvals[i]?.status);
    const effect=id===nodeId?'retry':!scope.has(id)?'preserve':changed?'invalidate':'wait';
    return {id,title:n.title,status:deriveNodeStatus(run,n),effect};
  });
  const delivered=[...scope].some(id=>{const n=run.nodes[id]!;return n.action==='merge' && (n.delivery || n.mergedBranch || n.mergeReceipt) &&
    !(id===nodeId && n.failureReason && n.mergeReceipt && !n.delivery);});
  const blockReason=delivered?'受影响的版本已经集成或交付，请新建迭代，不在原版本重跑。':
    !target.failureReason?'此操作仅适用于失败节点。':busy?'正在执行或恢复，请稍后刷新。':
    target.dependsOn.some(id=>!run.nodes[id] || deriveNodeStatus(run,run.nodes[id]!)!=='completed')?'请先修复未完成的上游节点。':
    upstreamGateBlock(run,target)||undefined;
  // Include only relevant run data, not volatile stream text or unrelated runs.
  const token=createHash('sha256').update(JSON.stringify([run.id,nodeId,run.nodeOrder,run.artifactGate,run.artifactExpectation,run.acceptanceCases,
    run.nodeOrder.map(id=>scope.has(id)||target.dependsOn.includes(id)?run.nodes[id]:[id,run.nodes[id]?.dependsOn]),
    approvals,nodes,blockReason])).digest('hex');
  return {nodeId,token,protectDelivered:delivered,allowed:!blockReason,...(blockReason && {blockReason}),nodes};
}
