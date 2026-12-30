import type { ApprovalRecord, BaseEvent, NodeFacts, ProjectState, RunFacts } from './types.js';
import type { SupervisorActor, SupervisorReceipt } from './supervision.js';
import { archivedSupervisorNode } from './supervision.js';
import { grantedModel } from './model-grants.js';

export type ControlScope = 'self'|'downstream';
type Target = {nodeId:string;reason:string};
export type NodeControlCommand = Target & (
  {kind:'set_node_status';status:'completed'|'uncompleted'|'failed'|'skipped'} |
  {kind:'reset_node';scope?:ControlScope;holdAfter?:boolean} | {kind:'retry_node'|'hold_node'|'release_node'} |
  {kind:'reassign_node';agentId:string;modelSlot?:string}
);
export type NodeControlEvent = BaseEvent & {type:'node.controlled';actor:SupervisorActor;requestId:string;
  fingerprint:string;expectedGraphVersion:number;command:NodeControlCommand};
export type CompletionFact = {mode:'manual_user'|'manual_pm'|'skipped'|'agent';actor:'user'|'pm'|'agent';at:string;reason:string};
export type ControlReceipt = Omit<SupervisorReceipt,'kind'> & {kind:SupervisorReceipt['kind']|NodeControlCommand['kind'];resetIds?:string[]};
export interface ControlPreview {extraReview?:string;reset:string[];preserved:string[];revalidate:string[];approvals:string[];active:string[]}
export type ReviewIssue = {nodeId:string;reason:string;files:string[];requiredChanges:string[]};
export type ReworkSelection = {nodeIds:string[];scope?:ControlScope;requestReReview?:boolean};
export const nodeControlVersion = (run:RunFacts) => run.supervisor?.graphVersion ?? run.controlVersion ?? 1;
export const nodeControlReceipt = (run:RunFacts,actor:SupervisorActor,requestId:string) =>
  run.controlReceipts?.find(r=>r.actor===actor && r.requestId===requestId) ??
  run.supervisor?.receipts.find(r=>r.actor===actor && r.requestId===requestId);
