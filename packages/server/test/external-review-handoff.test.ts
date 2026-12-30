import {afterEach,describe,it,expect,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import{execFileSync}from'node:child_process';
import {buildApp} from '../src/app.js';
import {newSupervisorFacts,reduce,emptyState,type RunFacts,type OrchestratorEvent} from '@orchestrator/core';
import {GitWorktreeWorkspace} from '../src/workspace.js';
import {digest,externalSubmit,proofError,publicDigest,replayExternal,selectHiddenCalls,type ReviewReceipt} from '../src/external-review.js';
const runId='run-external-receipt',review='independent',impl='build',gate='human',hr='a'.repeat(40),date='2026-12-29T07:44:00.000Z';
const content='Local documented command, evidence path and actual verified SQL counts (independent synthetic fixture).';
const tuple={text:content,sha256:digest(content)};
const make=(head:string,inputs:{nodeId:string;commit:string}[],at=date):ReviewReceipt=>({format:'external-review-v1',executor:'Dot 子代理 / QA',reviewedAt:at,runId,nodeId:review,reviewHead:head,verifiedInputs:inputs,decision:'approved',report:{...tuple},evidence:[{...tuple,name:'sql-proof'}],checks:[{index:0,status:'passed',observation:'Verified actual scoped SQL count and rollback in fixture.',evidence:['sql-proof']}]});
afterEach(()=>vi.unstubAllEnvs());
it('only accepts referenced evidence with matching bytes, all criteria and consistent decision',()=>{
 const a=make(hr,[{nodeId:impl,commit:hr}]);expect(proofError(a,1)).toBeUndefined();
 expect(proofError({...a,report:{...tuple,text:'altered contents after review'}},1)).toBeTruthy();
 expect(proofError(a,2)).toBeTruthy();
 expect(proofError({...a,decision:'changes_requested'},1)).toBeTruthy();
 expect(proofError({...a,checks:[{...a.checks[0]!,status:'limited'}]},1)).toBeTruthy();
 expect(proofError({...a,checks:[{...a.checks[0]!,evidence:['no-such-file']}]},1)).toBeTruthy();
 expect(externalSubmit.safeParse({expectedToken:'2'.repeat(64),receipt:{...a,executor:'MiniMax M3.1 Flash'}}).success).toBe(false);
});
it('hiding is restricted to explicitly selected terminal failures of the exact run/model and never alters usage',()=>{
 const id='89107993-657b-4e6c-ab4a-b0dce4bfa4ec',other='02a86513-36cb-4bce-ade2-295d304f3960';
 const ev=(rid:string,model:string,status:string,call=id)=>({type:'agent.usage',runId:rid,record:{id:call,status,requestedModel:model}} as unknown as OrchestratorEvent);
 const e=[ev(runId,'m','pending'),ev(runId,'m','failed'),ev(runId,'m','completed',other)];const before=JSON.stringify(e);
 expect(selectHiddenCalls(e,runId,'m',[id])).toEqual([id]);expect(JSON.stringify(e)).toBe(before);
 for(const [r,m,ids] of [[runId,'m',[other]],['x','m',[id]],[runId,'other',[id]],[runId,'m',[id,id]]] as const)
   expect(()=>selectHiddenCalls(e,r,m,[...ids])).toThrow();
});
describe.each(['approved','changes_requested'] as const)('isolated original-run owner receipt %s',(decision)=>{
 it('binds a real clean Git review checkout, stale/foreign/missing evidence denied, no provider calls or auto-signature; persistent replay',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wf-review-handoff-')),project=join(root,'project'),works=join(root,'wt'),at=new Date().toISOString();
 await mkdir(project);await mkdir(works);
 vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_DATA_DIR',join(root,'data'));vi.stubEnv('AGENT_WORKTREE_DIR',works);
 const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:project,windowsHide:true,encoding:'utf8'}).trim();
 git('init','-q');await writeFile(join(project,'entry.txt'),'base');git('add','entry.txt');git('commit','-qm','fixture');const head=git('rev-parse','HEAD');
 git('update-ref','refs/orchestrator/published/'+runId+'/'+impl+'/commit',head);
 git('update-ref','refs/orchestrator/node-base/'+runId+'/'+review,head);const wd=join(works,runId,review);
 await mkdir(join(works,runId),{recursive:true});git('worktree','add','-q','-b','node/'+runId+'/'+review,wd,head);
 const runner=vi.fn(async()=>{throw Error('A provider must not be called');});
 const ctx=await buildApp({logPath:join(root,'data','events.jsonl'),logger:false,runner:{run:runner} as never});
 try{
  await ctx.app.ready();await ctx.store.registerProjectRun(runId,project);
  const base={description:'',files:[],attempts:1,maxAttempts:3,title:'fixture',dependsOn:[]};
  const r={id:runId,title:'Scoped trial',summary:'',goal:'',createdAt:at,specVersion:'v1',workspaceRoot:project,stage:'execute',supervisor:newSupervisorFacts(),modelGrants:{implement:[],review:[{agentId:'opencode',model:'configured-reviewer'}]},nodeOrder:[impl,review,gate,'merge'],nodes:{
   [impl]:{...base,id:impl,type:'implement',finishedAt:at,publishedCommit:head},
   [review]:{...base,id:review,type:'review',agentId:'opencode',modelSlot:'R1',dependsOn:[impl],acceptance:['independently verify actual fixture'],startedAt:at,finishedAt:at,failureReason:'provider quota',controlEpoch:2},
   [gate]:{...base,id:gate,type:'approval',executor:'Human',dependsOn:[review]},merge:{...base,id:'merge',type:'route',action:'merge',dependsOn:[gate]}}}as unknown as RunFacts;
  await ctx.store.emit({type:'run.created',runId,at,run:r}); await ctx.store.emit({type:'run.frozen',runId,at});
  const uri='/api/runs/'+runId+'/nodes/'+review+'/external-review';
  const send=(method:'POST'|'GET',url:string,payload?:unknown,host='localhost')=>ctx.app.inject({method,url,headers:{host},remoteAddress:'127.0.0.1',...(payload?{payload:payload as never}:{})});
  expect((await send('GET',uri+'/preview',undefined,'untrusted.example')).statusCode).not.toBe(200);
  await ctx.store.emit({type:'run.paused',at,runId});
  expect((await send('GET',uri+'/preview')).statusCode).toBe(409);
  const resumeProbe=await send('GET',uri+'/resume-preview');expect(resumeProbe.statusCode,resumeProbe.body).toBe(200);
  expect((await send('POST',uri+'/resume',{mode:'external_review_only',expectedToken:'0'.repeat(64)})).statusCode).toBe(409);
  expect(ctx.store.snapshot.runs[runId]?.pausedAt).toBe(at);
  expect((await send('POST',uri+'/resume',{mode:'external_review_only',expectedToken:resumeProbe.json().token})).statusCode).toBe(200);
  expect(ctx.store.snapshot.runs[runId]?.pausedAt).toBeUndefined();expect(runner).not.toHaveBeenCalled();
  const preview=await send('GET',uri+'/preview');expect(preview.statusCode,preview.body).toBe(200);
  const p=preview.json(),receipt=make(head,p.verifiedInputs,at);receipt.decision=decision;if(decision!=='approved')receipt.checks[0]!.status='failed';
  const payload={expectedToken:p.token,receipt};
  expect((await send('POST',uri,{...payload,expectedToken:'4'.repeat(64)})).statusCode).toBe(409);
  expect((await send('POST',uri,{...payload,receipt:{...receipt,reviewHead:'0'.repeat(40)}})).statusCode).toBe(409);
  expect((await send('POST',uri,{...payload,receipt:{...receipt,report:{...tuple,text:'unexpected forged evidence'}}})).statusCode).toBe(422);
  await writeFile(join(wd,'foreign.txt'),'unverified');expect((await send('POST',uri,payload)).statusCode).toBe(409);await rm(join(wd,'foreign.txt'));
  const res=await send('POST',uri,payload);expect(res.statusCode,res.body).toBe(200);
  const snap=ctx.store.snapshot.runs[runId]!,node=snap.nodes[review]!;
  expect(node.agentId).toBe('opencode');expect(node.externalReview?.executor).toBe(receipt.executor);expect(node.externalReview?.verdict).toBe(decision);
  expect(ctx.store.snapshot.approvals.filter(a=>a.runId===runId&&a.status==='pending').length).toBe(decision==='approved'?1:0);
  expect(snap.nodes.merge?.startedAt).toBeUndefined();
  const events=ctx.store.eventsForRun(runId);expect(events.filter(e=>e.type==='agent.usage'||e.type==='approval.decided')).toHaveLength(0);expect(runner).not.toHaveBeenCalled();
  const replay=events.reduce(reduce,emptyState());expect(replay.runs[runId]?.nodes[review]?.externalReview).toEqual(node.externalReview);
  const external=events.find(e=>e.type==='review.external') as Extract<OrchestratorEvent,{type:'review.external'}>;
  expect(replayExternal(external)).toBe(true);expect(replayExternal({...external,summary:{...external.summary,receiptId:'0'.repeat(64)}})).toBe(false);
  const originalLog=events.length;expect((await send('POST',uri,payload)).statusCode).toBe(200);expect(ctx.store.eventsForRun(runId)).toHaveLength(originalLog);
  expect((await send('GET',uri+'/receipts/'+publicDigest(externalSubmit.parse(payload).receipt))).json().executor).toBe(receipt.executor);
 }finally{await ctx.app.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
 },30000);
});

