import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { AgentProfile, RunFacts } from '@orchestrator/core';
import { DEFAULT_AGENT_PROFILES } from '@orchestrator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { OpenCodePublicStream } from '../src/runners/spawn-public.js';
import { matchesOpenCodeSession, confirmsCompletedOpenCodeTurn } from '../src/runners/opencode-existing-session.js';
import { missingWorktreeDeliverables } from '../src/deliveries.js';
import { resolveExecutable } from '../src/probe.js';
import { SpawnAgentRunner } from '../src/runners.js';
import { buildApp } from '../src/app.js';

vi.mock('../src/probe.js', async original => ({...await original<typeof import('../src/probe.js')>(),resolveExecutable:vi.fn()}));
const git=promisify(execFile), roots: string[]=[];
async function scratch(){const p=await mkdtemp(join(tmpdir(),'owned-receipt-')); roots.push(p); return p}
afterEach(async()=>{vi.unstubAllEnvs();await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100})));});
const sid='ses_original', target='opencode-go/kimi-k3.2-flash';
const paths=['tests/measure.py','tests/walkthrough.md','reports/experience.md','reports/performance.csv',...['default','filtered','loading','empty','error'].map(s=>'visuals/'+s+'.png')];
function cli(program:string){vi.mocked(resolveExecutable).mockResolvedValue({command:process.execPath,path:process.execPath,prefixArgs:['-e',program,'--']});}

it('requires a fresh idle from the same completed native turn, not an earlier idle or a busy retry',()=>{
 const now=Date.now(); const raw=(time:Record<string,unknown>,outcome='succeeded')=>JSON.stringify({data:{time,outcome}});
 expect(confirmsCompletedOpenCodeTurn(raw({busy:now-100,idle:now-20}),now-120)).toBe(true);
 for(const [busy,idle,outcome] of [[now-20,now-140,'succeeded'],[now-10,now-20,'succeeded'],[now-100,now+10000,'succeeded'],[now-100,now-20,'failed'],[now-100,null,'succeeded']]){
   expect(confirmsCompletedOpenCodeTurn(raw({busy,idle},String(outcome)),now-120)).toBe(false);
 }
});
it('foreign sessions, intermediate tool events, and a new step cannot authorize final cleanup',()=>{
 const stream=new OpenCodePublicStream(()=>{},undefined,false,sid,true);
 const send=(type:string,sessionID:string,reason?:string)=>stream.push(JSON.stringify({type,sessionID,part:{reason}})+'\n');
 send('step_start',sid);send('step_finish','ses_other','stop');expect(stream.terminal).toBeUndefined();
 send('step_finish',sid,'tool-calls');expect(stream.completedTurn).toBeUndefined();
 send('step_finish',sid,'stop');expect(stream.completedTurn?.sessionId).toBe(sid);
 send('step_start',sid);expect(stream.completedTurn).toBeUndefined();expect(stream.terminal).toBeUndefined();
 send('step_finish',sid,'length');send('step_finish',sid,'stop');expect(stream.terminal?.ok).toBe(false);
});
it.each(['verified','stale','nonzero','pending','cancel'] as const)('does not confuse a final receipt, process status, and deliverables: %s',async mode=>{
 const cwd=await scratch();const meta=join(cwd,'meta.json'),log=join(cwd,'calls.txt');
 const program=[
  "const fs=require('fs'),a=process.argv.slice(1),sid='ses_original',meta="+JSON.stringify(meta)+",log="+JSON.stringify(log)+",mode="+JSON.stringify(mode)+";",
  "if(a[0]==='api'){fs.appendFileSync(log,'meta\\n');const t=JSON.parse(fs.readFileSync(meta,'utf8'));console.log(JSON.stringify({data:{id:sid,outcome:'succeeded',model:{providerID:'opencode-go',id:'kimi-k3.2-flash'},location:{directory:process.cwd()},time:mode==='stale'?{busy:t.busy,idle:t.busy-5000}:t}}));}else{",
  "fs.appendFileSync(log,'run\\n');const now=Date.now();fs.writeFileSync(meta,JSON.stringify({busy:now,idle:now}));",
  "const emit=(type,part)=>console.log(JSON.stringify({type,sessionID:sid,part}));emit('step_start',{});emit('text',{type:'text',text:'done'});emit('step_finish',{reason:'stop'});",
  "setTimeout(()=>process.exit(mode==='nonzero'?17:23),mode==='nonzero'?250:3900);}",
 ].join('\n');cli(program);
 const ac=new AbortController(), runner=new SpawnAgentRunner();
 const cancel= mode==='cancel'?setTimeout(()=>ac.abort(),450):undefined;
 let result;try{result=await runner.run({runId:'test',nodeId:'evidence',agentId:'opencode',model:target,bin:'opencode',policy:'default',argv:['opencode','run','--format','json'],cwd,timeoutMode:'idle',timeoutMs:900,
   declaredOutputsReady:async()=>mode!=='pending',signal:ac.signal},()=>{});}finally{clearTimeout(cancel);}
 const invocations=(await readFile(log,'utf8')).trim().split('\n');expect(invocations.filter(s=>s==='run')).toHaveLength(1);
 if(mode==='verified') {expect(result).toMatchObject({ok:true,timedOut:false,cancelled:false});expect(invocations).toContain('meta');}
 else if(mode==='cancel') expect(result).toMatchObject({ok:false,cancelled:true,timedOut:false});
 else expect(result).toMatchObject({ok:false,timedOut:false,exitCode:mode==='nonzero'?17:23});
 if(mode==='pending')expect(invocations).not.toContain('meta');
},15_000);

