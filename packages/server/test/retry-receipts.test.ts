import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {AgentRunner,RunFacts} from '@orchestrator/core';
import {expect,it,afterEach,vi} from 'vitest';
import {buildApp,type AppContext} from '../src/app.js';
import {RetryReceipts} from '../src/retry-receipts.js';
const id='run-operation-receipt',nodeId='fix',url='/api/runs/'+id,route=url+'/nodes/'+nodeId+'/retry-receipts';
let root='',ctx:AppContext|undefined;
const at=()=>new Date().toISOString();
afterEach(async()=>{await ctx?.app.close();ctx=undefined;if(root)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});root='';vi.unstubAllEnvs();});
async function open(runner?:AgentRunner,githubFetch?:typeof fetch){
  if(!root)root=await mkdtemp(join(tmpdir(),'wf-retry-receipt-'));
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'worktrees'));
  ctx=await buildApp({logger:false,logPath:join(root,'journal.jsonl'),runner,githubFetch,...(!runner&&{catalog:[]})});return ctx;
}
async function seed(){
  const {store}=ctx!;
  const run:RunFacts={id,title:'回执测试',summary:'',goal:'本地回归',workspaceRoot:root,specVersion:'v1',createdAt:at(),stage:'execute',
    nodeOrder:[nodeId],nodes:{[nodeId]:{id:nodeId,type:'implement',title:'fix',description:'',agentId:'codex',files:[],dependsOn:[],attempts:0,maxAttempts:3}}};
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
it('HTTP: a failed PR guard is recorded as failed, without reset or automatic redelivery',async()=>{
  const fetcher=vi.fn<typeof fetch>(async()=>{throw Error('offline');});
  await open(undefined,fetcher);await seed();
  const prGuard={url:'https://github.com/org/project/pull/7',headSha:'a'.repeat(40),signal:'ci'};
  expect((await post('/api/github/pull-bindings',{url:prGuard.url,headSha:prGuard.headSha,runId:id,nodeId})).statusCode).toBe(200);
  const body={nodeId,previewToken:await preview(),requestId:randomUUID(),prGuard};
  const first=await post(url+'/retry-failed',body);expect(first.json()).toMatchObject({ok:false,receipt:{state:'failed',signal:'ci'}});
  const n=fetcher.mock.calls.length;expect(n).toBeGreaterThan(0);
  expect((await post(url+'/retry-failed',body)).json()).toMatchObject({reused:true,receipt:{state:'failed'}});
  expect(fetcher).toHaveBeenCalledTimes(n);expect(ctx!.store.eventsForRun(id).filter(e=>e.type==='node.reset')).toHaveLength(0);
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
