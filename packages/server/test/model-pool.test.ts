import {expect, it, vi} from 'vitest';
import type {AgentRunRequest} from '@orchestrator/core';
import {ModelPool} from '../src/model-pool';
import {compareExpectedJson} from '../src/field-check';
import {buildApp} from '../src/app';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const input=(runId:string,nodeId:string,model='m'):AgentRunRequest=>({
  runId,nodeId,model,agentId:'cli',argv:[],bin:'cli',cwd:'.',timeoutMs:1000,policy:'default'
});
function fixture(total:number){
  const started:string[]=[];
  const release=new Map<string,()=>void>();
  const pool=new ModelPool({run:async req=>{
    started.push(req.nodeId);
    await new Promise<void>(resolve=>release.set(req.nodeId,resolve));
    return {ok:true,output:'',exitCode:0};
  }},{total,perModel:1},()=>undefined,()=>{});
  return {pool,started,release,run:(req:AgentRunRequest)=>pool.run(req,()=>{})};
}

it('reserves slots across runs, skips blocked models and cancels queued calls only', async()=>{
  const {pool,started,release,run}=fixture(2);
  const a=run(input('one','a')), b=run(input('two','b')), c=run(input('two','c','other'));
  const abort=new AbortController();
  const d=run({...input('one','d'),signal:abort.signal});
  expect(started).toEqual(['a','c']);
  expect(pool.snapshot('two').waiting).toMatchObject([{nodeId:'b',reason:'model'}]);
  abort.abort();
  expect((await d).cancelled).toBe(true);
  expect(await pool.cancel({runId:'two',nodeId:'b'})).toBe(0);
  expect((await b).cancelled).toBe(true);
  release.get('a')!();release.get('c')!();await Promise.all([a,c]);
  expect(pool.snapshot()).toMatchObject({busy:0,queued:0});
  expect(started).toEqual(['a','c']);
});

it('alternates runs and applies higher and lower limits without terminating work',async()=>{
  const {pool,started,release,run}=fixture(1);
  const a=run(input('one','a')),b=run(input('one','b')),c=run(input('two','c'));
  release.get('a')!();await a;
  expect(started).toEqual(['a','c']);
  pool.configure({total:2,perModel:2});
  expect(started).toEqual(['a','c','b']);
  pool.configure({total:1,perModel:1});
  expect(pool.snapshot().busy).toBe(2);
  release.get('b')!();release.get('c')!();await Promise.all([b,c]);
});

it('releases a slot when a transport throws',async()=>{
  const pool=new ModelPool({run:async()=>{throw new Error('offline');}},{total:1,perModel:1},()=>undefined,()=>{});
  await expect(pool.run(input('one','a'),()=>{})).rejects.toThrow('offline');
  expect(pool.snapshot().busy).toBe(0);
});

it('persists model limits and rejects invalid writes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'wo-pool-'));
  vi.stubEnv('AGENT_RUNNER','mock');
  const boot=()=>buildApp({logPath:join(root,'events.jsonl'),logger:false});
  let host=await boot();
  try{
    const url='/api/agents/model-pool';
    const put=(total:number,perModel:number)=>host.app.inject({method:'PUT',url,payload:{total,perModel}});
    expect((await put(3,1)).statusCode).toBe(200);
    expect((await put(1,3)).statusCode).toBe(400);
    await host.app.close();
    host=await boot();
    expect((await host.app.inject('/api/agents/activity')).json().pool).toMatchObject({total:3,perModel:1});
  }finally{await host.app.close();vi.unstubAllEnvs();await rm(root,{force:true,recursive:true});}
},10000);

it('recomputes committed integer data and rejects missing, inherited or invalid paths',()=>{
  const raw=JSON.stringify({'a/b':{'~':[2,3]},total:6,bad:[2,'3'],'/total':5});
  const rule={path:'order.json',field:'/a~1b/~0',equals:6,check:'sum' as const};
  expect(compareExpectedJson(raw,rule)).toMatchObject({actual:5,status:'failed'});
  for(const field of ['/bad','/toString','/a~1b/~0/01','/a~2b'])expect(compareExpectedJson(raw,{...rule,field}).status).toBe('failed');
  expect(compareExpectedJson(raw,{path:'x',field:'/total',equals:5}).status).toBe('passed');
  expect(compareExpectedJson(raw,{...rule,field:'/total',check:'pointer'}).status).toBe('passed');
});