it('requires all nine artifacts at the run-node HTTP entry, preserves six completed siblings and resumes the identical native conversation on retry',async()=>{
 const root=await scratch(),project=join(root,'project'),trace=join(root,'invocations.jsonl'),meta=join(root,'native.json');
 await mkdir(project);await git('git',['init','-q'],{cwd:project,windowsHide:true});
 for(const [k,v] of [['user.name','QA'],['user.email','qa@local.invalid']])await git('git',['config',k!,v!],{cwd:project,windowsHide:true});
 await git('git',['commit','-q','--allow-empty','-m','initial'],{cwd:project,windowsHide:true});
 vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'worktrees'));
 const r=new SpawnAgentRunner(); const p:AgentProfile={...DEFAULT_AGENT_PROFILES.find(a=>a.id==='opencode')!,enabled:true,availability:'ready',timeoutMs:700};
 const marker=join(root,'next');const program=[
  "const fs=require('fs'),p=require('path'),a=process.argv.slice(1),sid='ses_original',meta="+JSON.stringify(meta)+",out="+JSON.stringify(trace)+",next="+JSON.stringify(marker)+",paths="+JSON.stringify(paths)+";",
  "let t=fs.existsSync(meta)?JSON.parse(fs.readFileSync(meta,'utf8')):{};const model={providerID:'opencode-go',id:'kimi-k3.2-flash'};",
  "if(a[0]==='api'){console.log(JSON.stringify({data:{id:sid,model,location:{directory:t.cwd},time:t.time,outcome:'succeeded'}}));}else{",
  "const second=fs.existsSync(next);fs.appendFileSync(out,JSON.stringify({cwd:process.cwd(),resume:a.includes('--session')?a[a.indexOf('--session')+1]:null,model:a[a.indexOf('-m')+1]})+'\\n');",
  "if(second&&(!a.includes('--session')||a[a.indexOf('--session')+1]!==sid||process.cwd()!==t.cwd))process.exit(91);",
  "for(const f of (second?paths:paths.slice(0,2))){fs.mkdirSync(p.dirname(f),{recursive:true});fs.writeFileSync(f,'synthetic evidence: '+f);}",
  "let now=Date.now();t={cwd:process.cwd(),time:{busy:now,idle:now}};fs.writeFileSync(meta,JSON.stringify(t));",
  "const emit=(type,part)=>console.log(JSON.stringify({type,sessionID:sid,part}));emit('step_start',{});emit('text',{type:'text',text:second?'verified':'background measurement pending'});emit('step_finish',{reason:'stop',id:'f',tokens:{input:2}});",
  "setTimeout(()=>process.exit(23),second?5500:52000); }",
 ].join('\n');cli(program);
 const runId='run-trial-evidence',nodeId='visual-evidence',at=new Date().toISOString();
 const {app,store}=await buildApp({logPath:join(root,'events.jsonl'),catalog:[p],runner:r,logger:false});
 try {
   await app.ready();await store.registerProjectRun(runId,project);
   const n={id:nodeId,type:'implement' as const,title:'验证视觉与性能',description:'合成证据',dependsOn:[],files:['tests/**','reports/**','visuals/**'],agentId:'opencode',model:target,attempts:0,maxAttempts:3,deliverables:paths.map(path=>({path,description:'fixture'}))};
   const siblings=Object.fromEntries(Array.from({length:6},(_,i)=>['done-'+i,{...n,id:'done-'+i,files:[],deliverables:[],finishedAt:at}]));
   const run={id:runId,stage:'execute',title:'evidence',goal:'evidence',summary:'',workspaceRoot:project,specVersion:'v1',createdAt:at,nodeOrder:[...Object.keys(siblings),nodeId],nodes:{...siblings,[nodeId]:n},implementAgentId:'opencode',roleModels:{implement:target}} as unknown as RunFacts;
   await store.emit({type:'run.created',at,runId,run}); await store.emit({type:'run.frozen',at,runId});
   async function dispatch(){const res=await app.inject({method:'POST',url:'/api/runs/'+runId+'/nodes/'+nodeId+'/run'});expect(res.statusCode,res.body.slice(0,400)).toBe(200);
     const limit=Date.now()+45000;while(Date.now()<limit){const n=store.snapshot.runs[runId]?.nodes[nodeId];if(n?.finishedAt)return n;await new Promise(r=>setTimeout(r,30))}throw Error('node did not settle');}
   const first=await dispatch();expect(first.failureReason).toContain('未找到已写入的交付文件');for(const f of paths.slice(2))expect(first.failureReason).toContain(f);
   expect(first.recovery?.fileCount).toBe(2);expect(first.publication).toBeUndefined();expect(first.nativeSessionId).toBe(sid);
   await writeFile(marker,'yes');const second=await dispatch();expect(second.failureReason).toBeUndefined();expect(second.delivery?.fileCount).toBe(9);expect(second.nativeSessionId).toBe(sid);
   const facts=store.eventsForRun(runId);expect(facts.filter(e=>e.type==='node.completed'&&e.nodeId===nodeId)).toHaveLength(1);expect(facts.filter(e=>e.type==='node.started'&&e.nodeId!==nodeId)).toHaveLength(0);
   const log=(await readFile(trace,'utf8')).trim().split('\n').map(x=>JSON.parse(x));expect(log).toHaveLength(2);expect(log[1]).toMatchObject({resume:sid,cwd:log[0].cwd,model:target});expect(log[0].model).toBe(target);
   for(const k of Object.keys(siblings))expect(store.snapshot.runs[runId]?.nodes[k]?.finishedAt).toBe(at);
 }finally{await app.close();}
},70_000);

