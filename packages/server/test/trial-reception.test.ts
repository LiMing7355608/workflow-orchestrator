import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { emptyState, reduce, type RunFacts, type OrchestratorEvent } from '@orchestrator/core';
import { conditionalTrialLocked, registerTrialReception, type TrialReceptionDeps } from '../src/trial-reception.js';
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const at='2026-12-30T14:38:02.245Z';
const candidateCommit='a'.repeat(40),runId='trial-run',reviewId='review',candidateId='candidate';
const zip=Buffer.from('test package fixture'),report='VERDICT: CHANGES_REQUESTED';
const native={nodeId:reviewId,attempt:3,callId:'call',verdict:'CHANGES_REQUESTED',sha256:sha(report)};
const assessment=JSON.stringify({format:'independent-trial-review-v1',runId,scope:'local-trial-demo-only',verdict:'PASS_FOR_LOCAL_TRIAL',humanAcceptance:'pending',formalAcceptance:'not_granted',mergeAuthorization:'none',candidate:{sha256:sha(zip)},nativeReview:native,reviewer:{type:'independent-dot-subagent'}});
const dossier={format:'independent-trial-dossier-v1',runId,candidateNodeId:candidateId,candidateCommit,candidatePath:'release/app.zip',packageSha256:sha(zip),packageBytes:zip.length,trialFolder:'trial-demo',reviewNodeId:reviewId,attempt:3,callId:'call',sessionId:'session',model:'opencode/example',hostFailedAt:at,recoveredAt:at,verdict:'CHANGES_REQUESTED',reviewSha256:sha(report),reviewText:report,inputs:[{nodeId:candidateId,commit:candidateCommit}],scope:'local-trial-only',assessor:'independent-evidence-check',independentAssessment:assessment,independentAssessmentSha256:sha(assessment),caveats:['Hard check not verified.']};
const baseRun={id:runId,frozenAt:at,nodeOrder:[candidateId,reviewId,'approval'],supervisor:{graphVersion:4,awaitingConfirmation:false},nodes:{
  [candidateId]:{id:candidateId,type:'implement',publishedCommit:candidateCommit,finishedAt:at,artifactFiles:['release/app.zip']},
  [reviewId]:{id:reviewId,type:'review',attempts:3,finishedAt:at,failureReason:'timed out',nativeSessionId:'session',handoff:{consumedInputs:dossier.inputs}},
  approval:{id:'approval',type:'approval',attempts:0}}} as unknown as RunFacts;
