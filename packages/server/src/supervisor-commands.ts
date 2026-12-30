import { createHash } from 'node:crypto';
import { partialDeliveryFailure, retryableFailedNode, pausedFinalDeliveryReady } from '@orchestrator/core';
import {missingDelivery} from './partial-evidence.js';
import { nodeControlVersion, nodeControlReceipt, previewNodeControl, validateNodeControl, type NodeControlCommand, type ControlReceipt, supervisedAcceptanceCaseOwners, isRunSettled, supervisorNodeLocked, supervisorReceipt, type AgentProfile, type DagAmendment,
  type OrchestratorEvent, type RunFacts, type SupervisorReceipt,
  deriveNodeStatus, activeNodes, writeScopeConflict, isHeld, supervisorPhaseBlock } from '@orchestrator/core';
import { dagNodeSchema, validateDag, type DagNode } from '@orchestrator/planner';
import { z } from 'zod';
import { dagFromFacts, diffDag } from './amend.js';
import { missingApplicationMerges, missingEntryMessage } from './application-integrity.js';
import { expectationApplies } from './field-check.js';
import type { RunStore } from './store.js';

const nodeId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).refine(k=>!(k in Object.prototype));
const ids = z.array(nodeId).min(1).max(100).refine(a=>new Set(a).size===a.length);
const reason = z.string().trim().min(1).max(2000);
const version = z.string().regex(/^[1-9]\d{0,8}$/);
const node = dagNodeSchema.extend({id:nodeId}).strict();
const patch = dagNodeSchema.pick({title:true,description:true,agentId:true,modelSlot:true,dependsOn:true,
  files:true,acceptance:true,deliverables:true,maxAttempts:true}).partial().strict();
const operations = z.array(z.discriminatedUnion('kind',[
  z.object({kind:z.literal('add'),node}).strict(),
  z.object({kind:z.literal('update'),nodeId,patch}).strict(),
  z.object({kind:z.literal('remove'),nodeId}).strict(),
])).max(100);
const previewToken=z.string().regex(/^[a-f0-9]{64}$/);
const scope=z.enum(['self','downstream']);
const point=z.object({x:z.number().finite().min(-1000000).max(1000000),y:z.number().finite().min(-1000000).max(1000000)}).strict();
export const resetPreviewSchema=z.object({nodeIds:ids,scope,expectedGraphVersion:z.number().int().positive(),approvalNodeId:nodeId.optional(),requestReReview:z.boolean().optional()}).strict();
export const supervisorCommandSchema = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('hold'),nodeIds:ids,reason}).strict(),
  z.object({kind:z.literal('complete'),nodeId,reason}).strict(),
  z.object({kind:z.literal('release'),nodeIds:ids,reason,expectedHoldReason:reason.optional()}).strict(),
  z.object({kind:z.literal('set_node_status'),nodeId,status:z.enum(['completed','incomplete','uncompleted','failed','skipped']),reason}).strict(),
  z.object({kind:z.literal('reset_node'),nodeId,scope,reason,holdAfter:z.boolean().optional(),previewToken:previewToken.optional()}).strict(),
  z.object({kind:z.literal('retry_node'),nodeId,scope:scope.optional(),reason,previewToken:previewToken.optional()}).strict(),
  z.object({kind:z.literal('reassign_node'),nodeId,agentId:z.string().trim().min(1).max(128),modelSlot:dagNodeSchema.shape.modelSlot,reason}).strict(),
  z.object({kind:z.literal('amend'),operations,preserveHolds:z.literal(true).optional(),positions:z.record(nodeId,point).refine(v=>Object.keys(v).length<=500).optional(),reason}).strict(),
  z.object({kind:z.literal('rescue'),nodeId,reason,instructions:z.string().trim().min(1).max(1200).optional(),
    agentId:z.string().trim().min(1).max(128).optional(),modelSlot:dagNodeSchema.shape.modelSlot}).strict(),
  z.object({kind:z.literal('dispatch_node'),nodeId,reason}).strict(),
  z.object({kind:z.literal('confirm'),deliveryVersion:version}).strict(),
  z.object({kind:z.literal('extend'),deliveryVersion:version,nodes:z.array(node).min(1).max(96),reason}).strict(),
]);
export const supervisorEnvelope = z.object({requestId:z.string().min(1).max(150).regex(/^[\w:.-]+$/),
  expectedGraphVersion:z.number().int().positive(),expectedNodeToken:previewToken.optional(),command:supervisorCommandSchema}).strict();
