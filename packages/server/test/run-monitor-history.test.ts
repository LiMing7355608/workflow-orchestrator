import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentUsageRow, OrchestratorEvent, RunFacts } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { RunStore } from '../src/store.js';
import { queryTokenUsage } from '../src/token-usage.js';

const at='2026-12-12T11:00:00.000Z';
const emit = (runId:string,record:AgentUsageRow):OrchestratorEvent => ({type:'agent.usage', at, runId, record});
const entry=(id:string, agentId='recent', nodeId='task', status:AgentUsageRow['status']='completed'):AgentUsageRow=>({
  id, agentId, nodeId, startedAt:at, title:nodeId, status, ...(status==='pending'?{}:{finishedAt:at}),
});

it('uses a stable cursor as new calls arrive and as the anchor leaves the result filter',()=>{
  const events=[0,1,2,3].map(i=>emit('a',entry(String(i))));
  const p=queryTokenUsage(events,{limit:2,status:'completed'})!;
  expect(p.rows.map(r=>r.id)).toEqual(['3','2']);
  expect(p.next).toBe('2');
  events.push(emit('a',entry('4')));
  events.push(emit('a',entry('2','recent','task','failed')));
  const after=queryTokenUsage(events,{limit:2,status:'completed',after:p.next})!;
  expect(after.rows.map(r=>r.id)).toEqual(['1','0']);
  expect(after).toMatchObject({matched:4,start:3,end:4});
  expect(after.next).toBeUndefined();
  expect(queryTokenUsage(events,{limit:2,after:'missing'})).toBeNull();
});

it('keeps historical call outcomes and older filters independent of the global timeline cap after restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'workflow-history-'));
  const path=join(dir,'events.jsonl');
  vi.stubEnv('AGENT_RUNNER','real');
  let host:Awaited<ReturnType<typeof buildApp>>|undefined;
  try{
    const store=await RunStore.open(path);
    for(const id of ['run-a-short','run-b-long']){
      const run:RunFacts={id,title:id,goal:'local fixture',summary:'',specVersion:'v1',workspaceRoot:dir,stage:'execute',
        createdAt:at,nodeOrder:[],nodes:{}};
      await store.emit({type:'run.created',at,runId:id,run});
    }
    await store.emitAll([
      emit('run-a-short',entry('fail','historical-agent','early','failed')),
      emit('run-a-short',entry('ok')),
      emit('run-b-long',{...entry('slow'),finishedAt:'2026-12-12T12:00:00.000Z'}),
      emit('run-b-long',{...entry('old','older-only','old-task','failed'),tokens:{input:3,total:7}}),
      ...Array.from({length:400},(_,i)=>emit('run-b-long',{...entry('recent-'+i),startedAt:new Date(Date.parse(at)+1+i*1000).toISOString()})),
    ]);
    host=await buildApp({logPath:path,logger:false,catalog:[],runner:{run:async()=>({ok:true,exitCode:0,output:''})}});
    const get=(url:string)=>host!.app.inject(url);
    const a=(await get('/api/agents/activity?runId=run-a-short')).json();
    expect(a.intervals).toMatchObject([{id:'fail',status:'failed'},{id:'ok',status:'completed'}]);
    expect((await get('/api/agents/activity?runId=run-a-short&active=true')).json().intervals).toEqual([]);
    expect((await get('/api/agents/activity?runId=run-a-short&summary=true')).json().intervals).toEqual([]);
    expect((await get('/api/agents/activity?runId=run-a-short&usageRows=none')).json().intervals).toEqual(a.intervals);
    const b=(await get('/api/agents/activity?runId=run-b-long')).json();
    expect(b.intervals).toHaveLength(300);
    expect(b.intervals.at(-1).id).toBe('slow');
    expect((await get('/api/agents/activity')).json().intervals).toHaveLength(300);
    expect(a.tokenUsage).toMatchObject({tracked:2,calls:{completed:1,failed:1,pending:0}});
    const p=(await get('/api/runs/run-b-long/token-usage?limit=50')).json();
    expect(p).toMatchObject({tracked:402,matched:402,start:1,end:50,agents:expect.arrayContaining([{id:'older-only',label:'older-only'}])});
    expect(p.rows).toHaveLength(50);
    const p2=(await get('/api/runs/run-b-long/token-usage?limit=50&after='+p.next)).json();
    expect(p2).toMatchObject({start:51,end:100});
    expect(p2.rows[0].id).not.toBe(p.rows.at(-1).id);
    const old=(await get('/api/runs/run-b-long/token-usage?agentId=older-only&nodeId=old-task&status=failed')).json();
    expect(old).toMatchObject({tracked:1,matched:1,reported:1,total:7,calls:{completed:0,failed:1}, rows:[{id:'old'}]});
    expect((await get('/api/runs/run-b-long/token-usage?limit=101')).statusCode).toBe(400);
    expect((await get('/api/runs/run-b-long/token-usage?after=unknown')).statusCode).toBe(409);
    expect((await get('/api/runs/unknown/token-usage')).statusCode).toBe(404);
  }finally{
    await host?.app.close();
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
},20_000);
