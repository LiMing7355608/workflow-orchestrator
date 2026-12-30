import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { emptyState,reduce,type OrchestratorEvent,type RunFacts } from '@orchestrator/core';
import { z } from 'zod';
import { ownedPath, projectRunPath } from './project-files.js';

// A trial reception is not a review verdict, delivery signature, approval,
// graph command or scheduling event. Never project it back into RunFacts.
const id=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/);
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const commit=z.string().regex(/^[a-f0-9]{40}$/);
const input=z.object({nodeId:id,commit}).strict();
const maxZip=32*1024*1024;
const dossierSchema=z.object({
  format:z.literal('independent-trial-dossier-v1'), runId:id, candidateNodeId:id, candidateCommit:commit,
  candidatePath:z.string().max(500).refine(p=>p.endsWith('.zip')&&p.split('/').every(s=>/^[a-zA-Z0-9_.-]+$/.test(s)&&s!=='.'&&s!=='..')),
  packageSha256:sha, packageBytes:z.number().int().positive().max(maxZip),
  trialFolder:z.string().max(150).refine(s=>/^[\p{L}\p{N} _.-]+$/u.test(s)&&s!=='.'&&s!=='..'&&!/[ .]$/.test(s)),
  reviewNodeId:id, attempt:z.number().int().positive(), callId:id, sessionId:id, model:z.string().min(1).max(256),
  hostFailedAt:z.string().datetime(), recoveredAt:z.string().datetime({offset:true}), verdict:z.literal('CHANGES_REQUESTED'),
  reviewSha256:sha, reviewText:z.string().min(1).max(150000), inputs:z.array(input).min(1).max(96),
  scope:z.literal('local-trial-only'), assessor:z.literal('independent-evidence-check'),
  independentAssessment:z.string().max(100000),independentAssessmentSha256:sha,
  caveats:z.array(z.string().min(1).max(600)).min(1).max(12),
}).strict();
const branchSchema=z.object({format:z.literal('conditional-snapshot-branch-v1'),runId:id,branchId:id,originalDossierSha256:sha,
  sourceGraph:z.number().int().positive(),activeGraph:z.number().int().positive(),sourceCandidateCommit:commit,packageSha256:sha,
  latestReview:z.object({attempt:z.number().int().positive(),callId:id,verdict:z.literal('changes_requested'),at:z.string().datetime(),eventSha256:sha}).strict(),
  disposition:z.literal('waived-for-local-trial-only'),scopeAuthorization:z.object({source:z.literal('explicit-owner-scope-without-final-approval'),reference:id,at:z.string().datetime()}).strict(),
  assessment:z.string().min(1).max(2000),knownLimits:z.array(z.string().min(1).max(600)).min(1).max(16)}).strict();
const branchExitSchema=z.object({format:z.literal('conditional-snapshot-exit-v1'),branchSha256:sha,actor:z.literal('user'),at:z.string().datetime()}).strict();
const conditionalMergeSchema=z.object({format:z.literal('conditional-trial-merge-v1'),runId:id,branchSha256:sha,token:sha,packageSha256:sha,reviewSha256:sha,assessmentSha256:sha,
  latestReviewEventSha256:sha,sourceCommit:commit,sourceGraph:z.number().int().positive(),packageFile:z.string().min(1).max(160),inputs:z.array(input).min(1).max(96),actor:z.literal('orchestrator-host'),scope:z.literal('local-trial-only'),
  formalAcceptance:z.literal('not_granted'),mergedAt:z.string().datetime(),approvedAt:z.string().datetime()}).strict();
const receiptSchema=z.object({format:z.literal('trial-reception-v1'),runId:id, token:sha, packageSha256:sha,
  reviewSha256:sha, assessmentSha256:sha, actor:z.literal('user'), scope:z.literal('local-trial-only'), mergeHandoff:z.literal('conditional-trial-only-pending'),branchSha256:sha.optional(),latestReviewEventSha256:sha.optional(), acceptedAt:z.string().datetime({offset:true})}).strict();
const independentAssessment=z.object({format:z.literal('independent-trial-review-v1'),runId:id,scope:z.literal('local-trial-demo-only'),
  verdict:z.literal('PASS_FOR_LOCAL_TRIAL'),humanAcceptance:z.literal('pending'),formalAcceptance:z.literal('not_granted'),mergeAuthorization:z.literal('none'),
  candidate:z.object({sha256:sha}),nativeReview:z.object({nodeId:id,attempt:z.number().int().positive(),callId:id,verdict:z.literal('CHANGES_REQUESTED'),sha256:sha}),
  reviewer:z.object({type:z.literal('independent-dot-subagent')})});