type Command = z.infer<typeof supervisorCommandSchema>;
type Envelope = z.infer<typeof supervisorEnvelope>;
export class SupervisorConflict extends Error {
  constructor(readonly status:number, readonly code:string,message:string){ super(message); }
}
function reject(code:string,message:string,status=409):never {throw new SupervisorConflict(status,code,message);}

interface Deps {
  store:RunStore; now:()=>string; catalog:()=>AgentProfile[];
  acquire:(id:string)=>Promise<()=>void>; busy:(id:string,nodeId:string)=>boolean;
  paused:(id:string)=>boolean;
  checkDelivery?: (run: RunFacts) => Promise<string | undefined>;
  checkWorkspace?:(run:RunFacts,nodes:string[],reason?:string,cleanupPaths?:readonly string[])=>Promise<string|undefined>;
  retryEvidence:(run:RunFacts,id:string)=>Promise<{allowed:boolean;blockReason?:string}>;
  schedule:(id:string)=>void;
  /** Start one ready node now. The host owns the executor; the command only
   * publishes the intent, so this is called after the receipt is durable. */
  dispatch?:(id:string,nodeId:string)=>void;
}

/** Status wording used when a start request is refused. The reason has to name
 * the fact the PM could not see, not a generic failure. */
const nodeStatusText:Record<string,string>={pending:'依赖未满足',ready:'就绪',running:'执行中',
  completed:'已完成',failed:'失败',waiting_approval:'等待审批',retry:'待重做',stopped:'已停止'};