const events=[{type:'agent.usage',record:{nodeId:reviewId,attempt:3,id:'call',status:'failed',requestedModel:'opencode/example'}}] as unknown as OrchestratorEvent[];
async function fixture(run=structuredClone(baseRun),data=dossier,content=zip,original=zip,actualEvents=events,finalPm?:TrialReceptionDeps['finalPm']){
 const root=await mkdtemp(join(tmpdir(),'trial-receipt-'));const dir=join(root,'.workflow-orchestrator','runs',run.id);await mkdir(dir,{recursive:true});
 const output=join(root,'workflow-output',data.trialFolder);await mkdir(output,{recursive:true});await writeFile(join(output,basename(data.candidatePath)),content);
 await writeFile(join(dir,'trial-handover-evidence.json'),JSON.stringify(data));let busy=false;
 const deps:TrialReceptionDeps={run:()=>run,root:()=>root,events:()=>actualEvents,busy:()=>busy,now:()=>at,blob:async()=>original,finalPm};
 const app=Fastify();registerTrialReception(app,deps);const path='/api/runs/'+run.id+'/trial-reception';
 return {app,path,dir,root,run,setBusy:(b:boolean)=>busy=b,close:async()=>{await app.close();await rm(root,{recursive:true,force:true});}};
}
it('preserves the failed model, never advances graph, explicitly records independent user trial receipt and handoff',async()=>{
 const f=await fixture();try{const frozen=JSON.stringify(f.run);const get=await f.app.inject({method:'GET',url:f.path});const v=get.json().trial;expect(v).toMatchObject({status:'trial-ready',assessment:'PASS_FOR_LOCAL_TRIAL',reviewVerdict:'CHANGES_REQUESTED',formalStatus:'not-accepted',mergeStatus:'awaiting-human'});
  expect((await f.app.inject({method:'POST',url:f.path,payload:{token:v.token}})).statusCode).toBe(400);
  expect((await f.app.inject({method:'POST',url:f.path,payload:{token:v.token,acknowledge:'local-trial-only'},headers:{origin:'https://untrusted.invalid','sec-fetch-site':'cross-site'}})).statusCode).toBe(403);
  expect((await f.app.inject({method:'POST',url:f.path,payload:{token:'b'.repeat(64),acknowledge:'local-trial-only'}})).statusCode).toBe(409);
  const post=await f.app.inject({method:'POST',url:f.path,payload:{token:v.token,acknowledge:'local-trial-only'}});expect(post.statusCode).toBe(200);expect(post.json().trial).toMatchObject({status:'trial-accepted',formalStatus:'not-accepted',mergeStatus:'conditional-trial-only-pending',reviewVerdict:'CHANGES_REQUESTED'});expect(post.json().trial.handoff).toContain('禁止重跑');
  const saved=await readFile(join(f.dir,'trial-reception.json'),'utf8');expect(JSON.parse(saved)).toMatchObject({actor:'user',scope:'local-trial-only',mergeHandoff:'conditional-trial-only-pending'});
  expect((await f.app.inject({method:'POST',url:f.path,payload:{token:v.token,acknowledge:'local-trial-only'}})).json().trial.status).toBe('trial-accepted');expect(await readFile(join(f.dir,'trial-reception.json'),'utf8')).toBe(saved);expect(JSON.stringify(f.run)).toBe(frozen);
 }finally{await f.close();}
});
it.each(['wrong zip','wrong original blob','changed review input','changed native call','model pass falsification','wrong assessor','busy run','stale graph'])('rejects %s',async(kind)=>{
 const run=structuredClone(baseRun),d=structuredClone(dossier),calls=structuredClone(events);let contents=zip,original=zip;
 if(kind==='wrong zip')contents=Buffer.from('tampered');if(kind==='wrong original blob')original=Buffer.from('tampered');
 if(kind==='changed review input')run.nodes[candidateId]!.publishedCommit='f'.repeat(40);
 if(kind==='changed native call')(calls[0] as any).record.id='other';if(kind==='model pass falsification')(d as any).verdict='PASS';
 if(kind==='wrong assessor')d.independentAssessment+='tampered';
 const f=await fixture(run,d,contents,original,calls);try{if(kind==='busy run')f.setBusy(true);
 const before=await f.app.inject({method:'GET',url:f.path});if(kind==='stale graph'){expect(before.json().trial).not.toBeNull();run.supervisor!.graphVersion++;expect((await f.app.inject({method:'POST',url:f.path,payload:{token:before.json().trial.token,acknowledge:'local-trial-only'}})).statusCode).toBe(409);}else expect(before.json().trial).toBeNull();
 }finally{await f.close();}
});
// Opt-in real replay: no production writes; copy only the cond. dossier into temp.
it.skipIf(!process.env.TRIAL_REPLAY_ROOT)('reuses graph 4 after actual graph 5 reset, preserves both model attempts, blocks normal mutations and requires user acceptance before host merge',async()=>{
 const root=process.env.TRIAL_REPLAY_ROOT!,q=process.env.TRIAL_REPLAY_QA!,old=process.env.TRIAL_ORIGINAL_QA!,data=JSON.parse(await readFile(join(old,'trial-handover-evidence.json'),'utf8'));
 const dir=join(root,'.workflow-orchestrator','runs',data.runId),raw=await readFile(join(dir,'events.jsonl'));
 const journal=raw.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)) as OrchestratorEvent[];
 const state=journal.reduce(reduce,emptyState());const run=state.runs[data.runId]!;expect(run.supervisor?.graphVersion).toBe(5);expect(run.pausedAt).toBeTruthy();expect(run.nodes['offline-candidate']?.publishedCommit).toBeUndefined();
 const content=await readFile(join(root,'workflow-output',data.trialFolder,basename(data.candidatePath)));
 const f=await fixture(run,data,content,content,journal);try{
   // Dossier bytes are hash-bound to independently prepared branch; preserve exact bytes.
   await copyFile(join(old,'trial-handover-evidence.json'),join(f.dir,'trial-handover-evidence.json'));
   await copyFile(join(q,'trial-conditional-branch.json'),join(f.dir,'trial-conditional-branch.json'));
   expect(await conditionalTrialLocked(f.root,data.runId)).toBe(true);
   const get=await f.app.inject({method:'GET',url:f.path});const v=get.json().trial;
   expect(v).not.toBeNull();expect(v).toMatchObject({status:'trial-ready',formalStatus:'not-accepted',reviewVerdict:'CHANGES_REQUESTED',branch:{sourceGraph:4,activeGraph:5,disposition:'waived-for-local-trial-only',latestReview:{attempt:4,verdict:'changes_requested'}}});expect(v.branch.reusedNodes.length).toBe(9);
   const postMerge={token:v.token,acknowledge:'merge-approved-local-trial-only'};
   expect((await f.app.inject({method:'POST',url:f.path+'/merge',payload:postMerge})).statusCode).toBe(409);
   const before=JSON.stringify(run);
   const accepted=(await f.app.inject({method:'POST',url:f.path,payload:{token:v.token,acknowledge:'local-trial-only'}}));expect(accepted.statusCode).toBe(200);expect(accepted.json().trial.mergeStatus).toBe('conditional-trial-only-pending');
   const merged=await f.app.inject({method:'POST',url:f.path+'/merge',payload:postMerge});expect(merged.statusCode).toBe(200);expect(merged.json().trial.mergeStatus).toBe('conditional-trial-merged');expect(merged.json().trial.formalStatus).toBe('not-accepted');
   const out=JSON.parse(await readFile(join(f.root,'workflow-output',data.trialFolder,'conditional-delivery-receipt.json'),'utf8'));expect(out.inputs.length).toBe(7);expect(out.actor).toBe('orchestrator-host');expect(out.formalAcceptance).toBe('not_granted');
   expect(JSON.stringify(run)).toBe(before);expect(sha(await readFile(join(dir,'events.jsonl')))).toBe(sha(raw));
   expect(await conditionalTrialLocked(f.root,data.runId)).toBe(true);
   // New graph invalidates snapshot branch; no mutation to live run possible.
   run.supervisor!.graphVersion++;expect((await f.app.inject({method:'GET',url:f.path})).json().trial).toBeNull();expect(await conditionalTrialLocked(f.root,data.runId)).toBe(true);
 }finally{await f.close();}
});


