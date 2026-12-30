import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newSupervisorFacts,type AgentRunner,type RunFacts} from '@orchestrator/core';
import {expect,it,afterEach,vi} from 'vitest';
import {buildApp,type AppContext} from '../src/app.js';
import {RetryReceipts} from '../src/retry-receipts.js';
const id='run-operation-receipt',nodeId='fix',url='/api/runs/'+id,route=url+'/nodes/'+nodeId+'/retry-receipts';
let root='',ctx:AppContext|undefined;
const at=()=>new Date().toISOString();
afterEach(async()=>{await ctx?.app.close();ctx=undefined;if(root)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});root='';vi.unstubAllEnvs();});
async function open(runner?:AgentRunner){
  if(!root)root=await mkdtemp(join(tmpdir(),'wf-retry-receipt-'));
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'worktrees'));
  ctx=await buildApp({logger:false,logPath:join(root,'journal.jsonl'),runner,...(!runner&&{catalog:[]})});return ctx;
}
async function seed(withUpstream=false){
  const {store}=ctx!;
  const run:RunFacts={id,title:'回执测试',summary:'',goal:'本地回归',workspaceRoot:root,specVersion:'v1',createdAt:at(),stage:'execute',
    nodeOrder:[nodeId],nodes:{[nodeId]:{id:nodeId,type:'implement',title:'fix',description:'',agentId:'codex',files:[],dependsOn:[],attempts:0,maxAttempts:3}}};
  if(withUpstream){
    run.nodes.base={id:'base',type:'implement',title:'Upstream',description:'',files:[],dependsOn:[],attempts:0,maxAttempts:1};
    run.nodes.fix!.dependsOn=['base'];
    run.nodeOrder.unshift('base');
  }
  await store.emit({type:'run.created',at:at(),runId:id,run});await store.emit({type:'run.frozen',at:at(),runId:id});
  await store.emit({type:'node.failed',at:at(),runId:id,nodeId,reason:'fixture failure'});
}
const post=(path:string,payload:object)=>ctx!.app.inject({method:'POST',url:path,payload});
const preview=async()=>(await ctx!.app.inject(url+'/nodes/'+nodeId+'/retry-preview')).json().token;
it('HTTP: concurrent confirmations and post-restart replays never start a second worker; successful request remains readable',async()=>{
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(r=>{enter=r;}),gate=new Promise<void>(r=>{release=r;});let calls=0;
  await open({async run(){calls++;enter();await gate;return {ok:true,output:'done',exitCode:0};}});await seed();
  const body={nodeId,previewToken:await preview(),requestId:randomUUID()};
  const first=post(url+'/retry-failed',body).then(r=>r);
  try{
    await entered;
    const current=await ctx!.app.inject(route+'/'+body.requestId);expect(current.json().receipt.state).toBe('running');
    const duplicate=await post(url+'/retry-failed',body);expect(duplicate.json()).toMatchObject({reused:true,receipt:{state:'running'}});
    expect((await post(url+'/retry-failed',{...body,previewToken:'0'.repeat(64)})).statusCode).toBe(409);
  }finally{release();}
  const result=await first;expect(result.statusCode,result.body).toBe(200);expect(result.json()).toMatchObject({ok:true,reused:false,receipt:{state:'succeeded',requestId:body.requestId}});
  const receipt=result.json().receipt;await ctx!.app.close();await open();
  expect((await ctx!.app.inject(route)).json().receipts).toEqual([receipt]);
  expect((await post(url+'/retry-failed',body)).json()).toMatchObject({reused:true,receipt});
  expect(calls).toBe(1);expect(ctx!.store.eventsForRun(id).filter(e=>e.type==='node.reset')).toHaveLength(1);
},15000);
it('HTTP: a read-only preview becomes stale when a published input changes',async()=>{
  let calls=0;
  await open({async run(){calls++;return {ok:true,output:'unexpected',exitCode:0};}});await seed(true);
  const path=url+'/nodes/'+nodeId+'/retry-preview';
  await ctx!.store.emit({type:'node.completed',runId:id,nodeId:'base',at:at(),publishedCommit:'a'.repeat(40)});
  const count=ctx!.store.eventsForRun(id).length;
  const shown=(await ctx!.app.inject(path)).json();
  expect(shown).toMatchObject({allowed:true,execution:{previousInputsRecorded:false,inputs:[{id:'base',currentCommit:'a'.repeat(40)}]}});
  expect(ctx!.store.eventsForRun(id)).toHaveLength(count);
  await ctx!.store.emit({type:'node.completed',runId:id,nodeId:'base',at:at(),publishedCommit:'b'.repeat(40)});
  const result=await post(url+'/retry-failed',{nodeId,previewToken:shown.token,requestId:randomUUID()});
  expect(result.json()).toMatchObject({ok:false,receipt:{state:'failed',message:'运行已变化，请重新预览。'}});
  expect(ctx!.store.eventsForRun(id).some(e=>e.type==='node.reset')).toBe(false);
  expect(calls).toBe(0);
});
it('removed GitHub routes cannot read PRs or dispatch local retries',async()=>{
  await open();await seed();
  expect((await ctx!.app.inject('/api/github/pr-checks?url=https://github.com/org/project/pull/7')).statusCode).toBe(404);
  expect((await post('/api/github/pull-bindings/handoff',{})).statusCode).toBe(404);
  const body={nodeId,previewToken:await preview(),requestId:randomUUID(),prGuard:{url:'https://github.com/org/project/pull/7',headSha:'a'.repeat(40),signal:'ci'}};
  expect((await post(url+'/retry-failed',body)).statusCode).toBe(400);
  expect(ctx!.store.eventsForRun(id).filter(e=>e.type==='node.reset')).toHaveLength(0);
});
it('a new process treats an orphaned running receipt as unknown, never runs work from a duplicate ID, and does not invent a final outcome',async()=>{
  root=await mkdtemp(join(tmpdir(),'wf-orphaned-receipt-'));
  const path=async()=>join(root,'ledger.json'),a=new RetryReceipts(path),requestId=randomUUID();
  let enter!:()=>void,release!:()=>void;
  const entered=new Promise<void>(r=>{enter=r;}),gate=new Promise<void>(r=>{release=r;});
  const action={nodeId,previewToken:'a'.repeat(64)},first=a.execute(id,requestId,action,async()=>{enter();await gate;return {state:'succeeded',message:'fixture finished'};});
  await entered;
  try{
    const b=new RetryReceipts(path),other=vi.fn(async()=>({state:'failed' as const,message:'must not run'}));
    expect((await b.list(id,nodeId))[0]).toMatchObject({requestId,state:'unknown'});
    expect(await b.execute(id,requestId,action,other)).toMatchObject({kind:'existing',receipt:{requestId,state:'unknown'}});
    expect(other).not.toHaveBeenCalled();
  }finally{release();await first;}
});

