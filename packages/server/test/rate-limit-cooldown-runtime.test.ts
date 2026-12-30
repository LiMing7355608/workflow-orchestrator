import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type AgentProfile, type AgentRunner, type AgentRunRequest, type NodeFacts, type RunFacts, newSupervisorFacts, rateLimitedFailure } from '@orchestrator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { saveTaskDelivery } from '../src/deliveries.js';
import { GitWorktreeWorkspace } from '../src/workspace.js';

// Only the actual 60 s host cooldown is controlled; all filesystem/Git/journal,
// worker dispatcher, approval and HTTP API execution uses the real application.
const clock = vi.hoisted(() => ({
  gates: [] as Array<{ms:number;signal?:AbortSignal;release:()=>void;aborted:boolean}>,
}));
vi.mock('node:timers/promises',async importOriginal => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  return {...actual,setTimeout: (ms?:number, value?:unknown, options?:{signal?:AbortSignal}) => {
    if(ms!==60_000)return actual.setTimeout(ms,value,options);
    return new Promise((resolve,reject)=>{
      const signal=options?.signal;
      const gate={ms,signal,release:()=>{signal?.removeEventListener('abort',abort);resolve(value);},aborted:false};
      function abort(){gate.aborted=true;signal?.removeEventListener('abort',abort);reject(signal?.reason ?? new Error('aborted'));}
      clock.gates.push(gate);
      if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
    });
  }};
});

// Fault injection only for one isolated synthetic path; ordinary real filesystem IO remains untouched.
const inspectFault = vi.hoisted(()=>({path:''}));
vi.mock('node:fs/promises',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:fs/promises')>();
  return {...actual,lstat:(...args:any[])=>{
    if(inspectFault.path && String(args[0])===inspectFault.path)
      return Promise.reject(Object.assign(new Error('fixture file permissions'),{code:'EACCES'}));
    return (actual.lstat as (...args:any[])=>Promise<unknown>)(...args);
  }};
});