const finalProfileSchema=z.object({agentId:id,model:z.string().min(1).max(256),reasoning:z.string().max(32).optional()}).strict();
type FinalProfile=z.infer<typeof finalProfileSchema>;
const finalRequestSchema=z.object({format:z.literal('conditional-final-pm-request-v1'),runId:id,token:sha,packageSha256:sha,mergeSha256:sha,approvalSha256:sha,profile:finalProfileSchema,requestedAt:z.string().datetime()}).strict();
const finalAnswer=z.object({disposition:z.enum(['confirm_local_trial','cannot_confirm']),packageSha256:sha,mergeSha256:sha,summary:z.string().trim().min(1).max(1800),knownLimits:z.array(z.string().trim().min(1).max(600)).min(1).max(8)}).strict();
const finalResultSchema=z.object({format:z.literal('conditional-final-pm-receipt-v1'),requestSha256:sha,status:z.enum(['returned','failed']),callId:id.optional(),answer:finalAnswer.optional(),reason:z.string().max(300).optional(),finishedAt:z.string().datetime()}).strict();
function validFinalCall(deps:TrialReceptionDeps,runId:string,callId:string|undefined,profile:FinalProfile,requestedAt:string){
  if(!callId)return false;
  const rows=deps.events(runId).flatMap(e=>e.type==='agent.usage'&&e.record.id===callId?[e.record]:[]);
  const last=rows.at(-1);
  return rows.some(r=>r.status==='pending')&&last?.status==='completed'&&last.agentId===profile.agentId&&last.requestedModel===profile.model&&(!last.reportedModel||last.reportedModel===profile.model)&&last.title==='条件交付最终核对'&&!last.nodeId&&Date.parse(last.startedAt)>=Date.parse(requestedAt);
}

const confirmationSchema=z.object({token:sha,acknowledge:z.literal('local-trial-only')}).strict();
type Dossier=z.infer<typeof dossierSchema>;
const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const inputsKey=(xs:readonly {nodeId:string;commit:string}[])=>JSON.stringify(xs.map(x=>[x.nodeId,x.commit]).sort((a,b)=>a[0]!.localeCompare(b[0]!)));