export function descendants(run:RunFacts, roots:string[]):Set<string> {
  const outgoing=new Map<string,string[]>();
  for(const id of run.nodeOrder) for(const dep of run.nodes[id]?.dependsOn??[]) {
    const next=outgoing.get(dep); if(next)next.push(id); else outgoing.set(dep,[id]);
  }
  const seen=new Set(roots), queue=[...roots];
  for(let i=0;i<queue.length;i++)for(const id of outgoing.get(queue[i]!)??[])
    if(!seen.has(id)){seen.add(id);queue.push(id);}
  return seen;
}
const protectedNode=(n:NodeFacts) => n.type==='review'||n.type==='approval'||n.action==='merge';
const executing=(n:NodeFacts)=>!!n.startedAt&&!n.finishedAt&&n.type!=='approval'&&!n.escalated;
const hasOutcome=(n:NodeFacts)=>!!(n.startedAt||n.finishedAt||n.failureReason||n.verdict||n.delivery||n.publication||n.recovery||n.interruptedAt);
function impact(run:RunFacts,targets:string[],scope:ControlScope):ControlPreview {
  const closure=descendants(run,targets), selected=new Set(targets);
  const seen=run.nodeOrder.filter(id=>closure.has(id));
  const reset=scope==='downstream'?seen:seen.filter(id=>selected.has(id));
  const revalidate=seen.filter(id=>!selected.has(id)&&protectedNode(run.nodes[id]!));
  const touched=new Set([...reset,...revalidate]);
  return {reset,revalidate,preserved:run.nodeOrder.filter(id=>!touched.has(id)&&!!run.nodes[id]?.finishedAt),
    approvals:seen.filter(id=>run.nodes[id]?.type==='approval'||run.nodes[id]?.escalated),
    active:seen.filter(id=>executing(run.nodes[id]!))};
}
export function previewNodeControl(run:RunFacts,cmd:NodeControlCommand):ControlPreview {
  if(cmd.kind==='hold_node'||cmd.kind==='release_node'||cmd.kind==='reassign_node') return {
    reset:[],preserved:[],revalidate:[],approvals:[],active:run.nodes[cmd.nodeId]&&executing(run.nodes[cmd.nodeId]!)?[cmd.nodeId]:[]};
  return impact(run,[cmd.nodeId],cmd.kind==='reset_node'?cmd.scope??'self':'self');
}
// The gate must be downstream of *every* target. Never guess from filenames,
// topological order, or the last implementation to happen to finish.
export function planMinimalRework(run:RunFacts,gateId:string,targets:string[],scope:ControlScope='self',requestReReview=false):ControlPreview|undefined {
  if (!Object.hasOwn(run.nodes,gateId)||!Array.isArray(targets)||!targets.length||new Set(targets).size!==targets.length||
    !['self','downstream'].includes(scope)||targets.some(id=>!Object.hasOwn(run.nodes,id)||run.nodes[id]?.type!=='implement'||
      archivedSupervisorNode(run,id)||!descendants(run,[id]).has(gateId)))return;
  const plan=impact(run,targets,scope);
  if(requestReReview && run.nodes[gateId]?.type==='approval'){
    const covered=plan.revalidate.some(id=>run.nodes[id]?.type==='review'&&descendants(run,[id]).has(gateId)&&
      targets.every(target=>descendants(run,[target]).has(id)));
    if(!covered){
      if(!reworkReviewer(run))return;
      let id='rework-review-v'+(nodeControlVersion(run)+1),index=0;
      while(Object.hasOwn(run.nodes,id))id='rework-review-v'+(nodeControlVersion(run)+1)+'-'+(++index);
      plan.extraReview=id;
    }
  }
  return plan;
}
function reworkReviewer(run:RunFacts){
  if(run.modelGrants){
    const grant=run.modelGrants.review[0];if(!grant)return;
    return {agentId:grant.agentId,modelSlot:'R1',...(run.meetingTeam?.length?{meetingRoleId:'general'}:{})};
  }
  const existing=run.nodeOrder.map(id=>run.nodes[id]).find(n=>n?.type==='review' && n.agentId);
  const agentId=run.reviewAgentId??existing?.agentId;if(agentId)return {agentId};
}
/** A user-requested extra review is only inserted for an approval that has
 * no common covering review. Never invent a reviewer or waive an existing one. */
export function addOptionalReReview(run:RunFacts,gateId:string,plan:ControlPreview,roots:string[],reason:string){
  if(!plan.extraReview)return;
  const reviewer=reworkReviewer(run);if(!reviewer)throw Error('没有本轮授权的复审执行器');
  const id=plan.extraReview;
  const downstream = descendants(run, roots);
  const retained = plan.preserved.filter(key => downstream.has(key) &&
    run.nodes[key]?.type === 'implement' && descendants(run, [key]).has(gateId));
  const review:NodeFacts={id,type:'review',title:'定点返工复审',description:reason,dependsOn:[...roots,...retained],files:[],
    ...reviewer,attempts:0,maxAttempts:2};
  run.nodeOrder=[...run.nodeOrder,id];run.nodes[id]=review;
  const gate=run.nodes[gateId]!;
  run.nodes[gateId]={...gate,dependsOn:[...gate.dependsOn,id]};
}