it('publishes a real scoped correction through native Git/artifact gates and requires a NEW independent receipt before human approval',async()=>{
 const root=await mkdtemp(join(tmpdir(),'wf-specific-handoff-')),project=join(root,'project'),work=join(root,'worktrees');
 vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_DATA_DIR',join(root,'data'));vi.stubEnv('AGENT_WORKTREE_DIR',work);vi.stubEnv('AGENT_RUNNER','mock');
 await mkdir(project);await mkdir(work);const at=new Date().toISOString();
 const git=(...args:string[])=>execFileSync('git',args,{cwd:project,windowsHide:true,encoding:'utf8'}).trim();
 git('init','-q');git('config','user.name','Test author');git('config','user.email','qa@example.invalid');await writeFile(join(project,'base.txt'),'baseline');git('add','base.txt');git('commit','-qm','baseline');
 const ws=new GitWorktreeWorkspace(project,work),before=await ws.prepare(runId,impl,[],{});
 await writeFile(join(before,'owned.md'),'prior valid published content\n');
 const old=await ws.publish(runId,impl,undefined,{files:['owned.md'],deliverables:['owned.md']});
 const rev=await ws.prepare(runId,review,[impl],{[impl]:old});const oldHead=await ws.externalReviewHead(runId,review,[{nodeId:impl,commit:old}]);
 const runner=vi.fn(async()=>{throw Error('never call a model');});const ctx=await buildApp({logPath:join(root,'data','events.jsonl'),logger:false,runner:{run:runner} as never});
 try{
  await ctx.app.ready();await ctx.store.registerProjectRun(runId,project);
  const common={description:'',files:[],attempts:1,maxAttempts:3,title:'fixture',dependsOn:[]};
  const r={id:runId,title:'External producer trial',plannerAgentId:'codex',roleModels:{plan:'configured-PM-must-stay-idle'},summary:'',goal:'',createdAt:at,specVersion:'v1',workspaceRoot:project,stage:'execute',supervisor:newSupervisorFacts(),nodeOrder:[impl,review,gate,'merge'],nodes:{
   [impl]:{...common,id:impl,agentId:'opencode',type:'implement',finishedAt:at,publishedCommit:old,files:['owned.md'],deliverables:[{path:'owned.md',description:'actual disk output'}]},
   [review]:{...common,id:review,type:'review',dependsOn:[impl],acceptance:['does the one file meet spec?'],startedAt:at,finishedAt:at,failureReason:'quota'},
   [gate]:{...common,id:gate,type:'approval',dependsOn:[review]},merge:{...common,id:'merge',type:'route',action:'merge',dependsOn:[gate]}}} as unknown as RunFacts;
  await ctx.store.emit({type:'run.created',runId,at,run:r});await ctx.store.emit({type:'run.frozen',runId,at});
  const uri='/api/runs/'+runId+'/nodes/'+review+'/external-review';
  const send=(method:'GET'|'POST',url:string,payload?:unknown)=>ctx.app.inject({method,url,headers:{host:'localhost'},remoteAddress:'127.0.0.1',...(payload?{payload:payload as never}:{})});
  const init=await send('GET',uri+'/preview');expect(init.statusCode,init.body).toBe(200);const p=init.json(),fail=make(oldHead,p.verifiedInputs,at);fail.decision='changes_requested';fail.checks[0]!.status='failed';
  const bad=await send('POST',uri,{expectedToken:p.token,receipt:fail});expect(bad.statusCode,bad.body).toBe(200);const priorReceipt=bad.json().receiptId;
  const text='corrected on disk by external worker\n',patch={path:'owned.md',beforeSha256:digest('prior valid published content\n'),sha256:digest(text),text};
  const b={format:'external-rework-v1',executor:'Dot 子代理 / isolated QA',runId,reviewId:review,priorReceipt,previousHead:oldHead,reason:'actual mismatch from independent reviewer',evidence:tuple,targets:[{id:impl,priorCommit:old,files:[patch]}]};
  const wrong=await send('POST',uri+'/rework',{...b,targets:[{id:impl,priorCommit:old,files:[{...patch,path:'../external.txt'}]}]});expect(wrong.statusCode).toBe(422);
  const changed=await send('POST',uri+'/rework',{...b,targets:[{id:impl,priorCommit:old,files:[{...patch,beforeSha256:'0'.repeat(64)}]}]});expect(changed.statusCode).toBe(409);
  expect(ctx.store.snapshot.runs[runId]?.nodes[impl]?.publishedCommit).toBe(old);
  const repaired=await send('POST',uri+'/rework',b);expect(repaired.statusCode,repaired.body).toBe(200);const next=repaired.json();
  expect(next.acknowledged[impl]).not.toBe(old);expect(next.reviewHead).not.toBe(oldHead);expect(git('show',next.reviewHead+':owned.md')).toBe(text.trim());
  const s=ctx.store.snapshot.runs[runId]!;expect(s.nodes[impl]?.delivery?.fileCount).toBe(1);expect(s.nodes[impl]?.externalImplementation?.executor).toBe(b.executor);
  expect(s.nodes[review]?.externalReview).toBeUndefined();expect(s.nodes[gate]?.startedAt).toBeUndefined();expect(runner).not.toHaveBeenCalled();
  const oldResult=await send('POST',uri,{expectedToken:p.token,receipt:fail});expect(oldResult.statusCode).toBe(409);
  const native=await send('POST','/api/runs/'+runId+'/nodes/'+review+'/run',{});expect(native.statusCode).toBe(409);
  const q=(await send('GET',uri+'/preview')).json();expect(q.reviewHead).toBe(next.reviewHead);
  const success=make(q.reviewHead,q.verifiedInputs,new Date().toISOString()),res=await send('POST',uri,{expectedToken:q.token,receipt:success});expect(res.statusCode,res.body).toBe(200);
  const final=ctx.store.snapshot.runs[runId]!;expect(final.externalRework).toBeUndefined();expect(final.nodes[review]?.verifiedInputs).toEqual(q.verifiedInputs);
  expect(final.nodes[gate]?.finishedAt).toBeUndefined();expect(final.nodes['merge']?.startedAt).toBeUndefined();expect(ctx.store.snapshot.approvals.some(a=>a.runId===runId&&a.nodeId===gate&&a.status==='pending')).toBe(true);
  const ev=ctx.store.eventsForRun(runId);expect(ev.some(e=>e.type==='node.published'&&e.nodeId===impl)).toBe(true);expect(ev.some(e=>e.type==='agent.session'||e.type==='agent.usage'||e.type==='approval.decided')).toBe(false);
  expect(ev.reduce(reduce,emptyState()).runs[runId]?.nodes[impl]?.publishedCommit).toBe(next.acknowledged[impl]);expect(runner).not.toHaveBeenCalled();
  const a=ctx.store.snapshot.approvals.find(x=>x.runId===runId&&x.nodeId===gate&&x.status==='pending')!;
  const decision=await send('POST','/api/runs/'+runId+'/nodes/'+gate+'/approval',{expectedApprovalId:a.id,decision:'approve',actor:'explicit synthetic test fixture',reason:'Synthetic unit-test acceptance of owned.md; not a real user or run.'});
  expect(decision.statusCode,decision.body).toBe(200);
  await vi.waitFor(()=>{const s=ctx.store.snapshot.runs[runId];expect(s?.nodes.merge?.finishedAt).toBeTruthy();expect(s?.nodes.merge?.failureReason).toBeUndefined();expect(s?.supervisor?.awaitingConfirmation).toBe(true);},{timeout:20000,interval:150});
  await vi.waitFor(()=>expect(ctx.store.eventsForRun(runId).some(e=>e.type==='orchestrator.message'&&e.text.includes('本机试运行交付已生成，等待签收'))).toBe(true),{timeout:5000,interval:100});
  const settled=ctx.store.snapshot.runs[runId]!;const finalCommit=settled.nodes.merge?.mergeReceipt?.commit;expect(finalCommit).toBeTruthy();expect(git('rev-parse',finalCommit+'^{tree}')).toEqual(git('rev-parse',q.reviewHead+'^{tree}'));
  const end=ctx.store.eventsForRun(runId);expect(end.filter(e=>e.type==='approval.decided')).toHaveLength(1);
  expect(end.some(e=>e.type==='agent.session'||e.type==='agent.usage'||e.type==='supervisor.command')).toBe(false);expect(runner).not.toHaveBeenCalled();expect(settled.completedAt).toBeUndefined();

 }finally{await ctx.app.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
},65000);