async function regularFile(path:string,max:number){
  const s=await lstat(path); if(!s.isFile()||s.isSymbolicLink()||s.size>max)throw new Error('invalid local evidence');
  const bytes=await readFile(path); if(bytes.length!==s.size||bytes.length>max)throw new Error('changed local evidence');return bytes;
}
async function absentOrRead(path:string,max:number){try{return await regularFile(path,max);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}}
const git=promisify(execFile);
async function originalBlob(root:string,d:Dossier){
  const {stdout}=await git('git',['cat-file','blob',d.candidateCommit+':'+d.candidatePath],{cwd:root,encoding:'buffer',maxBuffer:maxZip+1,windowsHide:true,timeout:15000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
  // Candidate commit must already contain every independently reviewed input.
  for(const input of d.inputs)if(input.commit!==d.candidateCommit)await git('git',['merge-base','--is-ancestor',input.commit,d.candidateCommit],{cwd:root,windowsHide:true,timeout:15000,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
  return stdout as Buffer;
}
export interface TrialReceptionDeps {
  run:(runId:string)=>RunFacts|undefined;
  root:(runId:string)=>string|undefined;
  events:(runId:string)=>readonly OrchestratorEvent[];
  busy:(runId:string)=>boolean;
  now:()=>string;
  /** Test injection only; production uses the immutable Git object. */
  blob?:(root:string,d:Dossier)=>Promise<Buffer>;
  finalPm?:{profile:(run:RunFacts)=>FinalProfile|undefined;invoke:(run:RunFacts,profile:FinalProfile,prompt:string)=>Promise<{callId?:string;output?:string}>;publish?:(runId:string,profile:FinalProfile,result:z.infer<typeof finalResultSchema>)=>Promise<void>};
}
// Durable scope reservation. Fail closed when evidence is incomplete or was changed;
// only a separate explicit exit (not clicking Continue) may unreserve this run.
export async function conditionalTrialLocked(root:string|undefined,runId:string):Promise<boolean>{
  if(!root)return false;
  try{
    const p=await projectRunPath(root,runId,'trial-conditional-branch.json');
    const branch=await absentOrRead(p,128*1024);if(!branch)return false;
    const raw=await absentOrRead(await projectRunPath(root,runId,'trial-conditional-exit.json'),16*1024);
    if(!raw)return true;
    const exit=branchExitSchema.parse(JSON.parse(raw.toString('utf8')));
    return exit.branchSha256!==hash(branch);
  }catch{return true;}
}
async function frozenBranch(deps:TrialReceptionDeps,root:string,live:RunFacts,d:Dossier,dossierSha:string){
  const raw=await absentOrRead(await projectRunPath(root,live.id,'trial-conditional-branch.json'),128*1024);
  if(!raw)return undefined;
  const branch=branchSchema.parse(JSON.parse(raw.toString('utf8'))),branchSha=hash(raw);
  if(!await conditionalTrialLocked(root,live.id))return null;
  if(branch.runId!==d.runId||branch.originalDossierSha256!==dossierSha||branch.sourceCandidateCommit!==d.candidateCommit||branch.packageSha256!==d.packageSha256||
     !live.pausedAt||live.supervisor?.graphVersion!==branch.activeGraph||branch.activeGraph!==branch.sourceGraph+1||branch.latestReview.attempt<=d.attempt)return null;
  const events=deps.events(live.id),originalFailure=events.findIndex(e=>e.type==='node.failed'&&e.nodeId===d.reviewNodeId&&e.at===d.hostFailedAt);
  const latestIndex=events.findIndex(e=>e.type==='review.verdict'&&e.nodeId===d.reviewNodeId&&e.callId===branch.latestReview.callId&&e.at===branch.latestReview.at);
  const latest=events[latestIndex];
  if(originalFailure<0||latestIndex<=originalFailure||!latest||latest.type!=='review.verdict'||latest.verdict!=='changes_requested'||hash(JSON.stringify(latest))!==branch.latestReview.eventSha256||
     !latest.verifiedInputs||inputsKey(latest.verifiedInputs)!==inputsKey(d.inputs)||!latest.minimalRework||latest.decisionReceipt?.action!=='rework')return null;
  const calls=events.slice(0,latestIndex+1).flatMap(e=>e.type==='agent.usage'&&e.record.nodeId===d.reviewNodeId&&e.record.attempt===branch.latestReview.attempt?[e.record]:[]);
  const last=calls.at(-1);if(!last||last.id!==branch.latestReview.callId||last.status!=='completed'||last.requestedModel!==d.model)return null;
  const original=events.slice(0,originalFailure+1).reduce(reduce,emptyState()).runs[live.id];
  const frozen=events.slice(0,latestIndex).reduce(reduce,emptyState()).runs[live.id];
  if(!original||!frozen||original.supervisor?.graphVersion!==branch.sourceGraph||frozen.supervisor?.graphVersion!==branch.sourceGraph||
     !d.inputs.every(i=>frozen.nodes[i.nodeId]?.publishedCommit===i.commit)||
     !frozen.nodes[d.reviewNodeId]?.handoff||inputsKey(frozen.nodes[d.reviewNodeId]!.handoff!.consumedInputs)!==inputsKey(d.inputs))return null;
  // A paused formal graph may have reset downstream facts. They must only be
  // reset by the exact reviewed verdict. Any later work, approval or graph
  // change requires a new independent assessment and an explicit new branch.
  if(events.slice(latestIndex+1).some(e=>!['orchestrator.message','agent.output','agent.usage','run.paused'].includes(e.type)||
    e.type==='agent.usage'&&!!e.record.nodeId||e.type==='agent.output'&&!!e.nodeId))return null;
  const projected=events.reduce(reduce,emptyState()).runs[live.id];
  if(!projected||projected.supervisor?.graphVersion!==live.supervisor.graphVersion||projected.pausedAt!==live.pausedAt||
    live.nodeOrder.some(n=>live.nodes[n]?.publishedCommit!==projected.nodes[n]?.publishedCommit||live.nodes[n]?.attempts!==projected.nodes[n]?.attempts))return null;
  return {original,branch,branchSha,latestIssues:latest.issues??[]};
}
export async function trialReception(deps:TrialReceptionDeps,runId:string){
  const run=deps.run(runId),root=deps.root(runId);
  if(!run||!root||!run.frozenAt||run.completedAt||!run.supervisor||run.supervisor.awaitingConfirmation||deps.busy(runId))return null;
  // The independently prepared dossier is installed as a new sidecar, not an
  // edit to events.jsonl. It never claims a model PASS or clean-machine signoff.
  const path=await projectRunPath(root,runId,'trial-handover-evidence.json');
  const bytes=await absentOrRead(path,512*1024);if(!bytes)return null;
  const d=dossierSchema.parse(JSON.parse(bytes.toString('utf8')));
  if(d.runId!==runId||hash(d.reviewText)!==d.reviewSha256||!/^VERDICT:\s*CHANGES_REQUESTED\b/m.test(d.reviewText))return null;
  if(hash(d.independentAssessment)!==d.independentAssessmentSha256)return null;
  const assessed=independentAssessment.parse(JSON.parse(d.independentAssessment));
  if(assessed.runId!==runId||assessed.candidate.sha256!==d.packageSha256||assessed.nativeReview.nodeId!==d.reviewNodeId||
      assessed.nativeReview.attempt!==d.attempt||assessed.nativeReview.callId!==d.callId||assessed.nativeReview.sha256!==d.reviewSha256)return null;
  const conditional=await frozenBranch(deps,root,run,d,hash(bytes));if(conditional===null)return null;
  const source=conditional?.original??run;
  const candidate=Object.hasOwn(source.nodes,d.candidateNodeId)?source.nodes[d.candidateNodeId]:undefined;
  const review=Object.hasOwn(source.nodes,d.reviewNodeId)?source.nodes[d.reviewNodeId]:undefined;
  if(!candidate?.finishedAt||candidate.failureReason||candidate.publishedCommit!==d.candidateCommit||candidate.type!=='implement'||
      !(candidate.delivery?.files.some(f=>f.path===d.candidatePath&&f.bytes===d.packageBytes)||candidate.artifactFiles?.includes(d.candidatePath))||
      !review?.failureReason||review.type!=='review'||review.attempts!==d.attempt||review.finishedAt!==d.hostFailedAt||
      !review.handoff||inputsKey(review.handoff.consumedInputs)!==inputsKey(d.inputs)||
      new Set(d.inputs.map(x=>x.nodeId)).size!==d.inputs.length||!d.inputs.some(i=>i.nodeId===d.candidateNodeId&&i.commit===d.candidateCommit)||
      !d.inputs.every(i=>Object.hasOwn(source.nodes,i.nodeId)&&source.nodes[i.nodeId]?.publishedCommit===i.commit))return null;
  // Match the actual historical provider call, not a newly selected reviewer.
  const calls=deps.events(runId).flatMap(e=>e.type==='agent.usage'&&e.record.nodeId===d.reviewNodeId&&e.record.attempt===d.attempt?[e.record]:[]);
  const last=calls.at(-1);
  if(!last||last.id!==d.callId||last.status!=='failed'||last.requestedModel!==d.model)return null;
  if(review.nativeSessionId&&review.nativeSessionId!==d.sessionId)return null;
  if(run.nodeOrder.some(n=>run.nodes[n]?.startedAt&&!run.nodes[n]?.finishedAt&&!run.nodes[n]?.interruptedAt&&run.nodes[n]?.type!=='approval'))return null;
  // Verify BOTH the immutable Git object and the existing independent trial copy.
  const original=await (deps.blob??originalBlob)(root,d);
  if(original.length!==d.packageBytes||hash(original)!==d.packageSha256)return null;
  const output=await ownedPath(root,'workflow-output');
  const folder=join(output,d.trialFolder);const directory=await lstat(folder);
  if(!directory.isDirectory()||directory.isSymbolicLink())return null;
  const packageFile=posix.basename(d.candidatePath);
  const trialZip=await regularFile(join(folder,packageFile),maxZip);
  if(trialZip.length!==d.packageBytes||hash(trialZip)!==d.packageSha256)return null;
  if(deps.run(runId)!==run||deps.busy(runId))return null;
  const token=hash(JSON.stringify([runId,run.supervisor.graphVersion,d.candidateCommit,d.callId,d.attempt,hash(bytes),...(conditional?[conditional.branchSha]:[])]));
  const receiptPath=await projectRunPath(root,runId,'trial-reception.json');
  const rawReceipt=await absentOrRead(receiptPath,16*1024);
  const receipt=rawReceipt&&receiptSchema.parse(JSON.parse(rawReceipt.toString('utf8')));
  if(receipt&&(receipt.runId!==runId||receipt.token!==token||receipt.packageSha256!==d.packageSha256||receipt.reviewSha256!==d.reviewSha256||receipt.assessmentSha256!==d.independentAssessmentSha256||receipt.branchSha256!==conditional?.branchSha||receipt.latestReviewEventSha256!==conditional?.branch.latestReview.eventSha256))return null;
  const mergePath=join(folder,'conditional-delivery-receipt.json');
  const mergeRaw=conditional&&await absentOrRead(mergePath,16*1024);
  const merge=mergeRaw&&conditionalMergeSchema.parse(JSON.parse(mergeRaw.toString('utf8')));
  if(merge&&(!receipt||merge.token!==token||merge.branchSha256!==conditional?.branchSha||merge.packageSha256!==d.packageSha256||merge.runId!==runId||merge.approvedAt!==receipt.acceptedAt||merge.latestReviewEventSha256!==conditional?.branch.latestReview.eventSha256||merge.sourceCommit!==d.candidateCommit||merge.packageFile!==packageFile||inputsKey(merge.inputs)!==inputsKey(d.inputs)))return null;

  const finalBinding=mergeRaw&&rawReceipt&&merge?{mergeSha256:hash(mergeRaw),approvalSha256:hash(rawReceipt)}:undefined;
  const finalRequestPath=await projectRunPath(root,runId,'trial-final-pm-request.json');
  const finalResultPath=await projectRunPath(root,runId,'trial-final-pm-result.json');
  let finalPm: {status:'available'|'requested'|'returned'|'failed'|'unavailable';profile?:FinalProfile;requestedAt?:string;finishedAt?:string;callId?:string;answer?:z.infer<typeof finalAnswer>;reason?:string} | undefined;
  if(finalBinding){
    try{
      const requestBytes=await absentOrRead(finalRequestPath,16*1024),resultBytes=await absentOrRead(finalResultPath,32*1024);
      if(requestBytes){
        const f=finalRequestSchema.parse(JSON.parse(requestBytes.toString('utf8')));
        if(f.runId!==runId||f.token!==token||f.packageSha256!==d.packageSha256||f.mergeSha256!==finalBinding.mergeSha256||f.approvalSha256!==finalBinding.approvalSha256)throw new Error('wrong final request');
        finalPm={status:'requested',profile:f.profile,requestedAt:f.requestedAt,reason:'已请求一次；没有终稿时不会自动重试。'};
        if(resultBytes){
          const r=finalResultSchema.parse(JSON.parse(resultBytes.toString('utf8')));
          if(r.requestSha256!==hash(requestBytes)||r.status==='returned'&&(!r.answer||!validFinalCall(deps,runId,r.callId,f.profile,f.requestedAt)||r.answer.packageSha256!==d.packageSha256||r.answer.mergeSha256!==finalBinding.mergeSha256))throw new Error('wrong final result');
          finalPm={...finalPm,status:r.status,callId:r.callId,answer:r.status==='returned'?r.answer:undefined,reason:r.reason,finishedAt:r.finishedAt};
        }
      }else if(resultBytes)throw new Error('orphan final result');
      else{const profile=deps.finalPm?.profile(run);finalPm=profile?{status:'available',profile}:{status:'unavailable'};}
    }catch{finalPm={status:'failed',reason:'最终核对凭证无法校验；不会重复启动。'};}
  }

  return {run,sourceRun:conditional?.original,receiptPath,mergePath,inputs:d.inputs,trialZip,branch:conditional?.branch,finalBinding,finalRequestPath,finalResultPath,view:{finalPm,token,packageFile,packageBytes:d.packageBytes,packageSha256:d.packageSha256,folder:d.trialFolder,
    model:d.model,reviewNodeId:d.reviewNodeId,reviewVerdict:d.verdict,reviewText:d.reviewText,reviewSha256:d.reviewSha256,
    recoveredAt:d.recoveredAt,caveats:conditional?.branch.knownLimits??d.caveats,scope:d.scope,formalStatus:'not-accepted' as const,
    assessment:'PASS_FOR_LOCAL_TRIAL' as const,assessmentSha256:d.independentAssessmentSha256,branch:conditional?{id:conditional.branch.branchId,sourceGraph:conditional.branch.sourceGraph,activeGraph:conditional.branch.activeGraph,disposition:conditional.branch.disposition,branchSha256:conditional.branchSha,latestReview:conditional.branch.latestReview,latestIssues:conditional.latestIssues,sourceCommit:d.candidateCommit,reusedNodes:conditional.original.nodeOrder.flatMap(id=>{const n=conditional.original.nodes[id];return n?.finishedAt&&!n.failureReason&&['implement','approval'].includes(n.type)?[{id,title:n.title,type:n.type,commit:n.publishedCommit}]:[];})}:undefined,
    mergeStatus:merge?'conditional-trial-merged' as const:receipt?'conditional-trial-only-pending' as const:'awaiting-human' as const,mergedAt:merge?.mergedAt,
    status:receipt?'trial-accepted' as const:'trial-ready' as const,acceptedAt:receipt?.acceptedAt,
    handoff:receipt?['用户已在工作台确认接收有条件本机试用包 '+packageFile+'。','候选 SHA-256 '+d.packageSha256+'；对应提交 '+d.candidateCommit+'。','独立本机试用审查通过，原模型真实结论仍是 CHANGES_REQUESTED；原结论 SHA-256 '+d.reviewSha256+'。','仅授权处理该已核验试用包的条件交付交接；禁止重跑、禁止将未达标项写成已通过、禁止正式合并、禁止改写冻结验收。','原运行正式审批与正式合并仍未执行。已知限制：'+d.caveats.join('；')].join('\n'):undefined}};
}
export function registerTrialReception(app:FastifyInstance,deps:TrialReceptionDeps){
  app.get<{Params:{id:string}}>('/api/runs/:id/trial-reception',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    return {trial:(await trialReception(deps,req.params.id).catch(()=>null))?.view??null};
  });
  const active=new Set<string>();
  app.post<{Params:{id:string}}>('/api/runs/:id/trial-reception',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const origin=req.headers.origin,site=req.headers['sec-fetch-site'];
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||site==='cross-site'||
        (origin&&origin!=='http://'+req.headers.host&&origin!=='http://127.0.0.1:5173'))return reply.code(403).send({message:'仅本机工作台可确认试用接收。'});
    const request=confirmationSchema.safeParse(req.body),runId=req.params.id;
    if(!request.success)return reply.code(400).send({message:'请明确确认仅接收当前试用包。'});
    if(active.has(runId))return reply.code(409).send({message:'正在记录试用接收，请刷新。'});
    active.add(runId);
    try{
      const current=await trialReception(deps,runId).catch(()=>null);
      if(!current||current.view.token!==request.data.token||deps.run(runId)!==current.run||deps.busy(runId))return reply.code(409).send({message:'候选包、审查或图版本已变化，请重新核对。'});
      if(current.view.status==='trial-accepted')return {trial:current.view};
      const receipt=receiptSchema.parse({format:'trial-reception-v1',runId,token:current.view.token,packageSha256:current.view.packageSha256,
        reviewSha256:current.view.reviewSha256,assessmentSha256:current.view.assessmentSha256,actor:'user',scope:'local-trial-only',mergeHandoff:'conditional-trial-only-pending',...(current.view.branch&&{branchSha256:current.view.branch.branchSha256,latestReviewEventSha256:current.view.branch.latestReview.eventSha256}),acceptedAt:deps.now()});
      await writeFile(current.receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
      const next=await trialReception(deps,runId).catch(()=>null);
      if(!next||next.view.status!=='trial-accepted')return reply.code(409).send({message:'已登记独立接收凭证，当前图或证据已变化；正式交付未确认。'});
      return {trial:next.view};
    }catch{return reply.code(409).send({message:'未能确认试用接收，请重新读取。'});}
    finally{active.delete(runId);}
  });
  // Orchestration-owned, deterministic conditional merge: the archived release
  // candidate already contains its seven published inputs. Assemble the approved
  // snapshot receipt into a final conditional delivery, never merge the reset
  // formal graph or create a new provider task.
  app.post<{Params:{id:string}}>('/api/runs/:id/trial-reception/merge',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const origin=req.headers.origin,site=req.headers['sec-fetch-site'];
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||site==='cross-site'||(origin&&origin!=='http://'+req.headers.host&&origin!=='http://127.0.0.1:5173'))return reply.code(403).send({message:'仅本机工作台可请求条件合并。'});
    const parsed=z.object({token:sha,acknowledge:z.literal('merge-approved-local-trial-only')}).strict().safeParse(req.body),runId=req.params.id;
    if(!parsed.success)return reply.code(400).send({message:'仅允许合并已人工审批的试用快照。'});
    if(active.has(runId))return reply.code(409).send({message:'条件交付正在处理，请刷新。'});
    active.add(runId);
    try{
      const current=await trialReception(deps,runId).catch(()=>null),v=current?.view;
      if(!current||!v?.branch||v.token!==parsed.data.token||v.status!=='trial-accepted'||!v.acceptedAt||deps.run(runId)!==current.run||deps.busy(runId))return reply.code(409).send({message:'尚无与原包绑定的人工试用审批。'});
      if(v.mergeStatus==='conditional-trial-merged')return {trial:v};
      const receipt=conditionalMergeSchema.parse({format:'conditional-trial-merge-v1',runId,branchSha256:v.branch.branchSha256,token:v.token,packageSha256:v.packageSha256,reviewSha256:v.reviewSha256,assessmentSha256:v.assessmentSha256,latestReviewEventSha256:v.branch.latestReview.eventSha256,sourceCommit:v.branch.sourceCommit,sourceGraph:v.branch.sourceGraph,packageFile:v.packageFile,inputs:current.inputs,actor:'orchestrator-host',scope:'local-trial-only',formalAcceptance:'not_granted',mergedAt:deps.now(),approvedAt:v.acceptedAt});
      await writeFile(current.mergePath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
      const next=await trialReception(deps,runId).catch(()=>null);
      if(!next||next.view.mergeStatus!=='conditional-trial-merged')return reply.code(409).send({message:'条件合并凭证已登记；请重新核验。正式交付未确认。'});
      return {trial:next.view};
    }catch{return reply.code(409).send({message:'条件合并未确认，请刷新。'});}
    finally{active.delete(runId);}
  });

  // The conditional merge remains an immutable host receipt. The selected PM may
  // independently confirm the existing approved snapshot in exactly one read-only turn.
  app.post<{Params:{id:string}}>('/api/runs/:id/trial-reception/finalize',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    const origin=req.headers.origin,site=req.headers['sec-fetch-site'];
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||site==='cross-site'||(origin&&origin!=='http://'+req.headers.host&&origin!=='http://127.0.0.1:5173'))return reply.code(403).send({message:'仅本机工作台可请求编排器最终核对。'});
    const parsed=z.object({token:sha,acknowledge:z.literal('final-pm-once-local-trial-only')}).strict().safeParse(req.body),runId=req.params.id;
    if(!parsed.success)return reply.code(400).send({message:'须明确授权一次现有编排器最终核对。'});
    if(active.has(runId))return reply.code(409).send({message:'条件交付正在处理，请刷新。'});
    active.add(runId);
    try{
      const c=await trialReception(deps,runId),v=c?.view;
      if(!c||!v?.branch||v.token!==parsed.data.token||v.mergeStatus!=='conditional-trial-merged'||!c.finalBinding||!deps.finalPm||deps.busy(runId))return reply.code(409).send({message:'缺少已验签的人工审批与条件合并原件。'});
      if(v.finalPm?.status!=='available')return reply.code(409).send({message:'本快照已请求最终核对或当前编排器不可用；不会重试。'});
      const profile=deps.finalPm.profile(c.run);if(!profile)return reply.code(409).send({message:'原编排器配置不可确认，不改派模型。'});
      const request=finalRequestSchema.parse({format:'conditional-final-pm-request-v1',runId,token:v.token,packageSha256:v.packageSha256,...c.finalBinding,profile,requestedAt:deps.now()});
      const requestText=JSON.stringify(request,null,2)+'\n';
      // Durable single admission. A process crash or lost response must never
      // cause a second provider turn. No graph edits or scheduler calls follow.
      await writeFile(c.finalRequestPath,requestText,{flag:'wx'});
      const prompt=[
        '你是已配置的本轮主编排器。用户明确授权：只核对和总结这个已人工批准、已由宿主合并的本机试用快照。',
        '你不能调用工具、修改文件、改任务图、重跑审查/实现、启动任何节点、正式签收或重新合并。不得把原审查要求整改说成通过。',
        '下面均为已验证的同轮事实和公开回执摘要。仅就本机条件试用交付给出独立核对结论；允许不确认。保留来源和未满足项。',
        '原宿主合并已有真实记录，不得声称本次模型调用亲自执行了历史合并。正式验收仍未授予。',
        '只返回一个 JSON 对象 {\"disposition\":\"confirm_local_trial|cannot_confirm\",\"packageSha256\":\"原样复制\",\"mergeSha256\":\"原样复制\",\"summary\":\"简洁明晰中文结论\",\"knownLimits\":[\"明确未满足项\"]}，不含其他字段、命令或工具。',
        JSON.stringify({runId,scope:'local-trial-only',priorReview:'CHANGES_REQUESTED',latestReview:v.branch.latestReview,reviewSha256:v.reviewSha256,assessment:'PASS_FOR_LOCAL_TRIAL',assessmentSha256:v.assessmentSha256,packageFile:v.packageFile,packageBytes:v.packageBytes,packageSha256:v.packageSha256,sourceCommit:v.branch.sourceCommit,inputs:c.inputs,approval:{actor:'user',approvedAt:v.acceptedAt,sha256:c.finalBinding.approvalSha256},hostMerge:{actor:'orchestrator-host',mergedAt:v.mergedAt,sha256:c.finalBinding.mergeSha256},formalAcceptance:'not_granted',knownLimits:v.caveats})
      ].join('\n');
      let outcome:{callId?:string;output?:string}={};
      try{outcome=await deps.finalPm.invoke(c.run,profile,prompt);}catch{/* preserve attempted request, no retry */}
      const same=await trialReception(deps,runId).catch(()=>null);
      if(!same||same.view.token!==v.token||same.finalBinding?.mergeSha256!==c.finalBinding.mergeSha256||same.finalBinding.approvalSha256!==c.finalBinding.approvalSha256)return reply.code(409).send({message:'原件已变化，最终核对未采用；不会重试。'});
      const final=(()=>{try{
        if(!outcome.output||outcome.output.length>12000||!validFinalCall(deps,runId,outcome.callId,profile,request.requestedAt))return;
        const raw=outcome.output.trim(),fence=/^\x60\x60\x60(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60\x60\x60$/i.exec(raw);
        const ans=finalAnswer.parse(JSON.parse(fence?.[1]??raw));
        if(ans.packageSha256===v.packageSha256&&ans.mergeSha256===c.finalBinding!.mergeSha256)return ans;
      }catch{return;}})();
      const result=finalResultSchema.parse({format:'conditional-final-pm-receipt-v1',requestSha256:hash(requestText),status:final?'returned':'failed',callId:outcome.callId,...(final?{answer:final}:{reason:'未收到与当前快照、原编排器真实调用相匹配的有效回复；不会重试。'}),finishedAt:deps.now()});
      await writeFile(c.finalResultPath,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
      await deps.finalPm.publish?.(runId,profile,result).catch(()=>{});
      const next=await trialReception(deps,runId).catch(()=>null);
      if(!next)return reply.code(409).send({message:'最终核对凭证已落盘，当前快照待重新读取。'});
      return {trial:next.view};
    }catch{return reply.code(409).send({message:'最终核对未确认；若已有请求，不会自动重试。'});}
    finally{active.delete(runId);}
  });

  // Explicitly leave the selected conditional path. This records scope exit but
  // never starts a worker; an independent resume action is still required.
  app.post<{Params:{id:string}}>('/api/runs/:id/trial-reception/exit',async(req,reply)=>{
    const origin=req.headers.origin,site=req.headers['sec-fetch-site'];
    if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip)||site==='cross-site'||(origin&&origin!=='http://'+req.headers.host&&origin!=='http://127.0.0.1:5173'))return reply.code(403).send({message:'仅本机工作台可退出条件交付。'});
    const parsed=z.object({token:sha,acknowledge:z.literal('exit-conditional-without-resume')}).strict().safeParse(req.body),runId=req.params.id;
    if(!parsed.success||active.has(runId))return reply.code(409).send({message:'请明确确认退出条件路径；不会自动恢复。'});
    active.add(runId);
    try{const c=await trialReception(deps,runId),root=deps.root(runId);
      if(!c?.view.branch||!root||c.view.token!==parsed.data.token||c.view.status!=='trial-ready'||deps.run(runId)!==c.run||deps.busy(runId))return reply.code(409).send({message:'当前未审批的条件版本已变化。'});
      const exit=branchExitSchema.parse({format:'conditional-snapshot-exit-v1',branchSha256:c.view.branch.branchSha256,actor:'user',at:deps.now()});
      await writeFile(await projectRunPath(root,runId,'trial-conditional-exit.json'),JSON.stringify(exit,null,2)+'\n',{flag:'wx'});
      return {ok:true};
    }catch{return reply.code(409).send({message:'退出条件交付未确认。'});}finally{active.delete(runId);}
  });
}