const limited='OpenCode：服务端限制了本次请求，请稍后再试；这不一定是余额不足。';
const httpLimited='模型接口返回 HTTP 429。请检查额度和速率限制，稍后再试。';
const profile:AgentProfile={
  id:'fixture-worker', label:'Local fixture',vendor:'test',logo:'/fixture.svg',
  launch:{bin:'fixture',args:['{prompt}'],stdin:false,parser:'plain',modelArgs:['--model','{model}']},
  capabilities:{streaming:true,structured:true,resume:false,tools:true},availability:'ready',enabled:true,
  permissionArgs:{default:[],'accept-edits':[],auto:[],'bypass-permissions':[]},
  session:{derive:'none',resumeArgs:[]},timeoutMs:60_000,defaultModel:'fixture/exact',
};
const id='run-rate-limit-fixture';
const worker='build';
const approval='approve';
const dirs:string[]=[];
const apps:AppContext[]=[];
const wait=(assert:()=>void|Promise<void>)=>vi.waitFor(assert,{timeout:12_000,interval:35});
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const pin=(p:string,...args:string[])=>execFileSync('git',['-C',p,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{windowsHide:true,encoding:'utf8'}).trim();

async function fixture(reason:string,mode:'success'|'fail-again'='success'){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cooldown-runtime-test-')));
  dirs.push(root);
  const data=join(root,'state');
  const project=join(root,'project');
  const outside=join(root,'outside.txt');
  // The scoped project is a real temporary Git checkout, never a user project.
  const {mkdir}=await import('node:fs/promises');await mkdir(project);
  await writeFile(join(project,'baseline.txt'),'original-user-file');
  await writeFile(outside,'different-project-survives');
  pin(project,'init','-q');pin(project,'add','baseline.txt');pin(project,'commit','-qm','baseline');
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','git');
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'worktrees'));
  vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  const dispatched:AgentRunRequest[]=[];
  const partialAt:string[]=[];
  let workers=0;
  const runner:AgentRunner={async run(req){
    dispatched.push(req);
    if(req.nodeId==='verify')return {ok:true,output:'VERDICT: APPROVED',exitCode:0};
    if(req.nodeId!==worker)return {ok:false,output:'',exitCode:1,error:'fixture PM analysis only, no authority to retry'};
    workers++;
    if(workers===1){
      await writeFile(join(req.cwd,'report.txt'),'abc');
      return {ok:false,exitCode:1,output:'',error:reason,diagnostic:{kind:'http',status:reason.includes('HTTP 401')?401:429}};
    }
    partialAt.push(await readFile(join(req.cwd,'report.txt'),'utf8'));
    if(mode==='fail-again')return {ok:false,exitCode:1,output:'',error:reason};
    await writeFile(join(req.cwd,'result.txt'),'verified output');
    return {ok:true,exitCode:0,output:'done'};
  }};
  const options={logPath:join(data,'events.jsonl'),catalog:[profile],runner,logger:false as const};
  const ctx=await buildApp(options);apps.push(ctx);
  const at=new Date().toISOString();
  const work:NodeFacts={id:worker,type:'implement',title:'生成两项交付物',agentId:profile.id,description:'保留原文并补足缺项',
    files:['report.txt','result.txt'],dependsOn:[],deliverables:[{path:'report.txt'},{path:'result.txt'}],
    acceptance:['保留已有报告；生成结果'],attempts:0,maxAttempts:3};
  const verify:NodeFacts={id:'verify',type:'review',title:'实际审查',agentId:profile.id,description:'只核对工作文件',
    files:[],dependsOn:[worker],acceptance:['人工审批前通过审查'],attempts:0,maxAttempts:1};
  const gate:NodeFacts={id:approval,type:'approval',title:'人工门禁',description:'要求人工确认',dependsOn:['verify'],files:[],attempts:0,maxAttempts:1,executor:'fixture-user'};
  const run:RunFacts={id,title:'隔离冷却测试',goal:'不丢文件地恢复一次',summary:'',workspaceRoot:project,createdAt:at,specVersion:'v1',stage:'execute',
    plannerAgentId:profile.id,implementAgentId:profile.id,reviewAgentId:profile.id,roleModels:{implement:'fixture/exact',review:'fixture/exact'},supervisor:newSupervisorFacts(),
    nodeOrder:[worker,'verify',approval],nodes:{[worker]:work,verify,[approval]:gate}};
  await ctx.store.registerProjectRun(id,project);
  await ctx.store.emit({type:'run.created',at,runId:id,run});
  await ctx.store.emit({type:'run.frozen',at,runId:id});
  const res=await ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/advance'});
  expect(res.statusCode,res.body).toBe(200);
  await wait(()=>expect(ctx.store.snapshot.runs[id]?.nodes[worker]?.failureReason).toBe(reason));
  return {ctx,options,root,project,outside,dispatched,partialAt};
}
const state=(ctx:AppContext)=>ctx.store.snapshot.runs[id]!;
const rescues=(ctx:AppContext)=>ctx.store.eventsForRun(id).filter(e=>e.type==='supervisor.command'&&e.receipt.kind==='rescue');
const workCalls=(d:AgentRunRequest[])=>d.filter(req=>req.nodeId===worker);
async function close(ctx:AppContext){await ctx.app.close();apps.splice(apps.indexOf(ctx),1);}
afterEach(async()=>{
  await Promise.allSettled(apps.splice(0).map(ctx=>ctx.app.close()));
  clock.gates.splice(0).forEach(g=>g.release());
  for(const root of dirs.splice(0))await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  inspectFault.path='';
  vi.unstubAllEnvs();
});

it('classifies canonical limit reasons narrowly, not account/auth or ordinary model text',()=>{
  for(const value of [limited,'HTTP 429','HTTP 429 too many requests',httpLimited,'DeepSeek Harness（ACP）：服务端限制了本次请求，请稍后再试；这不一定是余额不足。'])expect(rateLimitedFailure(value),value).toBe(true);
  for(const value of ['HTTP 401','HTTP 4290','HTTP 4299', '模型接口返回 HTTP 401。请检查密钥和模型权限。',
    'OpenCode：身份验证未通过。','OpenCode：服务端报告余额或额度不足。','模型输出举例 HTTP 429', '正常回复：HTTP 429',undefined])
    expect(rateLimitedFailure(value),value).toBe(false);
});

