import { latestReviewRequest, parseReviewIssues, type ApprovalRecord, type OrchestratorEvent, type RunFacts } from '@orchestrator/core';

type Verdict=Extract<OrchestratorEvent,{type:'review.verdict'}>;
type Bound={index:number;verdict:Verdict;requestIds:Set<string>;inAttempt:boolean};
const own=(o:object,key:string)=>Object.prototype.hasOwnProperty.call(o,key);
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const short=(s:unknown,n=2400)=>typeof s==='string' ? s.trim().slice(0,n) : '';
type PMReceipt={requestId:string;phase:'requested'|'decided'|'unavailable';action?:'accept'|'rework'|'recheck'|'human';reason:string;quality?:string;cost?:string;hostReason?:string;agentId?:string;model?:string;targets:string[];items:{index:number;disposition:string;basis:string}[]};
function pmReceipt(value:unknown,nodeId:string,callId:string):PMReceipt|undefined{
  if(!rec(value)||value.reviewCallId!==callId||value.reviewNodeId!==nodeId||!short(value.requestId,256)) return;
  const phase=value.phase;
  if(phase!=='requested'&&phase!=='decided'&&phase!=='unavailable')return;
  const action=value.action;
  if(phase==='decided'&&(!short(value.pmCallId,256)||!short(value.agentId,256)||!short(value.model,512)||
    (action!=='accept'&&action!=='rework'&&action!=='recheck'&&action!=='human')))return;
  return {requestId:short(value.requestId,256),phase,reason:short(value.reason),
    ...(phase==='decided'&&{action:action as PMReceipt['action'],agentId:short(value.agentId,256),model:short(value.model,512),quality:short(value.quality),cost:short(value.cost)}),
    hostReason:short(value.hostReason),targets:Array.isArray(value.targets)?value.targets.slice(0,32).map(s=>short(s,128)).filter(Boolean):[],
    items:Array.isArray(value.items)?value.items.slice(0,32).filter(rec).filter(i=>Number.isInteger(i.index)&&Number(i.index)>=0&&Number(i.index)<32&&
      ['fix','recheck','advisory','resolved','human'].includes(String(i.disposition))).map(i=>({index:Number(i.index),disposition:String(i.disposition),basis:short(i.basis)})):[]};
}

/** Read only a run's public projection. Never infer an affected owner from filenames / inputs,
 * do not search another call's messages, and never dispatch as a consequence of reading. */