it('a removal declaration is not satisfied by a surviving file, and a directory is not a deliverable',async()=>{
 const root=await scratch();await mkdir(join(root,'reports'));await writeFile(join(root,'remove.txt'),'original');
 expect(await missingWorktreeDeliverables(root,[{path:'remove.txt',description:'delete',kind:'remove'},{path:'reports',description:'report'},{path:'absent',kind:'remove',description:'delete'}])).toEqual(['remove.txt','reports']);
});

it.each(['Agent 连续 600 秒无可观察进展','Agent 连续 300 秒无可观察进展','节点产物保存失败：未找到已写入的交付文件。reports/report.md'])('verifies a strict supervised partial retry, including old journals; protects changed evidence (%s)',async reason=>{
 const root=await scratch(),project=join(root,'project'),trees=join(root,'trees');await mkdir(project);
 await git('git',['init','-q'],{cwd:project,windowsHide:true});for(const [k,v] of [['user.name','QA'],['user.email','qa@local.invalid']])await git('git',['config',k!,v!],{cwd:project,windowsHide:true});
 await git('git',['commit','-q','--allow-empty','-m','initial'],{cwd:project,windowsHide:true});vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',trees);vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
 const {GitWorktreeWorkspace}=await import('../src/workspace.js'), {newSupervisorFacts}=await import('@orchestrator/core'),{saveTaskDelivery}=await import('../src/deliveries.js');
 const id='run-legacy-evidence',n='capture',at=new Date(Date.now()-60_000).toISOString(),files=['tests/measure.py','reports/report.md'],deliverables=files.map(path=>({path}));
 const calls:{sessionId?:string;cwd:string;model?:string;agentId:string}[]=[];
 const agent: AgentProfile={...DEFAULT_AGENT_PROFILES.find(a=>a.id==='opencode')!,enabled:true,availability:'ready',defaultModel:target};
 const ctx=await buildApp({logPath:join(root,'events.jsonl'),catalog:[agent],logger:false,runner:{run:async(req,feed)=>{
   if(req.nodeId!==n)return {ok:false,exitCode:1,output:'',error:'synthetic non-worker'};
   calls.push({sessionId:req.sessionId,cwd:req.cwd,model:req.model,agentId:req.agentId});
   if(req.sessionId!==sid||req.model!==target)throw Error('changed identity');
   feed(JSON.stringify({type:'step_start',sessionID:sid})+'\n');await mkdir(join(req.cwd,'reports'),{recursive:true});await writeFile(join(req.cwd,files[1]!),'synthetic measured evidence');return {ok:true,exitCode:0,output:'done'};
 }}});
 try{
   await ctx.app.ready();await ctx.store.registerProjectRun(id,project);const superFacts=newSupervisorFacts();superFacts.rescueUsed[n]=true;
   const node={id:n,type:'implement' as const,title:n,description:n,dependsOn:[],files:['tests/**','reports/**'],agentId:'opencode',deliverables,attempts:0,maxAttempts:3};
   const run:RunFacts={id,stage:'execute',title:n,goal:n,summary:'',createdAt:at,specVersion:'v1',workspaceRoot:project,implementAgentId:'opencode',roleModels:{implement:target},supervisor:superFacts,nodes:{[n]:node},nodeOrder:[n]};
   await ctx.store.emit({type:'run.created',runId:id,at,run});await ctx.store.emit({type:'run.frozen',runId:id,at});const w=new GitWorktreeWorkspace(project,trees),cwd=await w.prepare(id,n);await mkdir(join(cwd,'tests'));const partial=join(cwd,files[0]!);await writeFile(partial,'preserved original');
   await ctx.store.emit({type:'node.started',at,runId:id,nodeId:n,dispatch:{at,trigger:'automatic',agentId:'opencode',agentLabel:'OpenCode',policy:'accept-edits',modelSource:'role',requestedModel:target,resumed:false}});
   await ctx.store.emit({type:'agent.session',at,runId:id,nodeId:n,agentId:'opencode',sessionId:sid});
   const late=reason.startsWith('Agent 连续 600');
   if(late){await mkdir(join(cwd,'reports'));await writeFile(join(cwd,files[1]!),'late samples');}
   const evidence=await saveTaskDelivery({root:project,runId:id,nodeId:n,cwd,deliverables,recovery:true});expect(evidence?.recoveryMissing).toEqual(late?[]:[files[1]]);
   await ctx.store.emit({type:'node.recovery.saved',at,runId:id,nodeId:n,delivery:evidence!});await ctx.store.emit({type:'node.failed',at,runId:id,nodeId:n,reason});
   const endpoint='/api/runs/'+id,preview=async()=>{const response=await ctx.app.inject({method:'GET',url:endpoint+'/nodes/'+n+'/retry-preview'});expect(response.statusCode).toBe(200);return response.json() as {allowed:boolean;token:string;blockReason?:string}};
   const retry=(token:string)=>ctx.app.inject({method:'POST',url:endpoint+'/retry-failed',payload:{nodeId:n,previewToken:token}});
   const original=await preview();expect(original.allowed,original.blockReason).toBe(true);
   await writeFile(partial,'manual edit retained');const changed=await preview();expect(changed.allowed).toBe(false);expect((await retry(changed.token)).statusCode).toBe(409);expect(calls).toHaveLength(0);expect(await readFile(partial,'utf8')).toBe('manual edit retained');
   await writeFile(partial,'preserved original');const unchanged=await preview();expect(unchanged.allowed,unchanged.blockReason).toBe(true);const result=await retry(unchanged.token);expect(result.statusCode,result.body.slice(0,300)).toBe(200);
   expect(calls).toEqual([{sessionId:sid,agentId:'opencode',model:target,cwd}]);expect(ctx.store.snapshot.runs[id]?.nodes[n]?.delivery?.fileCount).toBe(2);
 }finally{await ctx.app.close();}
},35_000);