export function validateNodeControl(run:RunFacts,cmd:NodeControlCommand,actor:SupervisorActor):string|undefined {
  if(!cmd||!['user','pm'].includes(actor)||actor==='pm'&&!run.supervisor) return '该操作没有获授权的操作者。';
  if(!run.frozenAt||run.completedAt||run.pausedAt||run.supervisor?.awaitingConfirmation) return '请先开工或恢复本轮；已交付版本不可改写。';
  if(!Object.hasOwn(run.nodes,cmd.nodeId)||archivedSupervisorNode(run,cmd.nodeId))return '节点不存在或属于已归档的交付。';
  if(typeof cmd.reason!=='string'||!cmd.reason.trim()||cmd.reason.length>4000)return '请提供有效原因。';
  const n=run.nodes[cmd.nodeId]!;
  switch(cmd.kind){
    case 'set_node_status':
      if(!['completed','failed','uncompleted','skipped'].includes(cmd.status))return '未知状态。';
      // PM prose is not an execution receipt. Executable implementation and
      // review nodes may only become completed through the runner/ACP path,
      // which supplies delivery and verification evidence.
      if(cmd.status==='completed' && actor==='pm' && (n.type==='implement'||n.type==='review'))
        return 'PM/manual completion requires a runner receipt and verified delivery evidence';
      if(n.action==='checkpoint' && cmd.status!=='uncompleted' && n.dependsOn.some(id=>!run.nodes[id]?.finishedAt||run.nodes[id]?.failureReason))
        return '检查点的上游节点尚未完成。';
      if(protectedNode(n))return '审查、人工审批和发布必须通过专用流程。';
      if(cmd.status==='completed' && n.finishedAt&&!n.failureReason&&!n.completion?.mode.startsWith('manual')&&n.completion?.mode!=='skipped')
        return '节点已由执行器完成，无需覆盖原始事实。';
      break;
    case 'reset_node':
      if(cmd.holdAfter!==undefined&&typeof cmd.holdAfter!=='boolean')return '暂缓参数无效。';
      if(cmd.scope!==undefined&&!['self','downstream'].includes(cmd.scope))return '重置范围无效。';break;
    case 'retry_node': if(!n.failureReason&&!n.interruptedAt&&!n.finishedAt)return '尚无可重新执行的尝试。';break;
    case 'hold_node': if(n.finishedAt||n.controlHold||run.supervisor?.holds[n.id])return '节点已完成或已暂停。';break;
    case 'release_node': if(!n.controlHold&&!run.supervisor?.holds[n.id])return '节点没有暂停。';break;
    case 'reassign_node':
      if((n.type!=='implement'&&n.type!=='review')||n.finishedAt||n.failureReason||n.publication)return '请先重置可执行节点再换人。';
      if(typeof cmd.agentId!=='string'||!cmd.agentId.trim()||cmd.agentId.length>128||
        (cmd.modelSlot!==undefined&&(typeof cmd.modelSlot!=='string'||!cmd.modelSlot||cmd.modelSlot.length>128)))return '负责人或模型槽无效。';
      if(run.modelGrants ? !grantedModel(run.modelGrants,{...n,agentId:cmd.agentId,modelSlot:cmd.modelSlot??n.modelSlot}) : cmd.modelSlot!==undefined)
        return '负责人或模型槽不在本轮授权中。';
      break;
    default:return '未知操作。';
  }
  const p=previewNodeControl(run,cmd);
  if([...p.reset,...p.revalidate].some(id=>archivedSupervisorNode(run,id)))return '影响范围包含已归档的交付。';
  if(actor==='pm' && [...p.reset,...p.revalidate].some(id=>{
    const v=run.nodes[id]!;
    // A real human rejection authorizes revisiting its inputs, never fabricating approval.
    return !!v.mergeReceipt || v.type==='approval' && hasOutcome(v) &&
      !(v.pmReworkRequestedAt && v.failureReason && (cmd.kind==='reset_node'||cmd.kind==='retry_node'));
  })) return '涉及已开始的人工审批或发布，请由用户确认。';
  if(p.active.length)return '请先停止正在执行的节点：'+p.active.join('、');
}
function clearOutcome(n:NodeFacts,at:string,reason:string,roots:string[],retry:boolean):NodeFacts {
  return {...n,ownerReviewGate:undefined,externalImplementation:undefined,externalReview:undefined,startedAt:undefined,finishedAt:undefined,completion:undefined,verdict:undefined,failureReason:undefined,
    interruptedAt:undefined,escalated:undefined,handoff:undefined,dispatch:undefined,verification:undefined,artifactBytes:undefined,
    artifactFiles:undefined,delivery:undefined,publishedCommit:undefined,publication:undefined,verifiedInputs:undefined,
    pmReworkRequestedAt:undefined,recovery:undefined,mergeReceipt:undefined,mergedBranch:undefined,controlEpoch:(n.controlEpoch??0)+1,
    attempts:n.attempts+Number(retry),evidenceStale:{nodeIds:roots,at,reason}};
}
/** Resets change which facts are current. Original artifacts, verdicts and
 * approval decisions stay in the append-only log. Mark supersession separately. */
