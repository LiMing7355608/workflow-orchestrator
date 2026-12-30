import type { RunFacts } from '@orchestrator/core';
import type { trialReception } from './trial-reception.js';
type Trial=NonNullable<Awaited<ReturnType<typeof trialReception>>>;
// Public conditional path is a distinct projection: never mutate RunFacts,
// approval state, call ledger or formal release authority.
export function conditionalSummary<T extends {status:string;progress:number;nodeCount:number;updatedAt:string}>(actual:T,trial:Trial){
  const view=trial.view,branch=view.branch;if(!branch||!trial.sourceRun)return actual;
  const merged=view.mergeStatus==='conditional-trial-merged',accepted=view.status==='trial-accepted';
  const count=branch.reusedNodes.length+2+Number(accepted)+Number(merged),total=trial.sourceRun.nodeOrder.length;
  return {...actual,status:merged?'completed':accepted?'waiting_for_boss':'waiting_for_boss',progress:Math.round(100*count/total),nodeCount:total,
    updatedAt:view.mergedAt??view.acceptedAt??actual.updatedAt,
    conditionalDelivery:{branchId:branch.id,scope:'local-trial-only' as const,formalStatus:'not-accepted' as const,formalRunStatus:actual.status,
      status:merged?'conditional-completed' as const:accepted?'awaiting-merge' as const:'awaiting-approval' as const,sourceGraph:branch.sourceGraph,activeGraph:branch.activeGraph,
      packageFile:view.packageFile,packageBytes:view.packageBytes,packageSha256:view.packageSha256,sourceCommit:branch.sourceCommit,reviewNodeId:view.reviewNodeId,
      latestReview:branch.latestReview,reviewVerdict:view.reviewVerdict,assessment:view.assessment,acceptedAt:view.acceptedAt,mergedAt:view.mergedAt,
      caveats:view.caveats,disposition:branch.disposition,packageUrl:'/api/runs/'+encodeURIComponent(trial.run.id)+'/trial-reception/package',
      completedCount:count,totalCount:total}};
}
interface ViewNode {id:string;title:string;type:string;action?:string;status:string;failureReason?:string;interruptedAt?:string;startedAt?:string;finishedAt?:string;delivery?:unknown;reviewVerdict?:string;verification?:unknown;canEditTask?:boolean;[k:string]:unknown}
export function conditionalDetail<T extends {status:string;progress:number;nodeCount:number;updatedAt:string;nodes:ViewNode[];graphVersion?:number;pendingApprovals?:unknown;dispatchQueue?:unknown;supervisorAwaitingConfirmation?:boolean;nodeTokens?:unknown}>(actual:T,prior:T,trial:Trial){
 const v=trial.view,branch=v.branch,source=trial.sourceRun;if(!branch||!source)return actual;
 const merged=v.mergeStatus==='conditional-trial-merged',accepted=v.status==='trial-accepted';
 const reused=new Set(branch.reusedNodes.map(x=>x.id));
 const historical=new Map(prior.nodes.map(n=>[n.id,n]));
 const review=source.nodes[v.reviewNodeId];
 const downstream=(id:string)=>{let cursor=[id],seen=new Set<string>();while(cursor.length){let next=cursor.pop()!;if(next===v.reviewNodeId)return true;if(seen.has(next))continue;seen.add(next);cursor.push(...(source.nodes[next]?.dependsOn??[]));}return false;};
 const afterReview=source.nodeOrder.filter(id=>source.nodes[id]?.type==='approval'&&downstream(id));
 // The independent branch defers dry clean-machine verification and makes only
 // the final release approval conditional. Refuse an unexpected topology.
 const mergeIds=source.nodeOrder.filter(id=>source.nodes[id]?.action==='merge'&&downstream(id));
 if(afterReview.length!==2||mergeIds.length!==1)return actual;
 const [deferred,approval]=afterReview,merge=mergeIds[0];
 if(reused.size+4!==source.nodeOrder.length||!review||!deferred||!approval)return actual;
 const nodes=actual.nodes.map(node=>{
   const old=historical.get(node.id)??node;
   if(reused.has(node.id))return {...old,canEditTask:false,conditionalDisposition:'reused' as const};
   const clean={...old,canEditTask:false,failureReason:undefined,interruptedAt:undefined,evidenceStale:undefined,controlHold:undefined,gateBlock:undefined,pendingPublication:undefined,verification:undefined,delivery:undefined};
   if(node.id===v.reviewNodeId)return {...clean,status:'completed',conditionalDisposition:'waived' as const,reviewVerdict:'changes_requested',finishedAt:v.branch!.latestReview.at,originalTitle:old.title};
   if(node.id===deferred)return {...clean,status:'completed',conditionalDisposition:'deferred' as const,title:accepted?'干净参考机独立复演（延期审批通过）':'干净参考机独立复演（本轮延期）',startedAt:undefined,finishedAt:undefined,conditionalDeferredApprovedAt:v.acceptedAt,conditionalNote:accepted?'用户已批准本轮延期；干净机复演未执行、未验证。':'干净机复演未执行、未验证。',originalTitle:old.title};
   if(node.id===approval)return {...clean,status:accepted?'completed':'waiting_approval',conditionalDisposition:'accepted' as const,title:'人工审批条件试用交付',finishedAt:v.acceptedAt,startedAt:undefined,originalTitle:old.title};
   if(node.id===merge)return {...clean,status:merged?'completed':'pending',conditionalDisposition:'merged' as const,title:'编排器合并条件试用交付',finishedAt:v.mergedAt,startedAt:undefined,integrationCommit:merged?branch.sourceCommit:undefined,originalTitle:old.title};
   return node;
 });
 return {...conditionalSummary(actual,trial),nodes,graphVersion:branch.sourceGraph,dispatchQueue:undefined,pendingApprovals:[],nodeTokens:undefined,supervisorAwaitingConfirmation:false,
   formalHistory:{status:actual.status,progress:actual.progress,updatedAt:actual.updatedAt,nodes:actual.nodes,graphVersion:actual.graphVersion,pendingApprovals:actual.pendingApprovals,dispatchQueue:actual.dispatchQueue,nodeTokens:actual.nodeTokens,supervisorAwaitingConfirmation:actual.supervisorAwaitingConfirmation}};
}