it('strict resume rejects a currently busy native session before sending the prompt',async()=>{
 const cwd=await scratch(),trace=join(cwd,'operations.log');
 const program="const fs=require('fs'),a=process.argv.slice(1);fs.appendFileSync("+JSON.stringify(trace)+",a[0]+'\\n');if(a[0]!=='api')process.exit(42);console.log(JSON.stringify({data:{id:'ses_original',model:{providerID:'opencode-go',id:'kimi-k3.2-flash'},time:{idle:800,busy:900},outcome:'succeeded',location:{directory:process.cwd()}}}));";cli(program);
 const r=await new SpawnAgentRunner().run({runId:'busy',nodeId:'original',agentId:'opencode',bin:'opencode',model:target,sessionId:sid,requireSameSession:true,argv:['opencode','run','--session',sid,'--format','json'],policy:'default',cwd,timeoutMs:500},()=>{});
 expect(r.ok).toBe(false);expect(r.error).toContain('仍在执行');expect((await readFile(trace,'utf8')).trim()).toBe('api');
});

it('extends silence only for this active OpenCode session, model, directory and turn',async()=>{
 const now=Date.now(), identity={id:sid,model:{providerID:'opencode-go',id:'kimi-k3.2-flash'},location:{directory:process.cwd()}};
 const expected={id:sid,cwd:process.cwd(),model:'opencode-go/kimi-k3.2-flash'};
 const row=JSON.stringify({data:{...identity,time:{busy:now-200,idle:now-300}}});
 expect(await matchesOpenCodeSession(row,expected,now-500)).toBe(true);
 expect(await matchesOpenCodeSession(row,expected)).toBe(false);
 expect(await matchesOpenCodeSession(row,expected,now-100)).toBe(false);
 for(const change of [{id:'ses_other'},{model:'opencode-go/other'},{cwd:tmpdir()}]){
   expect(await matchesOpenCodeSession(row,{...expected,...change},now-500)).toBe(false);
 }
});