it.each([limited,httpLimited,'CodeBuddy：服务端限制了本次请求，请稍后再试；这不一定是余额不足。'])('honors the actual 60s cooldown and performs one durable byte-preserving rescue before downstream review and approval (%s)',async reason=>{
  const fx=await fixture(reason);
  const {ctx,dispatched,partialAt}=fx;
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const g=clock.gates[0]!;
  expect(g.ms).toBe(60_000);
  const failed=state(ctx).nodes[worker]!;
  expect(failed.recovery).toMatchObject({storage:'evidence',files:[{path:'report.txt',bytes:3}],recoveryMissing:['result.txt']});
  const revision=failed.recovery!.revision;
  const saved=join(fx.project,'.workflow-orchestrator','runs',id,'evidence','recovery',worker,revision,'report.txt');
  expect(await readFile(saved,'utf8')).toBe('abc');
  expect(workCalls(dispatched)).toHaveLength(1);
  expect(state(ctx).nodes.verify?.startedAt).toBeUndefined();
  expect(state(ctx).nodes.approve?.startedAt).toBeUndefined();
  expect(rescues(ctx)).toHaveLength(0);
  // Duplicate event notification cannot reuse a clock or launch another attempt.
  await ctx.store.emit({type:'node.failed',at:failed.finishedAt!,runId:id,nodeId:worker,reason});
  await sleep(50);
  expect(clock.gates).toHaveLength(1);
  expect(workCalls(dispatched)).toHaveLength(1);
  g.release();
  await wait(()=>expect(rescues(ctx)).toHaveLength(1));
  await wait(()=>expect(state(ctx).nodes.verify?.verdict).toBe('approved'));
  await wait(()=>expect(ctx.store.snapshot.approvals.some(a=>a.runId===id&&a.nodeId===approval&&a.status==='pending')).toBe(true));
  expect(state(ctx).supervisor?.rescueUsed[worker]).toBe(true);
  expect(workCalls(dispatched)).toHaveLength(2);
  expect(workCalls(dispatched).map(req=>req.model)).toEqual(['fixture/exact','fixture/exact']);
  expect(partialAt).toEqual(['abc']);
  expect(await readFile(saved,'utf8')).toBe('abc');
  expect(await readFile(join(fx.project,'baseline.txt'),'utf8')).toBe('original-user-file');
  expect(await readFile(fx.outside,'utf8')).toBe('different-project-survives');
  expect(state(ctx).completedAt).toBeUndefined();
  const receipt=rescues(ctx)[0];
  await close(ctx);
  const reloaded=await buildApp(fx.options);apps.push(reloaded);
  expect(rescues(reloaded)).toEqual([receipt]);
  expect(state(reloaded).supervisor?.rescueUsed[worker]).toBe(true);
  await sleep(100);
  expect(workCalls(dispatched)).toHaveLength(2);
},30_000);