export function applyRework(run:RunFacts,approvals:ApprovalRecord[],plan:ControlPreview,
  roots:string[],at:string,reason:string):ApprovalRecord[] {
  const reset=new Set(plan.reset), recheck=new Set(plan.revalidate);
  for(const id of new Set([...reset,...recheck])){
    const node=run.nodes[id]!;
    run.nodes[id]=clearOutcome(node,at,reason,roots,reset.has(id)&&roots.includes(id)&&hasOutcome(node));
  }
  const invalid=new Set(plan.approvals);
  return approvals.map(a=>a.runId===run.id&&invalid.has(a.nodeId)&&!a.supersededAt?
    {...a,status:a.status==='pending'?'superseded':a.status,supersededAt:at}:a);
}
export function applyNodeControl(state:ProjectState,e:NodeControlEvent):ProjectState {
  const before=state.runs[e.runId],cmd=e.command;
  if(!before||e.expectedGraphVersion!==nodeControlVersion(before)||!e.requestId||!e.fingerprint||
    nodeControlReceipt(before,e.actor,e.requestId)||validateNodeControl(before,cmd,e.actor))return state;
  const run={...before,nodes:{...before.nodes}}, plan=previewNodeControl(run,cmd);
  let approvals=state.approvals;
  if(plan.reset.length)approvals=applyRework(run,approvals,plan,[cmd.nodeId],e.at,cmd.reason);
  const n={...run.nodes[cmd.nodeId]!};run.nodes[cmd.nodeId]=n;
  switch(cmd.kind){
    case 'set_node_status':
      if(cmd.status!=='uncompleted') {
        n.finishedAt=e.at;
        if(!hasOutcome(before.nodes[n.id]!))delete n.evidenceStale;
        n.completion={mode:cmd.status==='skipped'?'skipped':e.actor==='pm'?'manual_pm':'manual_user',actor:e.actor,at:e.at,reason:cmd.reason};
        if(cmd.status==='failed')n.failureReason=cmd.reason;
      }
      break;
    case 'reset_node':if(cmd.holdAfter)n.controlHold=cmd.reason;break;
    case 'hold_node':n.controlHold=cmd.reason;break;
    case 'release_node':delete n.controlHold;break;
    case 'reassign_node':
      n.agentId=cmd.agentId;n.modelSlot=cmd.modelSlot??n.modelSlot;
      n.nativeSessionId=undefined;n.nativeSessionAgentId=undefined;delete n.nativeDispatch;n.lastResumeSessionId=undefined;n.sessionStartAttempt=n.attempts;
      n.controlEpoch=(n.controlEpoch??0)+1;break;
  }
  // Track current governance decisions independently of the outcome. Failed
  // and uncompleted are audit facts too, not synthetic executor calls.
  n.lastControl={actor:e.actor,at:e.at,kind:cmd.kind,reason:cmd.reason,...(cmd.kind==='set_node_status'?{status:cmd.status}:{})};
  const version=e.expectedGraphVersion+1;
  const receipt:ControlReceipt={kind:cmd.kind,actor:e.actor,at:e.at,requestId:e.requestId,fingerprint:e.fingerprint,
    graphVersion:version,deliveryVersion:run.supervisor?.deliveryVersion??1,nodeIds:[cmd.nodeId],reason:cmd.reason,...(plan.reset.length?{resetIds:[...new Set([...plan.reset,...plan.revalidate])]}:{})};
  run.controlVersion=version;run.controlReceipts=[...(run.controlReceipts??[]),receipt];
  if(run.supervisor){
    const holds={...run.supervisor.holds};
    if(cmd.kind==='release_node'||cmd.kind==='set_node_status'&&cmd.status!=='uncompleted'){delete n.controlHold;delete holds[n.id];}
    if(cmd.kind==='hold_node'||cmd.kind==='reset_node'&&cmd.holdAfter)holds[n.id]=cmd.reason;
    run.supervisor={...run.supervisor,graphVersion:version,holds};
  } else if(cmd.kind==='set_node_status'&&cmd.status!=='uncompleted')delete n.controlHold;
  return {...state,runs:{...state.runs,[run.id]:run},approvals};
}