export function publicReviewReceipts(run:RunFacts,events:readonly OrchestratorEvent[],pending:readonly ApprovalRecord[]) {
  const latest=new Map<string,Bound>(), requests=new Map<string,Bound>();
  const indexByCall=new Map<string,Extract<OrchestratorEvent,{type:'agent.usage'}>['record']>();
  const ambiguousCalls=new Set<string>();
  const scopes=new Map<string,{nodeId:string;graphVersion:number;at:string}>();
  const decisions=new Map<string,unknown>();
  for(let i=0;i<events.length;i++){
    const e=events[i]!;if(e.runId!==run.id)continue;
    if(e.type==='agent.usage'){
      const old=indexByCall.get(e.record.id);
      if(old&&(old.nodeId!==e.record.nodeId||old.agentId!==e.record.agentId))ambiguousCalls.add(e.record.id);
      indexByCall.set(e.record.id,e.record);continue;
    }
    if((e.type==='review.verdict'||e.type==='orchestrator.message')&&'decisionReceipt' in e&&rec(e.decisionReceipt)){
      const d=e.decisionReceipt;const key=JSON.stringify([d.reviewNodeId,d.reviewCallId]);
      if(typeof d.reviewNodeId==='string'&&typeof d.reviewCallId==='string'&&pmReceipt(d,d.reviewNodeId,d.reviewCallId))decisions.set(key,d);
    }
    if(e.type==='review.verdict'){
      // A stored recovery proposal can be refused by replay. Never replace a live approval
      // or say work was scheduled unless the reducer actually committed the reset boundary.
      if(e.recoveredApprovalId&&!run.reworkBoundaries?.some(x=>x.source==='review'&&x.id===(e.callId??e.nodeId)&&x.at===e.at))continue;
      if(e.verdict!=='changes_requested'){latest.delete(e.nodeId);continue;}
      latest.set(e.nodeId,{index:i,verdict:e,requestIds:new Set(),inAttempt:true});
    }else if(e.type==='node.started'||e.type==='node.reset'){
      const b=latest.get(e.nodeId);if(b)b.inAttempt=false;
    }else if(e.type==='review.escalated'&&e.record?.reworkOnly){
      const b=latest.get(e.nodeId);
      if(b?.inAttempt&&b.verdict.at===e.at&&e.record.runId===run.id&&e.record.nodeId===e.nodeId){
        b.requestIds.add(e.record.id);requests.set(e.record.id,b);
      }
    }else if(e.type==='approval.decided'&&e.decision==='handoff'&&e.nextRecord?.reworkOnly){
      const b=requests.get(e.approvalId),n=e.nextRecord;
      if(b&&n.runId===run.id&&n.nodeId===b.verdict.nodeId){b.requestIds.add(n.id);requests.set(n.id,b);}
    }else if(e.type==='supervisor.command'&&e.browserScope&&e.receipt.actor==='user'&&e.receipt.kind==='amend'){
      const proof=e.browserScope,r=e.receipt;
      // A proposal/rejected journal entry isn't a user-adopted scope. Confirm both the
      // applied reducer receipt and the actual live node contract (in case of later amendments).
      const contract=own(run.nodes,proof.nodeId)?run.nodes[proof.nodeId]?.acceptance:undefined;
      if(proof.unavailable==='chrome'&&proof.selected==='edge'&&r.nodeIds.includes(proof.nodeId)&&
        run.supervisor?.receipts.some(a=>a.requestId===r.requestId&&a.kind==='amend'&&a.actor==='user'&&a.graphVersion===r.graphVersion)&&
        contract?.some(t=>/用 Edge/.test(t)&&/截图/.test(t))&&!contract.some(t=>/Chrome/i.test(t)))
        scopes.set(proof.nodeId,{nodeId:proof.nodeId,graphVersion:r.graphVersion,at:e.at});
    }
  }
  const result=Object.create(null) as Record<string,PublicReviewReceipt>;
  for(const [nodeId,b] of latest){
    if(!own(run.nodes,nodeId))continue;
    const node=run.nodes[nodeId]!;if(node.type!=='review')continue;
    const approval=pending.find(a=>a.nodeId===nodeId&&a.reworkOnly&&a.runId===run.id);
    if(approval&&!b.requestIds.has(approval.id))continue;
    const v=b.verdict,id=v.callId,rawUsage=id?indexByCall.get(id):undefined;
    const usage=id&&!ambiguousCalls.has(id)&&rawUsage?.agentId===node.agentId&&rawUsage?.nodeId===nodeId&&rawUsage.outputBinding==='admission-v1'?rawUsage:undefined;
    const inputs=approval?.verifiedInputs??v.verifiedInputs;
    const ancestors=new Set<string>(),stack=[...node.dependsOn];
    while(stack.length){const n=stack.pop()!;if(ancestors.has(n)||!own(run.nodes,n))continue;ancestors.add(n);stack.push(...run.nodes[n]!.dependsOn);}
    const source=v.issues?.length?v.issues:undefined;
    // Only a single proven call can fill in a missing ISSUES envelope. The last public result
    // may be merely VERDICT, or the text may be split across journal chunks.
    const prior=!source&&usage?latestReviewRequest(events.slice(0,b.index+1),run.id,node):undefined;
    const rows=source??(prior?.verdict.callId===id&&prior?.body?parseReviewIssues(prior.body+'\nVERDICT: CHANGES_REQUESTED'):undefined)??[];
    const issues=rows.map(i=>({nodeId:i.nodeId,reason:i.reason,files:i.files??[],requiredChanges:i.requiredChanges??[],
      confirmedTarget:ancestors.has(i.nodeId)&&run.nodes[i.nodeId]?.type==='implement'&&(!inputs?.length||inputs.some(p=>p.nodeId===i.nodeId))}));
    const pm=id?pmReceipt(decisions.get(JSON.stringify([nodeId,id])),nodeId,id):undefined;
    result[nodeId]={at:v.at,...(!b.inAttempt&&!approval&&{historical:true as const}),...(approval&&{approvalId:approval.id}),...(id&&{callId:id}),agentId:node.agentId,
      ...(usage&&{bound:true,requestedModel:usage.requestedModel,reportedModel:usage.reportedModel}),
      issues,scopeNotes:[...scopes.values()].filter(s=>issues.some(i=>i.nodeId===s.nodeId&&/chrome/i.test([i.reason,...i.requiredChanges].join(' ')))),
      appliedTargets:!approval&&v.minimalRework&&run.reworkBoundaries?.some(x=>x.source==='review'&&x.id===(id??nodeId)&&x.at===v.at&&v.minimalRework!.nodeIds.every(t=>x.nodeIds.includes(t)))?v.minimalRework.nodeIds:[],...(pm&&{pm})};
  }
  return result;
}

export interface PublicReviewReceipt {
  at:string;historical?:boolean;approvalId?:string;callId?:string;bound?:boolean;agentId?:string;requestedModel?:string;reportedModel?:string;
  issues:{nodeId:string;reason:string;files:string[];requiredChanges:string[];confirmedTarget:boolean}[];
  scopeNotes:{nodeId:string;graphVersion:number;at:string}[];appliedTargets:string[];pm?:PMReceipt;
}
