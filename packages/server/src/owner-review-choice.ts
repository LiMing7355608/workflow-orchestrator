import {createHash} from 'node:crypto';
import {nodePublishedInputs,nodeControlVersion,planMinimalRework,previewNodeControl,isHeld,
  type RunFacts,type OrchestratorEvent,type ApprovalRecord,type OwnerReviewChoice} from '@orchestrator/core';
import {ownerTrialBasis} from './owner-trial-package.js';
import {arbitrationImpact,recheckKey,reviewArbitrationMaterial} from './review-arbitration.js';

const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export const hasOwnerReview=(r?:RunFacts)=>!!r&&Object.values(r.nodes).some(n=>n.ownerReviewGate);
export function reviewChoiceView(r:RunFacts,a:ApprovalRecord,events:readonly OrchestratorEvent[],guard:(ids:string[])=>string|undefined=()=>undefined){
 const g=a.ownerReview,n=r.nodes[a.nodeId];if(!g||!n||a.runId!==r.id||n.ownerReviewGate!==a.id)return;
 const p=g.receipt,inputs=a.verifiedInputs??[],version=nodeControlVersion(r);
 const sameInputs=inputs.length>0&&equal(inputs,nodePublishedInputs(r,n))&&inputs.every(i=>i.commit&&r.nodes[i.nodeId]?.publishedCommit===i.commit);
 const source=reviewArbitrationMaterial({run:r,review:n,inputs,verdict:g.verdict??'changes_requested',callId:g.callId,cwd:''},events);
 const settled=!!p?.pmCallId&&events.some(e=>e.type==='agent.usage'&&e.runId===r.id&&e.record.id===p.pmCallId&&
   e.record.agentId===p.agentId&&e.record.requestedModel===p.model&&(!e.record.reportedModel||e.record.reportedModel===p.model)&&
   e.record.status==='completed'&&e.record.outputBinding==='admission-v1'&&!e.record.nodeId&&['plan','amend'].includes((e.record as typeof e.record & {activityRole?:string}).activityRole??''));
 const posted=!!p&&events.some(e=>e.type==='orchestrator.message'&&e.runId===r.id&&e.role==='orchestrator'&&equal(e.decisionReceipt,p));
 const exactPM=p?.phase==='decided'&&p.reviewCallId===g.callId&&p.reviewNodeId===n.id&&posted&&settled;
 const hardBlock=!r.supervisor||r.completedAt||r.supervisor.awaitingConfirmation||!sameInputs||version!==g.graphVersion||n.verdict!==(g.verdict??'changes_requested')||
   !source||!equal(source.issues,g.issues)?'冻结版本或原始审查证据已变化，未修改。': !exactPM?'尚无可核实的编排器分析回执，未安排重跑。':undefined;
 const action=p?.action, roots=action==='recheck'?[n.id]:action==='rework'?p!.targets:[];
 const plan=action==='recheck'?previewNodeControl(r,{kind:'reset_node',scope:'self',nodeId:n.id,reason:p!.reason}):
   action==='rework'?planMinimalRework(r,n.id,roots):undefined;
 const touched=[...new Set([...(plan?.reset??[]),...(plan?.revalidate??[])])];
 const fingerprint=action==='recheck'?recheckKey(n.id,inputs):undefined;
 let rerunBlock=hardBlock||p?.hostReason;
 if(!rerunBlock&&(!roots.length||!plan))rerunBlock='编排器没有推荐可重跑的节点。';
 if(!rerunBlock&&action==='rework')rerunBlock=arbitrationImpact(r,n,events,roots,inputs);
 if(!rerunBlock&&fingerprint&&(r.reworkBoundaries?.some(x=>x.id===fingerprint)||(n.reviewRounds??0)>n.maxAttempts))rerunBlock='同一输入已复核或已达到复验预算。';
 if(!rerunBlock&&(plan?.active.length||touched.some(id=>r.nodes[id]?.controlHold||isHeld(r,id)||id!==n.id&&r.nodes[id]?.ownerReviewGate)))rerunBlock='关联节点正在运行、暂缓或有其他待决审查。';
 if(!rerunBlock)rerunBlock=guard(touched);
 // Stable across ordinary polling/usage events but scope, paused state, versions and guard conditions all bind the click.
 const token=hash(['owner-review-v1',r.id,n.id,a.id,g,version,inputs,r.pausedAt??null,n.controlEpoch??0,roots,plan?.reset,plan?.revalidate,
   touched.map(id=>[id,r.nodes[id]?.controlEpoch??0,r.nodes[id]?.publishedCommit??null,r.nodes[id]?.finishedAt??null]),
   hardBlock??null,rerunBlock??null]);
 const trial=ownerTrialBasis(r,a);
 const facts={decisionToken:a.ownerChoice?.token,...(trial&&{trial:{gateId:trial.gateId,mergeId:trial.mergeId,projection:trial.projection,stage:a.ownerTrial?.stage??'pending',package:a.ownerTrial?.package}}),token,approvalId:a.id,graphVersion:version,reviewCallId:g.callId,requestId:p?.requestId??a.id,pmCallId:p?.pmCallId,
   reviewer:source?.model??source?.agentId,pm:p?.model,reason:p?.hostReason??p?.reason??'未收到编排器回执。',quality:p?.quality,cost:p?.cost,
   issues:g.issues.map((issue,index)=>({nodeId:issue.nodeId,reason:issue.reason,basis:p?.items?.find(x=>x.index===index)?.basis})),
   roots,reset:plan?.reset??[],revalidate:plan?.revalidate??[],canRerun:!rerunBlock,canWaive:!hardBlock,rerunBlock,hardBlock,
   outcome:a.ownerChoice?.kind,originalVerdict:g.verdict??'changes_requested'};
 return {view:facts,choice:(kind:'rerun'|'waive'):OwnerReviewChoice=>({kind,token,requestId:facts.requestId,
   reviewCallId:g.callId,...(p?.pmCallId&&{pmCallId:p.pmCallId}),graphVersion:version,
   roots:kind==='waive'?[]:roots,reset:kind==='waive'?[]:facts.reset,revalidate:kind==='waive'?[]:facts.revalidate,
   ...(kind==='rerun'&&fingerprint&&{fingerprint}),scope:kind==='waive'?'conditional-only':'formal-rerun'})};
}