it('recovers one provider-neutral network failure with verified partial evidence and keeps the human gate',async()=>{
  const fx=await fixture('Gemini CLI：无法连通模型服务或连接超时，请检查网络和代理。');
  await wait(()=>expect(rescues(fx.ctx)).toHaveLength(1));
  await wait(()=>expect(fx.ctx.store.snapshot.approvals.some(a=>a.nodeId===approval&&a.status==='pending')).toBe(true));
  expect(workCalls(fx.dispatched).map(r=>[r.agentId,r.model])).toEqual([[profile.id,'fixture/exact'],[profile.id,'fixture/exact']]);
  expect(fx.partialAt).toEqual(['abc']);expect(clock.gates).toHaveLength(0);expect(state(fx.ctx).completedAt).toBeUndefined();
},25_000);
it.each(['Codex CLI：服务端报告余额或额度不足，请检查当前账号的用量。','模型接口返回 HTTP 401。请检查密钥和模型权限。'])('emits an actionable account receipt without model substitution or paid PM retries (%s)',async reason=>{
  const fx=await fixture(reason);
  await wait(()=>expect(fx.ctx.store.eventsForRun(id).some(e=>e.type==='orchestrator.message'&&e.text.includes('未另开对话或改派模型'))).toBe(true));
  expect(fx.dispatched.map(r=>r.nodeId)).toEqual([worker]);expect(rescues(fx.ctx)).toHaveLength(0);
  expect(state(fx.ctx).nodes[worker]?.failureReason).toBe(reason);expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);

it('a second actual limit failure cannot use an additional automatic rescue or bypass the downstream gate',async()=>{
  const fx=await fixture(limited,'fail-again');
  await wait(()=>expect(clock.gates).toHaveLength(1));
  clock.gates[0]!.release();
  await wait(()=>expect(workCalls(fx.dispatched)).toHaveLength(2));
  await wait(()=>expect(state(fx.ctx).nodes[worker]?.failureReason).toBe(limited));
  await sleep(200);
  expect(rescues(fx.ctx)).toHaveLength(1);
  expect(clock.gates).toHaveLength(1);
  expect(workCalls(fx.dispatched)).toHaveLength(2);
  expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);

it('rejects same-size worktree drift after the cooldown, preserving the original evidence and neighboring project',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const failed=state(fx.ctx).nodes[worker]!;
  const file=join(workCalls(fx.dispatched)[0]!.cwd,'report.txt');
  const saved=join(fx.project,'.workflow-orchestrator','runs',id,'evidence','recovery',worker,failed.recovery!.revision,'report.txt');
  await writeFile(file,'def');
  clock.gates[0]!.release();
  await wait(async()=>expect((await fx.ctx.app.inject('/api/runs/'+id+'/messages/status')).json().pending).toBe(false));
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(await readFile(file,'utf8')).toBe('def');
  expect(await readFile(saved,'utf8')).toBe('abc');
  expect(await readFile(fx.outside,'utf8')).toBe('different-project-survives');
  expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);

it('a pause aborts a pending cooldown without rescue, restart preserves the paused failure',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const g=clock.gates[0]!;
  const response=await fx.ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/pause'});
  expect(response.statusCode,response.body).toBe(200);
  await wait(()=>expect(g.aborted).toBe(true));
  g.release();
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(state(fx.ctx).pausedAt).toBeDefined();
  await close(fx.ctx);
  const restarted=await buildApp(fx.options);apps.push(restarted);
  expect(state(restarted).pausedAt).toBeDefined();
  expect(state(restarted).nodes[worker]?.failureReason).toBe(limited);
  expect(rescues(restarted)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
},25_000);

it('re-arms a cancelled limit cooldown only after an actual explicit resume; repeated resume does not launch two workers',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  expect((await fx.ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/pause'})).statusCode).toBe(200);
  await wait(()=>expect(clock.gates[0]!.aborted).toBe(true));
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect((await fx.ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/resume'})).statusCode).toBe(200);
  await wait(()=>expect(clock.gates).toHaveLength(2));
  expect((await fx.ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/resume'})).statusCode).toBe(200);
  clock.gates[1]!.release();
  await wait(()=>expect(rescues(fx.ctx)).toHaveLength(1));
  await wait(()=>expect(fx.ctx.store.snapshot.approvals.some(a=>a.nodeId===approval&&a.status==='pending')).toBe(true));
  expect(clock.gates).toHaveLength(2);expect(workCalls(fx.dispatched)).toHaveLength(2);
},25_000);

it('documents restart during the waiting interval: no unapproved replay, failure and recovery survive, and no fake cooldown settlement',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const revision=state(fx.ctx).nodes[worker]?.recovery?.revision;
  const g=clock.gates[0]!;
  await close(fx.ctx);
  expect(g.aborted).toBe(true);
  const reloaded=await buildApp(fx.options);apps.push(reloaded);
  await sleep(200);
  expect(state(reloaded).nodes[worker]).toMatchObject({failureReason:limited,recovery:{revision}});
  expect(rescues(reloaded)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(clock.gates).toHaveLength(1); // Queue itself is not persisted, requires deliberate recovery.
},25_000);

it.each(['模型接口返回 HTTP 401。请检查密钥和模型权限。','普通任务失败，回复举例 HTTP 429'])('non-limit failure does not enter the automatic cooldown path (%s)',async reason=>{
  const fx=await fixture(reason);
  await wait(async()=>expect((await fx.ctx.app.inject('/api/runs/'+id+'/messages/status')).json().pending).toBe(false));
  expect(clock.gates).toHaveLength(0);
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);


it('rejects a newly created previously missing declared delivery during cooldown',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const failed=state(fx.ctx).nodes[worker]!;
  expect(failed.recovery?.files.map(file=>file.path)).toEqual(['report.txt']);
  const missing=join(workCalls(fx.dispatched)[0]!.cwd,'result.txt');
  await writeFile(missing,'user added during cooldown');
  clock.gates[0]!.release();
  await wait(async()=>expect((await fx.ctx.app.inject('/api/runs/'+id+'/messages/status')).json().pending).toBe(false));
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(await readFile(missing,'utf8')).toBe('user added during cooldown');
  expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);


it('a deletion of an original recovery artifact during cooldown cannot begin a rescue',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const failed=state(fx.ctx).nodes[worker]!;
  const saved=join(fx.project,'.workflow-orchestrator','runs',id,'evidence','recovery',worker,failed.recovery!.revision,'report.txt');
  await unlink(join(workCalls(fx.dispatched)[0]!.cwd,'report.txt'));
  clock.gates[0]!.release();
  await wait(async()=>expect((await fx.ctx.app.inject('/api/runs/'+id+'/messages/status')).json().pending).toBe(false));
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(await readFile(saved,'utf8')).toBe('abc');
  expect(state(fx.ctx).nodes.verify?.startedAt).toBeUndefined();
},25_000);

it('refuses a new automatic rescue on a legacy partial snapshot without known absence, leaving its evidence intact',async()=>{
  const fx=await fixture(limited);
  await wait(()=>expect(clock.gates).toHaveLength(1));
  const failed=state(fx.ctx).nodes[worker]!;
  const {recoveryMissing:_absence,...legacy}=failed.recovery!;
  // Simulate old durable format in the isolated event journal, not in production.
  await fx.ctx.store.emit({type:'node.recovery.saved',at:new Date().toISOString(),runId:id,nodeId:worker,delivery:legacy});
  clock.gates[0]!.release();
  await wait(async()=>expect((await fx.ctx.app.inject('/api/runs/'+id+'/messages/status')).json().pending).toBe(false));
  expect(rescues(fx.ctx)).toHaveLength(0);
  expect(workCalls(fx.dispatched)).toHaveLength(1);
  expect(state(fx.ctx).nodes[worker]?.recovery).toEqual(legacy);
},25_000);

it('records positively observed absence, but never a linked or inaccessible parent as absent',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'cooldown-recovery-paths-')));dirs.push(root);
  const worktreeRoot=join(root,'worktrees'),cwd=join(worktreeRoot,'run','worker'),savedRoot=join(root,'saved'),out=join(root,'outside');
  await Promise.all([mkdir(cwd,{recursive:true}),mkdir(savedRoot),mkdir(out)]);
  await writeFile(join(cwd,'report.txt'),'abc');
  await writeFile(join(savedRoot,'report.txt'),'abc');
  await writeFile(join(out,'keep.txt'),'unrelated');
  const declared=[{path:'report.txt'},{path:'nested/absent.txt'}];
  const record=()=>saveTaskDelivery({root,runId:'run',nodeId:'worker',cwd,deliverables:declared,recovery:true});
  expect(await record()).toMatchObject({files:[{path:'report.txt',bytes:3}],recoveryMissing:['nested/absent.txt']});
  const ws=new GitWorktreeWorkspace(root,worktreeRoot);
  const check=()=>ws.matchesRecovery('run','worker',savedRoot,[{path:'report.txt',bytes:3}],['nested/absent.txt']);
  expect(await check()).toBe(true);
  inspectFault.path=join(cwd,'nested');
  await expect(record()).rejects.toMatchObject({code:'EACCES'});
  expect(await check()).toBe(false);
  inspectFault.path='';
  await symlink(out,join(cwd,'nested'),'junction');
  const linked=await record();
  expect(linked?.files).toEqual([{path:'report.txt',bytes:3}]);
  expect(linked?.recoveryMissing).toBeUndefined();
  expect(await check()).toBe(false);
  expect(await readFile(join(out,'keep.txt'),'utf8')).toBe('unrelated');
  expect(await ws.matchesRecovery('run','worker',savedRoot,[{path:'report.txt',bytes:3}],['../outside/keep.txt'])).toBe(false);
});