it('reuses UUIDs across case changes after restart without changing original receipt spelling',async()=>{
  root=await mkdtemp(join(tmpdir(),'wf-uuid-receipt-'));
  const path=async()=>join(root,'ledger.json'),requestId='AAAABBBB-CCCC-4DDD-8EEE-FFFFFFFFFFFF';
  const action={nodeId,previewToken:'a'.repeat(64)},work=vi.fn(async()=>({state:'succeeded' as const,message:'fixture'}));
  await new RetryReceipts(path).execute(id,requestId,action,work);
  const db=new RetryReceipts(path),alias=requestId.toLowerCase();
  const replay=await db.execute(id,alias,action,work);
  expect(work).toHaveBeenCalledTimes(1);
  expect(replay).toMatchObject({kind:'existing',receipt:{requestId,state:'succeeded'}});
  expect(await db.get(id,nodeId,alias)).toMatchObject({requestId});
  expect(await db.execute(id,alias,{...action,operation:'reset'},work)).toEqual({kind:'conflict'});
  expect(work).toHaveBeenCalledTimes(1);
});
it.each(['foreign','duplicate'])('blocks %s receipt histories without rewriting the ledger',async mode=>{
  root=await mkdtemp(join(tmpdir(),'wf-ambiguous-receipt-'));
  const file=join(root,'ledger.json'),db=new RetryReceipts(async()=>file),requestId='aaaabbbb-cccc-4ddd-8eee-ffffffffffff';
  const action={nodeId,previewToken:'a'.repeat(64)},work=vi.fn(async()=>({state:'succeeded' as const,message:'fixture'}));
  await db.execute(id,requestId,action,work);
  const ledger=JSON.parse(await readFile(file,'utf8'));
  if(mode==='foreign')ledger.rows[0].runId='other';
  else ledger.rows.push({...ledger.rows[0],requestId:requestId.toUpperCase()});
  const raw=JSON.stringify(ledger);
  await writeFile(file,raw);
  await expect(db.list(id,nodeId)).rejects.toMatchObject({statusCode:409});
  await expect(db.get(id,nodeId,requestId)).rejects.toMatchObject({statusCode:409});
  await expect(db.execute(id,randomUUID(),action,work)).rejects.toMatchObject({statusCode:409});
  expect(work).toHaveBeenCalledTimes(1);
  expect(await readFile(file,'utf8')).toBe(raw);
});

