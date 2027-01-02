import {afterEach,describe,it,expect,vi} from 'vitest';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {buildApp} from '../src/app.js';
import {verifyPlan} from '../src/plan-review.js';
import {DEFAULT_AGENT_PROFILES,newSupervisorFacts,type OrchestratorEvent,type RunFacts} from '@orchestrator/core';
import {generateDag,safeParseDag} from '@orchestrator/planner';
import {createOpenCodePmRunner} from '../src/opencode-pm.js';
import {nativePlannerLane,recoverPublicPlan} from '../src/planning-continuation.js';
import * as probe from '../src/probe.js';

const pm={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='opencode')!,enabled:true,availability:'ready' as const};
const model='opencode-go/fixture', sid='ses_saved_pm', goal='make demo';
const dag={title:'valid',nodes:[{id:'sample',type:'implement',agentId:'opencode',title:'demo',files:['src/a'],acceptance:['x'],deliverables:[{path:'src/a'}]}]};
const run={id:'r',goal,supervisor:{},nodes:{},nodeOrder:[],roleModels:{plan:model}} as unknown as RunFacts;
const journal=(opts:{text?:string;status?:string;role?:string;model?:string}={}):OrchestratorEvent[]=>{
 const usage={agentId:'opencode',id:'c',activityRole:opts.role??'plan',outputBinding:'admission-v1',requestedModel:opts.model??model};
 return [{type:'plan.started',agentId:pm.id},{type:'agent.usage',record:{...usage,status:'pending'}},
 {type:'agent.output',callId:'c',agentId:pm.id,kind:'text',chunk:opts.text??('PLANNER_OUTPUT_JSON\n'+JSON.stringify(dag))},
 {type:'agent.usage',record:{...usage,status:opts.status??'completed'}}].map(e=>({...e,at:'now',runId:'r'})) as OrchestratorEvent[];
};
const dirs:string[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const d of dirs.splice(0))await rm(d,{recursive:true,force:true,maxRetries:3});});
it('preserves complete outputs at both real-world former boundaries; keeps the safety limits and relative path rules',()=>{
 const larger=structuredClone(dag);larger.nodes[0]!.files=['src/**'];larger.nodes[0]!.acceptance=['字'.repeat(1269)];
 larger.nodes[0]!.deliverables=Array.from({length:25},(_,i)=>({path:'src/'+i,description:'字'.repeat(409)}));
 expect(safeParseDag(larger).success).toBe(true);expect(recoverPublicPlan(run,goal,pm.id,model,journal({text:JSON.stringify(larger)}),[pm])?.dag.nodes[0]?.deliverables).toHaveLength(25);
 expect(safeParseDag({...larger,nodes:[{...larger.nodes[0],acceptance:['x'.repeat(1601)]}]}).success).toBe(false);
 expect(safeParseDag({...dag,nodes:[{...dag.nodes[0],deliverables:[{path:'../secret'}]}]}).success).toBe(false);
});
it('recovers only an exact bound completed PM graph; never skips normal semantic verification or user feedback',()=>{
 expect(recoverPublicPlan(run,goal,pm.id,model,journal(),[pm])?.dag.title).toBe('valid');
 for(const rows of [journal({status:'interrupted'}),journal({role:'check'}),journal({model:'other'}),journal({text:'{}'}),journal().filter(e=>!(e.type==='agent.usage'&&e.record.status==='pending')),journal().map(e=>e.type==='agent.output'?{...e,callId:'other'}:e)]){
 expect(recoverPublicPlan(run,goal,pm.id,model,rows,[pm])).toBeUndefined();}
 expect(recoverPublicPlan(run,'revised',pm.id,model,journal(),[pm])).toBeUndefined();
 expect(recoverPublicPlan(run,goal,pm.id,model,journal({text:JSON.stringify({...dag,nodes:[{...dag.nodes[0],dependsOn:['missing']}]})}),[pm])).toBeUndefined();
});
it('rebuilds exact original binding across restart; a legacy, changed, conflicting or wrong-lane identity never silently starts over',()=>{
 const fact={type:'agent.session',at:'now',runId:'r',agentId:'opencode',sessionId:sid,plannerLane:'generate',sessionModel:model} as const;
 expect(nativePlannerLane(journal(),'r','generate',pm.id,model)).toEqual({required:true,id:undefined});
 expect(nativePlannerLane([...journal(),fact],'r','generate',pm.id,model)).toEqual({required:true,id:sid});
 expect(nativePlannerLane([fact],'r','amend',pm.id,model)).toEqual({required:false,id:undefined});
 expect(nativePlannerLane([fact,{...fact,sessionId:'other'}],'r','generate',pm.id,model)).toEqual({required:true,id:undefined});
 expect(nativePlannerLane([fact],'r','generate',pm.id,'other')).toEqual({required:true,id:undefined});
});
it('POST /resume resumes an interrupted legacy plan through the real API, with one saved draft, review still mandatory and zero model sends',async()=>{
 const root=await mkdtemp(join(tmpdir(),'resume-bound-route-'));dirs.push(root);
 const workspace=join(root,'project');await mkdir(workspace);
 vi.stubEnv('AGENT_RUNNER','real');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'trees'));
 vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));vi.stubEnv('AGENT_TARGET_DIR',workspace);
 // Offline fixture: CI has no OpenCode installation; keep the explicit synthetic catalogue available.
 vi.spyOn(probe,'probeCatalog').mockResolvedValue([pm]);
 const sends=vi.fn(async()=>{throw Error('fixture forbids model calls')});
 const {app,store}=await buildApp({logPath:join(root,'local','events.jsonl'),logger:false,catalog:[pm],runner:{run:sends}});
 try{await app.ready();const r={...run,createdAt:new Date().toISOString(),workspaceRoot:workspace,stage:'decompose',title:'sample',summary:'',specVersion:'v1',
      plannerAgentId:pm.id,reviewAgentId:'unavailable-test-reviewer',reviewPlan:true,supervisor:newSupervisorFacts()} as RunFacts;
   await store.registerProjectRun(r.id,workspace,true);await store.emit({type:'run.created',at:r.createdAt,runId:r.id,run:r});
   await store.emitAll(journal().map(e=>({...e,at:r.createdAt})));
   await store.emit({type:'run.paused',at:r.createdAt,runId:r.id});
   expect((await app.inject({method:'POST',url:'/api/runs/r/resume'})).statusCode).toBe(200);
   await vi.waitFor(()=>expect(store.snapshot.runs.r?.planDraft).toBeTruthy(),{timeout:4000,interval:20});
   expect(sends).not.toHaveBeenCalled();expect(store.eventsForRun(r.id).filter(e=>e.type==='plan.started')).toHaveLength(1);
   expect(store.eventsForRun(r.id).filter(e=>e.type==='plan.checking')).toHaveLength(1);
   expect(store.snapshot.runs.r?.frozenAt).toBeUndefined();
 }finally{await app.close();vi.unstubAllEnvs();}
});
it('the failed-node retry API binds the selected live model to the prior native ID; no hidden second dispatch',async()=>{
 const root=await mkdtemp(join(tmpdir(),'retry-node-route-'));dirs.push(root);const cwd=join(root,'project');await mkdir(cwd);
 vi.stubEnv('AGENT_RUNNER','real');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'trees'));vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));vi.stubEnv('AGENT_TARGET_DIR',cwd);
 const profile={...pm,cliModelCatalog:undefined};
 const calls:Array<{id?:string;strict?:boolean;model?:string}>=[];
 const {app,store}=await buildApp({logPath:join(root,'test','events.jsonl'),logger:false,catalog:[profile],runner:{run:async(req,emit)=>{
  calls.push({id:req.sessionId,strict:req.requireSameSession,model:req.model});
  emit(JSON.stringify({type:'step_start',sessionID:sid})+'\n');emit(JSON.stringify({type:'text',part:{type:'text',text:'ok'}})+'\n');return {ok:true,exitCode:0,output:'ok'};
 }}});
 try{const at=new Date().toISOString(),runId='qa-node',n={id:'impl',type:'implement' as const,agentId:pm.id,title:'sample',description:'test',dependsOn:[],files:[],attempts:0,maxAttempts:3};
  const r:RunFacts={id:runId,title:'QA exact context',summary:'',goal,workspaceRoot:cwd,stage:'execute',createdAt:at,frozenAt:at,specVersion:'v1',
    implementAgentId:pm.id,roleModels:{implement:model},nodes:{impl:n},nodeOrder:['impl']};
  await store.registerProjectRun(runId,cwd,true);
  await store.emit({type:'run.created',at,runId,run:r});
  await store.emit({type:'node.started',at,runId,nodeId:n.id,dispatch:{at,agentId:pm.id,agentLabel:'OpenCode',requestedModel:model,modelSource:'role',policy:'accept-edits',trigger:'manual',resumed:false}});
  await store.emit({type:'agent.session',at,runId,nodeId:n.id,agentId:pm.id,sessionId:sid});
  await store.emit({type:'node.failed',at,runId,nodeId:n.id,reason:'inert offline failure'});
  const preview=await app.inject({method:'GET',url:'/api/runs/'+runId+'/nodes/impl/retry-preview'});expect(preview.statusCode).toBe(200);
  const retry=await app.inject({method:'POST',url:'/api/runs/'+runId+'/retry-failed',payload:{nodeId:'impl',previewToken:preview.json().previewToken}});
  expect(retry.statusCode).toBe(200);
  expect(calls).toEqual([{id:sid,strict:true,model}]);
  expect(store.snapshot.runs[runId]!.nodes.impl).toMatchObject({nativeSessionId:sid,lastResumeSessionId:sid});
  expect(store.snapshot.runs[runId]!.nodes.impl?.failureReason).toBeUndefined();
 }finally{await app.close();vi.unstubAllEnvs();}
});
it('manual cross-check uses one stable review directory and original ID; a missing legacy receipt is not a fresh call',async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'check-native-test-'));dirs.push(cwd);
 const launched:Array<string|undefined>=[],nodes:string[]=[];
 const input={runId:'r',goal,dag:safeParseDag(dag).data!,agent:pm,model,signal:new AbortController().signal,
    workspace:{prepare:async(_r:string,n:string)=>{nodes.push(n);return cwd;},release:async()=>{}},
    runner:{run:async(req:import('@orchestrator/core').AgentRunRequest)=>{launched.push(req.sessionId);req.onNativeSession?.(sid);
       return {ok:true,exitCode:0,output:JSON.stringify({summary:'ok',findings:[]})};}}};
 expect((await verifyPlan({...input,continuation:{}})).status).toBe('checked');
 expect((await verifyPlan({...input,continuation:{id:sid,required:true}})).status).toBe('checked');
 expect((await verifyPlan({...input,continuation:{required:true}})).status).toBe('unavailable');
 expect(launched).toEqual([undefined,sid]);expect(new Set(nodes).size).toBe(1);
});
describe('restricted adapter through the real child-process/CLI argv boundary (inert local executable, zero model calls)',()=>{
 async function fixture(mode='normal'){
  const cwd=await mkdtemp(join(tmpdir(),'run-native-test-'));dirs.push(cwd);
  const f=join(cwd,'inert.mjs');
  await writeFile(f,`import fs from 'node:fs';const args=process.argv.slice(2);const send=(o)=>console.log(JSON.stringify(o));const sid=${JSON.stringify(sid)},model=${JSON.stringify(model)},mode=${JSON.stringify(mode)};fs.appendFileSync('call.log',JSON.stringify(args)+'\\n');if(args[0]==='api'){if(mode==='missing')process.exit(3);send({data:{id:sid,location:{directory:process.cwd()},model:{providerID:'opencode-go',id:'fixture'}}});}else{for await(const _ of process.stdin){};if(args.includes('--archived')||JSON.parse(process.env.OPENCODE_PERMISSION)['*']!=='deny')process.exit(4);let resumed=args.includes('--session');if(resumed&&args[args.indexOf('--session')+1]!==sid)process.exit(5);send({type:'step_start',sessionID:resumed&&mode==='mismatch'?'ses_alien':sid});send({type:'text',part:{type:'text',text:resumed?JSON.stringify(${JSON.stringify(dag)}):'invalid'}});send({type:'step_finish',part:{reason:'stop'}});}`);
  vi.spyOn(probe,'resolveExecutable').mockResolvedValue({command:process.execPath,prefixArgs:[f],path:f});
  const emitted:string[]=[];
  const go=(continuation:{id?:string;required?:boolean}={})=>generateDag(goal,[pm],{runner:createOpenCodePmRunner(),restrictedTextReply:true,
    workspace:{prepare:async()=>cwd,release:async()=>{}},onEvents:rows=>{for(const e of rows)if(e.kind==='session')emitted.push(e.sessionId!);}},
    {runId:'r',agentId:pm.id,model,continuation,maxAttempts:3});
  return {go,emitted,commands:async()=> (await readFile(join(cwd,'call.log'),'utf8')).trim().split('\n').map(l=>JSON.parse(l) as string[])};
 }
 it('starts once; automatic correction and manual post-restart retry use the same native ID after read-only preflight',async()=>{
  const x=await fixture();expect((await x.go()).attempts).toBe(2);
  expect((await x.go({id:x.emitted[0],required:true})).attempts).toBe(1);
  const commands=await x.commands();expect(commands.map(c=>c[0])).toEqual(['run','api','run','api','run']);
  const sent=commands.filter(c=>c[0]==='run');expect(sent.filter(c=>!c.includes('--session'))).toHaveLength(1);
  for(const c of sent.slice(1))expect(c[c.indexOf('--session')+1]).toBe(sid);expect(new Set(x.emitted)).toEqual(new Set([sid]));
 });
 it.each(['missing','mismatch'])('stops on %s identity without a third/new session',async(mode)=>{
  const x=await fixture(mode);await expect(x.go()).rejects.toThrow('原 CLI 会话');
  expect((await x.commands()).map(c=>c[0])).toEqual(mode==='missing'?['run','api']:['run','api','run']);
  expect(x.emitted).toEqual([sid]);
 });
});
