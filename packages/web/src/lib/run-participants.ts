import { assignedGrant } from './model-grants';
import { displayNodeStatus } from './workflow-meta';
import type { WorkflowRunDetail, WorkflowNode } from '../types/workflow';

export type Participant = {
  key:string; kind:'model'|'human'|'system'; agentId?:string; client:string; model?:string;
  count:number; running:number; reported:number; called:number; dispatched:number; planned:number; unknown:number;
};
/** The recorded latest admission is not necessarily the provider's reported
 * model. Label request/grant-only evidence; never assign a model to approvals. */
export function participantIdentity(node:WorkflowNode, grants?:WorkflowRunDetail['modelGrants']){
  if(node.type==='approval')return {kind:'human' as const,client:'人工审批',basis:'unknown' as const};
  if(node.type==='route')return {kind:'system' as const,client:'系统编排 / 集成',basis:'unknown' as const};
  const client=node.agent||node.agentId||'未分配客户端';
  const base={kind:'model' as const,agentId:node.agentId,client};
  const reported=node.executionModel?.reportedModel?.trim();
  const recorded=node.executionModel?.model?.trim();
  if(reported)return {...base,model:reported,basis:'reported' as const};
  if(recorded)return {...base,model:recorded,basis:'called' as const};
  const dispatch=node.dispatch;
  if(node.startedAt&&dispatch?.at===node.startedAt&&dispatch.agentId===node.agentId&&dispatch.requestedModel)
    return {...base,model:dispatch.requestedModel,basis:'dispatched' as const};
  const grant=grants&&assignedGrant(grants,node);
  if(grant?.model)return {...base,model:grant.model,basis:'planned' as const};
  return {...base,basis:'unknown' as const};
}
export function runParticipants(run:WorkflowRunDetail):Participant[]{
  const groups=new Map<string,Participant>();
  for(const node of run.nodes){
    const identity=participantIdentity(node,run.modelGrants);
    const agentId='agentId' in identity?identity.agentId:undefined, model='model' in identity?identity.model:undefined;
    const key=JSON.stringify([identity.kind,agentId||identity.client,model]);
    const entry=groups.get(key)??{key,kind:identity.kind,agentId,client:identity.client,model,count:0,running:0,reported:0,called:0,dispatched:0,planned:0,unknown:0};
    entry.count++;if(displayNodeStatus(node)==='running')entry.running++;
    entry[identity.basis]++;groups.set(key,entry);
  }
  return [...groups.values()];
}
export function evidenceCaption(row:Participant) {
  return [row.reported?'已回报 '+row.reported:undefined,row.called?'调用记录 '+row.called:undefined,
    row.dispatched?'请求已派发 '+row.dispatched:undefined,row.planned?'计划授权 '+row.planned:undefined,
    row.unknown?'模型未记录 '+row.unknown:undefined].filter(Boolean).join(' · ');
}