it.each(['truncated','invalid-shape','node-drift','operation-drift'])('blocks %s receipt evidence without dispatch or overwrite',async mode=>{
  root=await mkdtemp(join(tmpdir(),'wf-inconsistent-receipt-'));
  const file=join(root,'ledger.json'),db=new RetryReceipts(async()=>file),requestId=randomUUID();
  const action={nodeId,previewToken:'a'.repeat(64)},work=vi.fn(async()=>({state:'succeeded' as const,message:'fixture'}));
  await db.execute(id,requestId,action,work);
  const ledger=JSON.parse(await readFile(file,'utf8'));
  if(mode==='invalid-shape')ledger.rows[0].state='invalid-evidence';
  if(mode==='node-drift')ledger.rows[0].nodeId='other';
  if(mode==='operation-drift')ledger.rows[0].operation='reset';
  const raw=mode==='truncated'?'{"version":1,"rows":[':JSON.stringify(ledger);
  await writeFile(file,raw);
  const restarted=new RetryReceipts(async()=>file);
  const conflict={statusCode:409,code:'inconsistent_retry_receipts'};
  if(mode==='truncated'||mode==='invalid-shape'){
    await expect(restarted.list(id,nodeId)).rejects.toMatchObject(conflict);
    await expect(restarted.get(id,nodeId,requestId)).rejects.toMatchObject(conflict);
  }
  await expect(restarted.execute(id,requestId,action,work)).rejects.toMatchObject(conflict);
  expect(work).toHaveBeenCalledTimes(1);
  expect(await readFile(file,'utf8')).toBe(raw);
});

it('does not overwrite a changed binding when a worker returns',async()=>{
  root=await mkdtemp(join(tmpdir(),'wf-receipt-binding-'));
  const file=join(root,'ledger.json'),db=new RetryReceipts(async()=>file);
  let changed='';
  await expect(db.execute(id,randomUUID(),{nodeId,previewToken:'a'.repeat(64)},async()=>{
    const ledger=JSON.parse(await readFile(file,'utf8'));
    ledger.rows[0].nodeId='other';
    changed=JSON.stringify(ledger);
    await writeFile(file,changed);
    return {state:'succeeded',message:'fixture'};
  })).rejects.toMatchObject({statusCode:409,code:'inconsistent_retry_receipts'});
  expect(await readFile(file,'utf8')).toBe(changed);
});

it('continues an automatic supervised wave after a single confirmed retry',async()=>{
  const seen:string[]=[];
  const {store}=await open({async run(r){seen.push(r.nodeId);return {ok:true,output:'done',exitCode:0};}});
  const start=at();
  const fix={id:nodeId,type:'implement' as const,title:'fix',description:'',agentId:'codex',files:[],dependsOn:[],attempts:0,maxAttempts:3};
  const run:RunFacts={id,title:'续跑',summary:'',goal:'自动补救',workspaceRoot:root,specVersion:'v1',createdAt:start,stage:'execute',
    supervisor:newSupervisorFacts(),frozenAt:start,nodeOrder:[nodeId,'after'],nodes:{
      fix:{...fix,startedAt:start,finishedAt:start,failureReason:'fixture failure',dispatch:{
        at:start,agentId:'codex',agentLabel:'Codex',trigger:'automatic',policy:'accept-edits',resumed:false,modelSource:'profile'}},
      after:{...fix,id:'after',title:'after',dependsOn:[nodeId]}}};
  await store.emit({type:'run.created',at:start,runId:id,run});
  const result=await post(url+'/retry-failed',{nodeId,previewToken:await preview()});
  expect(result.statusCode,result.body).toBe(200);
  await vi.waitFor(()=>expect(seen).toEqual([nodeId,'after']),{timeout:4000});
});