// A graph revision is not an attempt revision. Bind the confirmation to current
// evidence and approval identities of the *affected* nodes, not unrelated work.
function nodeToken(run:RunFacts,id:string){
  const n=run.nodes[id];if(!n)return;
  return createHash('sha256').update(JSON.stringify([run.id,id,n.controlEpoch,n.attempts,n.startedAt,n.finishedAt,n.interruptedAt,
    n.failureReason,n.verdict,n.completion,n.publishedCommit,n.publication?.commit,n.delivery?.revision,n.mergeReceipt?.commit,n.verifiedInputs,n.evidenceStale])).digest('hex');
}
const tokensBySnapshot=new WeakMap<RunFacts,Readonly<Record<string,string>>>();
export function nodeTokens(run:RunFacts){
  const found=tokensBySnapshot.get(run);if(found)return found;
  const tokens=Object.fromEntries(run.nodeOrder.filter(id=>Object.hasOwn(run.nodes,id)).map(id=>[id,nodeToken(run,id)!]));
  tokensBySnapshot.set(run,tokens);return tokens;
}
export function impactToken(run:RunFacts,nodeIds:string[],scope:'self'|'downstream',busy:Deps['busy'],store:RunStore,gateId?:string,requestReReview?:boolean) {
  const preview=previewControlImpact(run,nodeIds,scope,busy);
  const touched=new Set([...preview.resetNodeIds,...preview.staleEvidence,...preview.affectedApprovals]);
  const evidence=[...touched].sort().map(id=>{const n=run.nodes[id]!;return [id,n.startedAt,n.finishedAt,n.attempts,n.controlEpoch,
    n.interruptedAt,n.failureReason,n.publishedCommit,n.publication?.commit,n.delivery?.revision,n.mergeReceipt?.commit,n.verifiedInputs,n.verdict,n.completion,n.evidenceStale];});
  const approvals=store.snapshot.approvals.filter(a=>a.runId===run.id&&touched.has(a.nodeId)).map(a=>[a.id,a.status,a.supersededAt,a.verifiedInputs]);
  return createHash('sha256').update(JSON.stringify([run.id,nodeControlVersion(run),[...nodeIds].sort(),scope,gateId??null,gateId?requestReReview??true:null,preview,evidence,approvals])).digest('hex');
}
function currentHolds(run:RunFacts):Record<string,string>{
  return {...Object.fromEntries(Object.values(run.nodes).filter(n=>n.controlHold).map(n=>[n.id,n.controlHold!])),...run.supervisor?.holds};
}
export function previewControlImpact(run:RunFacts,nodeIds:string[],scope:'self'|'downstream',busy:(id:string,node:string)=>boolean){
  const previews=nodeIds.map(nodeId=>previewNodeControl(run,{kind:'reset_node',nodeId,scope,reason:'preview'}));
  const collect=(k:'reset'|'revalidate'|'approvals'|'active')=>Array.from(new Set(previews.flatMap(p=>p[k])));
  const resetNodeIds=collect('reset'), staleEvidence=collect('revalidate'), affectedApprovals=collect('approvals');
  const runningNodeIds=[...new Set([...collect('active'),...[...resetNodeIds,...staleEvidence].filter(n=>busy(run.id,n))])];
  return {resetNodeIds,retainedNodeIds:run.nodeOrder.filter(id=>!resetNodeIds.includes(id)&&!staleEvidence.includes(id)),staleEvidence,affectedApprovals,runningNodeIds};
}
export function supervisorView(run:RunFacts) {
  const s=run.supervisor;
  return {enabled:Boolean(s),graphVersion:nodeControlVersion(run),positions:run.canvasPositions??{},
    nodeTokens:nodeTokens(run),
    holds:Object.entries(currentHolds(run)).map(([nodeId,reason])=>({nodeId,reason})),
    awaitingConfirmation:s?.awaitingConfirmation??false,
    deliveryVersion:s?String(s.deliveryVersion):undefined,
    deliveries:s?.deliveries.map(d=>({...d,version:String(d.version)}))??[],
    receipts:[...(s?.receipts??[]),...(run.controlReceipts??[])].sort((a,b)=>a.graphVersion-b.graphVersion).slice(-50).map(({fingerprint:_fingerprint,...receipt})=>receipt)};
}
function makeExtension(run:RunFacts,requested:DagNode[]) {
  const number=run.supervisor!.deliveryVersion+1;
  const prior=Object.values(run.nodes).filter(n=>n.action==='merge'&&n.finishedAt&&!n.failureReason);
  const latest=prior.at(-1);
  const nodes:DagNode[]=requested.map(n=>({...n,dependsOn:[...n.dependsOn]}));
  if(nodes.every(n=>n.type==='implement')){
    const prefix='delivery-v'+number+'-';
    const priorReviewer=Object.values(run.nodes).reverse().find(n=>n.type==='review');
    const review=priorReviewer?.agentId??run.reviewAgentId??run.modelGrants?.review[0]?.agentId;
    if(!review)reject('reviewer_required','追加交付须指定审查 Agent，或提交完整的新版交付链。',422);
    const common={files:[],description:'',maxAttempts:3};
    nodes.push({...common,id:prefix+'review',type:'review',title:'复审第 '+number+' 版交付',agentId:review,
      acceptance:['确认本版所有新增及变更的验收条件均有证据。'],
      ...(run.modelGrants?{modelSlot:priorReviewer?.modelSlot??'R1'}:{}),
      ...(run.meetingTeam?.length?{meetingRoleId:priorReviewer?.meetingRoleId??'general'}:{}),dependsOn:requested.map(n=>n.id)},
      {...common,id:prefix+'approval',type:'approval',title:'人工审批第 '+number+' 版交付',dependsOn:[prefix+'review']},
      {...common,id:prefix+'merge',type:'route',action:'merge',title:'发布第 '+number+' 版',dependsOn:[prefix+'approval']});
  }
  if(new Set(nodes.map(n=>n.id)).size!==nodes.length || nodes.some(n=>Object.hasOwn(run.nodes,n.id)))
    reject('existing_id','追加必须使用全新的节点编号。',422);
  const added=new Map(nodes.map(n=>[n.id,n]));
  // An old approved task must never suffice to approve new work. All new work
  // must be on a fresh implement → review → approval → delivery path.
  const parents=(id:string):Set<string>=>{const seen=new Set<string>(),stack=[...(added.get(id)?.dependsOn??[])];
    while(stack.length){const k=stack.pop()!;if(seen.has(k)||!added.has(k))continue;seen.add(k);stack.push(...added.get(k)!.dependsOn);}return seen;};
  const merges=nodes.filter(n=>n.action==='merge'), work=nodes.filter(n=>n.type==='implement');
  if(!work.length||merges.length!==1)reject('invalid_delivery_chain','新版需要实施节点和一个新的集成交付节点。',422);
  const chain=parents(merges[0]!.id),reviews=new Set<string>();
  for(const n of nodes)if(n.type==='approval' && chain.has(n.id))for(const p of parents(n.id))if(added.get(p)?.type==='review')reviews.add(p);
  if(work.some(n=>![...reviews].some(r=>parents(r).has(n.id)))||nodes.some(n=>n!==merges[0]&&!chain.has(n.id)))
    reject('invalid_delivery_chain','所有新实施必须先复审、再由人审批、最后纳入新交付。',422);
  if(latest)for(const n of work)if(!n.dependsOn.includes(latest.id))n.dependsOn.push(latest.id);
  return nodes;
}
function downstreamIds(run:RunFacts,nodeId:string):string[] {
  const seen=new Set<string>(),queue=[nodeId];
  for(let i=0;i<queue.length;i++)for(const id of run.nodeOrder){
    if(seen.has(id)||id===nodeId)continue;
    if(run.nodes[id]?.dependsOn.includes(queue[i]!)){seen.add(id);queue.push(id);}
  }
  return [...seen];
}
function retryableAmendNodes(run:RunFacts,c:Extract<Command,{kind:'amend'|'extend'}>,deps:Pick<Deps,'busy'>,actor:'user'|'pm'):Set<string> {
  if(actor!=='pm'||c.kind!=='amend')return new Set();
  const ids=new Set<string>();
  for(const op of c.operations)if(op.kind==='update' && retryableFailedNode(run,op.nodeId)){
    // A scope correction must not invalidate an already-attempted successor.
    if(deps.busy(run.id,op.nodeId) || downstreamIds(run,op.nodeId).some(id=>supervisorNodeLocked(run,id)))
      continue;
    ids.add(op.nodeId);
  }
  return ids;
}
function amendments(run:RunFacts,c:Extract<Command,{kind:'amend'|'extend'}>,deps:Pick<Deps,'catalog'|'busy'>,actor:'user'|'pm',retryNodes=new Set<string>()):DagAmendment[] {
  const current=dagFromFacts(run);
  const next={...current,nodes:current.nodes.map(n=>({...n}))};
  const changed=new Set<string>();
  if(c.kind==='extend'){
    const extra=makeExtension(run,c.nodes); next.nodes.push(...extra); extra.forEach(n=>changed.add(n.id));
  }else{
    for(const op of c.operations){
      const id=op.kind==='add'?op.node.id:op.nodeId;
      if(changed.has(id))reject('duplicate_operation','一批命令内同一节点只能修改一次。',422);
      changed.add(id);
      if(op.kind==='add'){
        if(!['implement','review'].includes(op.node.type)||Object.hasOwn(run.nodes,id)||run.amendments?.some(a=>a.kind==='remove-node'&&a.nodeId===id))reject('invalid_add','请为实施或审查任务使用全新编号；已删除节点的编号不可复用。',422);
        next.nodes.push(op.node);
      }else{
        const old=next.nodes.find(n=>n.id===id);
        if(!old)reject('unknown_node','节点不存在。',404);
        const retryingFailed=retryNodes.has(id) && retryableFailedNode(run,id);
        if((supervisorNodeLocked(run,id)&&!retryingFailed)||deps.busy(run.id,id))reject('node_started','节点已开始或已被派发。');
        if(op.kind==='remove'){
          if(old.type==='approval'||old.action==='merge'||old.type==='route')reject('protected_gate','不能删除审批或交付控制节点。',422);
          next.nodes=next.nodes.filter(n=>n.id!==id);
          continue;
        }
        if((old.type==='approval'||old.action==='merge') && op.patch.dependsOn && old.dependsOn.some(x=>!op.patch.dependsOn!.includes(x)))
          reject('protected_gate','不能移除既有审批或交付依赖。',422);
        Object.assign(old,op.patch);
      }
    }
  }
  if(c.kind==='amend'){
    // Preserving only the direct edge is not enough: an intermediate route
    // can otherwise sever a previously approved review/approval path.
    const ancestry=(nodes:DagNode[],id:string)=>{
      const byId=new Map(nodes.map(n=>[n.id,n])),seen=new Set<string>(),stack=[id];
      while(stack.length){const cur=stack.pop()!;if(seen.has(cur))continue;seen.add(cur);
        stack.push(...(byId.get(cur)?.dependsOn??[]));}
      return seen;
    };
    for(const gate of current.nodes.filter(n=>n.type==='approval'||n.action==='merge')){
      const before=ancestry(current.nodes,gate.id),after=ancestry(next.nodes,gate.id);
      if(current.nodes.some(n=>before.has(n.id)&&!after.has(n.id)&&(n.type==='review'||n.type==='approval')))
        reject('protected_gate','不能绕开已确认交付链的审查或审批。',422);
    }
  }
  if(actor==='pm' && c.kind==='amend'){
    // The user approved these write scopes and deliverables. A PM may split work
    // between tasks within them, but cannot give its workers access to new paths.
    const work=current.nodes.filter(n=>n.type==='implement');
    const scopes=new Set(work.flatMap(n=>n.files));
    const outputs=new Set(work.flatMap(n=>(n.deliverables??[]).map(d=>d.path+':'+(d.kind??'file'))));
    for(const n of next.nodes.filter(n=>changed.has(n.id)&&n.type==='implement')){
      if(!n.files.length || n.files.some(f=>!scopes.has(f)) || (n.deliverables??[]).some(d=>!outputs.has(d.path+':'+(d.kind??'file'))))
        reject('user_scope_required','实施范围或交付目标变化，需要用户确认。',403);
    }
    if([...outputs].some(key=>!next.nodes.some(n=>n.type==='implement' && n.deliverables?.some(d=>key===d.path+':'+(d.kind??'file')))))
      reject('user_scope_required','不能移除已确认的交付目标。',403);
  }
  if(next.nodes.length>500)reject('graph_limit','单次运行节点过多。',422);
  const checked=validateDag(next,deps.catalog(),{requireDeliverables:run.requireDeliverables,modelGrants:run.modelGrants,meetingTeam:run.meetingTeam});
  if(!checked.ok)reject('invalid_graph',checked.issues.slice(0,4).map(i=>i.message).join('；'),422);
  if(run.applicationGate&&missingApplicationMerges(next).length)reject('application_gate',missingEntryMessage,422);
  if(run.artifactExpectation&&!expectationApplies(next.nodes,run.artifactExpectation))reject('protected_evidence','不能更换冻结的验收目标。',422);
  const cases=run.acceptanceCases??[];
  const nextOwners=supervisedAcceptanceCaseOwners(run,next.nodes,cases);
  if(cases.length && (!nextOwners || c.kind==='amend' && JSON.stringify(nextOwners)!==JSON.stringify(supervisedAcceptanceCaseOwners(run,current.nodes,cases))))
    reject('protected_evidence','不能更换冻结验收用例的归属。',422);
  if(c.kind==='extend')return next.nodes.slice(current.nodes.length).map(n=>({kind:'add-node',nodeId:n.id,node:{...n,attempts:0}}));
  const diff=diffDag(current,next,run,{supervisedAssignment:true,allowRetryFailed:retryNodes});
  if(Object.keys(c.positions??{}).some(id=>!next.nodes.some(n=>n.id===id)))reject('unknown_position','布局包含不存在的节点。',422);
  if(diff.rejected.length || !diff.applied.length && !Object.keys(c.positions??{}).length)reject('amendment_rejected',diff.rejected.map(r=>r.reason).join('；')||'改图未产生变化。',422);
  return diff.applied;
}
export function previewSupervisorAmendment(run:RunFacts,command:Extract<Command,{kind:'amend'|'extend'}>,deps:Pick<Deps,'catalog'|'busy'>) {
  // Preview runs the *same* user-side structural, evidence, grant and started-node
  // checks; its result alone is never dispatched. Confirm checks again under lock.
  return amendments(run,command,deps,'user');
}
export function supervisorCommands(deps:Deps) {
  return async (id:string,actor:'user'|'pm',raw:Envelope,observed?:RunFacts,proposalStillCurrent?:()=>boolean):Promise<ControlReceipt>=>{
    const parsed=supervisorEnvelope.safeParse(raw);
    if(!parsed.success)reject('invalid_command','监督命令格式无效。',400);
    const {requestId,expectedGraphVersion,expectedNodeToken,command:c}=parsed.data;
    const fingerprint=createHash('sha256').update(JSON.stringify([expectedGraphVersion,c,...(expectedNodeToken?[expectedNodeToken]:[])])).digest('hex');
    const release=await deps.acquire(id);
    let kick=false;
    // Declared beside the other command outcome flags: a `finally` clause is a
    // sibling of the `try` block, so a binding declared inside the try body is
    // not visible here.
    let dispatchNodeId:string|undefined;
    try{
      const run=Object.hasOwn(deps.store.snapshot.runs,id)?deps.store.snapshot.runs[id]:undefined;
      if(!run)reject('run_not_found','没有这次运行。',404);
      if(Object.values(run.nodes).some(n=>n.ownerReviewGate))reject('review_owner_choice_required','审查须由项目负责人决定，未安排返工。');
      const s=run.supervisor;
      if(!s && (actor!=='user'||['extend','rescue','confirm'].includes(c.kind)))reject('disabled','此运行没有开启主 Agent。');
      const revision=nodeControlVersion(run);
      const old=nodeControlReceipt(run,actor,requestId)??supervisorReceipt(run,actor,requestId);
      if(old){if(old.fingerprint!==fingerprint)reject('request_id_conflict','请求编号已用于不同命令。');return old;}
      const checkProposal=()=>{if(proposalStillCurrent && !proposalStillCurrent())reject('stale_proposal','反馈或提案已更新，请核对最新提案。');};
      checkProposal();
      const pausedReceipt=Boolean(run.pausedAt&&c.kind==='confirm'&&actor==='user'&&
        pausedFinalDeliveryReady(run,deps.store.snapshot.approvals)&&deps.checkDelivery);
      if(deps.store.recoveryIssue(id)||(run.pausedAt&&!pausedReceipt)||deps.paused(id)||run.completedAt||!run.frozenAt)
        reject('run_not_mutable','运行已暂停、结束，或交付记录不再满足签收条件。');
      if(pausedReceipt&&run.nodeOrder.some(n=>deps.busy(id,n)))reject('delivery_changed','仍有运行中的节点，不能签收。');
      if(revision!==expectedGraphVersion)reject('graph_version_conflict','图版本已变化；请刷新后再提交。');
      if((s?.receipts.length??0)+(run.controlReceipts?.length??0)>=5000)reject('receipt_limit','本轮命令记录已达上限。');
      if((c.kind==='confirm'||c.kind==='extend') && actor!=='user')reject('user_only','此操作只允许用户确认。',403);
      if(Boolean(s?.awaitingConfirmation)!== (c.kind==='confirm'||c.kind==='extend'))reject('wrong_stage','当前交付阶段不允许此命令。');
      if(expectedNodeToken&&(!('nodeId' in c)||nodeToken(run,c.nodeId)!==expectedNodeToken))
        reject('node_attempt_changed','执行尝试已变化，请查看最新节点状态后再操作。');
      const holdsNow=currentHolds(run);
      if(c.kind==='release' && c.expectedHoldReason && c.nodeIds.some(n=>holdsNow[n]!==c.expectedHoldReason))
        reject('hold_changed','暂缓已由其他操作更改，未解除。');
      if(c.kind==='hold' && c.nodeIds.some(n=>Object.hasOwn(holdsNow,n)))reject('already_held','节点已由其他操作暂缓。');
      let control:NodeControlCommand|undefined;
      if(c.kind==='set_node_status')control={...c,status:c.status==='incomplete'?'uncompleted':c.status};
      else if(c.kind==='complete')control={kind:'set_node_status',nodeId:c.nodeId,status:'completed',reason:c.reason};
      else if(c.kind==='reset_node')control={kind:'reset_node',nodeId:c.nodeId,reason:c.reason,scope:c.scope,...(c.holdAfter&&{holdAfter:true})};
      else if(c.kind==='reassign_node')control=c;
      else if(c.kind==='retry_node')control=c.scope==='downstream'?{kind:'reset_node',scope:'downstream',nodeId:c.nodeId,reason:c.reason}:{kind:'retry_node',nodeId:c.nodeId,reason:c.reason};
      else if(!s&&(c.kind==='hold'||c.kind==='release')){
        if(c.nodeIds.length!==1)reject('single_node_required','未开启监督时请逐个操作节点。',422);
        control={kind:c.kind==='hold'?'hold_node':'release_node',nodeId:c.nodeIds[0]!,reason:c.reason};
      }
      if((c.kind==='reset_node'||c.kind==='retry_node')&&c.previewToken&&c.previewToken!==impactToken(run,[c.nodeId],c.scope??'self',deps.busy,deps.store))
        reject('preview_changed','节点执行、审批或证据已变化，请重新预览。');
      if(control){
        if(observed && nodeToken(observed,control.nodeId)!==nodeToken(run,control.nodeId))
          reject('node_attempt_changed','任务执行已变化，未应用基于旧状态的 PM 操作。');
        const blocked=validateNodeControl(run,control,actor);
        if(blocked)reject('node_control_blocked',blocked);
        const impact=previewNodeControl(run,control);
        if(observed && [control.nodeId,...impact.reset,...impact.revalidate].some(n=>nodeToken(observed,n)!==nodeToken(run,n)))
          reject('node_attempt_changed','任务执行已变化，未应用基于旧状态的 PM 操作。');
        if([...impact.active,...impact.reset,...impact.revalidate,control.nodeId].some(n=>deps.busy(id,n))||impact.active.length)
          reject('node_running','需先停止受影响的执行进程，确认已退出后再操作。');
        if(control.kind==='reassign_node'){
          const graph=dagFromFacts(run),target=graph.nodes.find(n=>n.id===control!.nodeId)!;
          target.agentId=control.agentId;
          if(control.modelSlot && !run.modelGrants)reject('invalid_assignment','未授权模型席位。',422);
          if(control.modelSlot)target.modelSlot=control.modelSlot as DagNode['modelSlot'];
          const checked=validateDag(graph,deps.catalog(),{requireDeliverables:run.requireDeliverables,modelGrants:run.modelGrants,meetingTeam:run.meetingTeam});
          if(!checked.ok)reject('invalid_assignment',checked.issues[0]?.message??'分工无效。',422);
        }
        if(deps.checkWorkspace&&impact.reset.length){
          const affected=[...new Set([...impact.reset,...impact.revalidate])];
          const problem=await deps.checkWorkspace(run,affected);
          if(problem)reject('workspace_recovery_required',problem);
          const current=deps.store.snapshot.runs[id];
          if(!current||current.pausedAt||current.completedAt||deps.paused(id)||nodeControlVersion(current)!==revision||
            affected.some(n=>deps.busy(id,n)||nodeToken(run,n)!==nodeToken(current,n)))
            reject('node_attempt_changed','工作区核验期间节点已变化，请重新预览。');
        }
        await deps.store.emit({type:'node.controlled',at:deps.now(),runId:id,actor,requestId,expectedGraphVersion,fingerprint,command:control});
        const committed=nodeControlReceipt(deps.store.snapshot.runs[id]!,actor,requestId);
        if(!committed)reject('command_not_committed','状态已变化，操作未生效。');
        kick=control.kind!=='hold_node';
        return committed;
      }
      let rescueUpdate:{instructions?:string;agentId?:string;modelSlot?:string}|undefined;
      let retryNodeIds:string[]|undefined;
      let nodeIds:string[]=[],changes:DagAmendment[]|undefined,holds:Record<string,string|null>|undefined;
      if(c.kind==='hold'||c.kind==='release'){
        nodeIds=c.nodeIds;
        for(const n of nodeIds){
          if(!Object.hasOwn(run.nodes,n))reject('unknown_node','节点不存在。',404);
          if(supervisorNodeLocked(run,n)||deps.busy(id,n))reject('node_started','节点已开始或已被派发。');
          if(c.kind==='release'&&!Object.hasOwn(holdsNow,n))reject('not_held','节点未暂缓。');
        }
        holds=Object.fromEntries(nodeIds.map(n=>[n,c.kind==='hold'?c.reason:null]));
      }else if(c.kind==='rescue'){
        if(!Object.hasOwn(run.nodes,c.nodeId))reject('unknown_node','节点不存在。',404);
        if(s!.rescueUsed[c.nodeId])reject('rescue_exhausted','自动补救额度已用尽，需要用户决定。');
        const target=run.nodes[c.nodeId]!;
        if(!['implement','review'].includes(target.type) || (target.recovery && !partialDeliveryFailure(run,c.nodeId)) || target.publication || target.delivery || target.publishedCommit || target.mergeReceipt || target.artifactBytes || target.artifactFiles?.length)
          reject('rescue_blocked','此任务已有待处理产物或需人工决定。');
        if(actor==='pm' && missingDelivery(target) && ((c.agentId && c.agentId!==target.agentId) || (c.modelSlot && c.modelSlot!==target.modelSlot)))
          reject('rescue_assignment_changed','原交付已有恢复文件，自动补件不能更换 Agent 或模型席位。');
        if(c.instructions || c.agentId || c.modelSlot){
          if(c.modelSlot && !run.modelGrants)reject('invalid_assignment','未授权该模型席位。',422);
          const graph=dagFromFacts(run),n=graph.nodes.find(n=>n.id===c.nodeId)!;
          if(c.agentId)n.agentId=c.agentId;if(c.modelSlot)n.modelSlot=c.modelSlot;
          const checked=validateDag(graph,deps.catalog(),{modelGrants:run.modelGrants,meetingTeam:run.meetingTeam,requireDeliverables:run.requireDeliverables});
          if(!checked.ok)reject('invalid_assignment',checked.issues[0]?.message??'无效分工。',422);
          rescueUpdate={...(c.instructions&&{instructions:c.instructions}),...(c.agentId&&{agentId:c.agentId}),...(c.modelSlot&&{modelSlot:c.modelSlot})};
        }
        const preview=await deps.retryEvidence(run,c.nodeId);
        if(!preview.allowed || deps.busy(id,c.nodeId))reject('rescue_blocked',preview.blockReason??'需先处理产物或在途任务。');
        nodeIds=[c.nodeId];
      }else if(c.kind==='dispatch_node'){
        // A start request is only a start request: it must name one existing,
        // ready work node. Every other reason is refused here, so the PM learns
        // the real blocker instead of publishing a command nobody can run.
        if(!s)reject('disabled','此运行没有开启主 Agent，无法发布启动命令。');
        if(!Object.hasOwn(run.nodes,c.nodeId))reject('unknown_node','节点不存在。',404);
        const target=run.nodes[c.nodeId]!;
        if(!['implement','review'].includes(target.type))reject('node_not_dispatchable','只有实施或审查任务可以由编排器启动。',422);
        const phase=supervisorPhaseBlock(run,c.nodeId);
        if(phase)reject('node_not_dispatchable',phase,409);
        if(deps.busy(id,c.nodeId))reject('node_running','该节点正在执行。',409);
        const status=deriveNodeStatus(run,target);
        if(status!=='ready')reject('node_not_ready','节点当前是「'+(nodeStatusText[status]??status)+'」，只有就绪任务可以启动。',409);
        // Two agents writing the same declared scope corrupt each other. The
        // scheduler refuses such a pair too, so the PM is told exactly what the
        // scheduler would have decided.
        const conflict=activeNodes(run,{}).find(item=>item.id!==c.nodeId&&writeScopeConflict(item,target));
        if(conflict)reject('write_scope_busy','写入范围与在途任务「'+conflict.title+'」重叠，等它结束后再启动。',409);
        nodeIds=[c.nodeId];
      }else{
        if((c.kind==='confirm'||c.kind==='extend') && (c.deliveryVersion!==String(s!.deliveryVersion)||!isRunSettled(run)))reject('delivery_changed','交付条件或版本已变化。');
        if (c.kind === 'confirm' && deps.checkDelivery) {
          const failure = await deps.checkDelivery(run);
          if (failure) reject('delivery_unverified', failure);
        }
        if(c.kind==='amend'||c.kind==='extend'){
          const retryNodes=retryableAmendNodes(run,c,deps,actor);
          changes=amendments(run,c,deps,actor,retryNodes);
          nodeIds=[...new Set([...changes.map(x=>x.nodeId),...Object.keys(c.kind==='amend'?c.positions??{}:{}),...retryNodes])];
          if(retryNodes.size)retryNodeIds=[...retryNodes];
        }
      }
      if(observed && nodeIds.some(n=>nodeToken(observed,n)!==nodeToken(run,n)))
        reject('node_attempt_changed','任务执行已变化，旧提案未应用。');
      checkProposal();
      if(deps.store.snapshot.runs[id]!==run||deps.paused(id)||pausedReceipt&&run.nodeOrder.some(n=>deps.busy(id,n)))reject('run_changed','运行状态已变化，请重试。');
      if (retryNodeIds?.length && deps.checkWorkspace) {
        const workspaceProblem=await deps.checkWorkspace(run,retryNodeIds,
          'reason' in c ? c.reason : undefined);
        if(workspaceProblem)reject('workspace_recovery_required',workspaceProblem);
      }
      const at=deps.now();
      if(c.kind!=='hold'&&c.kind!=='release'&&c.kind!=='rescue'&&c.kind!=='amend'&&c.kind!=='extend'&&c.kind!=='confirm'&&c.kind!=='dispatch_node')reject('invalid_command','未知命令。',400);
      // A start request publishes intent only. It leaves the task graph exactly
      // as it was, so its receipt keeps the current graph version.
      const receipt:SupervisorReceipt={actor,requestId,fingerprint,kind:c.kind,graphVersion:c.kind==='dispatch_node'?revision:revision+1,
        deliveryVersion:(s?.deliveryVersion??1)+(c.kind==='extend'?1:0),at,nodeIds,...('reason' in c&&{reason:c.reason})};
      const event:OrchestratorEvent={type:'supervisor.command',runId:id,at,receipt,expectedGraphVersion,...(changes&&{changes}),...(retryNodeIds&&{retryNodeIds}),...(c.kind==='amend' && c.positions && {positions:c.positions}),...(c.kind==='amend' && c.preserveHolds && {preserveHolds:true}),...(holds&&{holds}),...(c.kind==='rescue'&&{rescueNodeId:c.nodeId}),...(rescueUpdate&&{rescueUpdate})};
      await deps.store.emit(event);
      const current=deps.store.snapshot.runs[id]!;
      const committed=nodeControlReceipt(current,actor,requestId)??supervisorReceipt(current,actor,requestId);
      if(!committed)reject('command_not_committed','命令未被状态机接受。');
      // The receipt is durable, so the start may now be handed to the executor.
      if(c.kind==='dispatch_node')dispatchNodeId=c.nodeId;
      kick=c.kind!=='hold'&&c.kind!=='confirm';
      return committed;
    }finally{release();if(dispatchNodeId)deps.dispatch?.(id,dispatchNodeId);if(kick)deps.schedule(id);}
  };
}