it.skipIf(!process.env.TRIAL_REPLAY_ROOT).each(['confirmed','wrong package','missing usage','declined'] as const)('final PM exactly once on original accepted snapshot: %s',async(kind)=>{
 const root=process.env.TRIAL_REPLAY_ROOT!,q=process.env.TRIAL_REPLAY_QA!,old=process.env.TRIAL_ORIGINAL_QA!,data=JSON.parse(await readFile(join(old,'trial-handover-evidence.json'),'utf8'));
 const dir=join(root,'.workflow-orchestrator','runs',data.runId),raw=await readFile(join(dir,'events.jsonl'));
 const journal=raw.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)) as OrchestratorEvent[];
 const run=journal.reduce(reduce,emptyState()).runs[data.runId]!;
 const content=await readFile(join(root,'workflow-output',data.trialFolder,basename(data.candidatePath)));
 let invoked=0,published=0,seenPrompt='';
 const profile={agentId:'codex',model:'gpt-6.2-sol',reasoning:'high'};
 const f=await fixture(run,data,content,content,journal,{
  profile:()=>profile,
  invoke:async(_run,_profile,prompt)=>{
   invoked++;seenPrompt=prompt;
   const facts=JSON.parse(prompt.split('\n').at(-1)!);
   if(kind!=='missing usage')for(const status of ['pending','completed'] as const)journal.push({type:'agent.usage',runId:data.runId,at,record:{id:'final-call',agentId:profile.agentId,requestedModel:profile.model,title:'条件交付最终核对',startedAt:at,status}} as OrchestratorEvent);
   return {callId:'final-call',output:JSON.stringify({disposition:kind==='declined'?'cannot_confirm':'confirm_local_trial',packageSha256:kind==='wrong package'?'e'.repeat(64):facts.packageSha256,mergeSha256:facts.hostMerge.sha256,summary:'verified review answer',knownLimits:['clean machine not verified']})};
  },
  publish:async()=>{published++;}
 });
 try{
  await copyFile(join(old,'trial-handover-evidence.json'),join(f.dir,'trial-handover-evidence.json'));
  await copyFile(join(q,'trial-conditional-branch.json'),join(f.dir,'trial-conditional-branch.json'));
  const v=(await f.app.inject({method:'GET',url:f.path})).json().trial;
  const payload={token:v.token,acknowledge:'final-pm-once-local-trial-only'};
  expect((await f.app.inject({method:'POST',url:f.path+'/finalize',payload})).statusCode).toBe(409);
  expect(invoked).toBe(0);
  expect((await f.app.inject({method:'POST',url:f.path,payload:{token:v.token,acknowledge:'local-trial-only'}})).statusCode).toBe(200);
  expect((await f.app.inject({method:'POST',url:f.path+'/merge',payload:{token:v.token,acknowledge:'merge-approved-local-trial-only'}})).statusCode).toBe(200);
  const mergePath=join(f.root,'workflow-output',data.trialFolder,'conditional-delivery-receipt.json');
  const unchanged=await readFile(mergePath);
  expect((await f.app.inject({method:'POST',url:f.path+'/finalize',payload,headers:{origin:'https://bad.invalid','sec-fetch-site':'cross-site'}})).statusCode).toBe(403);
  const before=JSON.stringify(run);
  const response=await f.app.inject({method:'POST',url:f.path+'/finalize',payload});
  expect(response.statusCode,response.body).toBe(200);
  const result=response.json().trial;
  expect(result.mergeStatus).toBe('conditional-trial-merged');expect(result.formalStatus).toBe('not-accepted');
  expect(result.finalPm.status).toBe(kind==='confirmed'||kind==='declined'?'returned':'failed');
  if(kind==='confirmed'||kind==='declined')expect(result.finalPm.answer.disposition).toBe(kind==='confirmed'?'confirm_local_trial':'cannot_confirm');
  expect(invoked).toBe(1);expect(published).toBe(1);expect(seenPrompt).toContain('CHANGES_REQUESTED');expect(seenPrompt).toContain('不能');expect(JSON.stringify(run)).toBe(before);
  expect(sha(await readFile(mergePath))).toBe(sha(unchanged));
  expect((await f.app.inject({method:'POST',url:f.path+'/finalize',payload})).statusCode).toBe(409);
  expect(invoked).toBe(1);
  expect(sha(await readFile(join(dir,'events.jsonl')))).toBe(sha(raw));
 }finally{await f.close();}
});
