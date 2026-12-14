import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentUsageRow, OrchestratorEvent, RunFacts } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { AgentActivity } from '../src/agent-activity.js';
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

it.each([0,305])('Lop keeps only current call failures after %i unrelated successes',async(busyCount)=>{
  const dir=await mkdtemp(join(tmpdir(),'workflow-reminder-'));
  const path=join(dir,'events.jsonl');
  vi.stubEnv('AGENT_RUNNER','real');
  let host:Awaited<ReturnType<typeof buildApp>>|undefined;
  const runner={run:vi.fn(async()=>({ok:true,exitCode:0,output:''}))};
  const boot=()=>buildApp({logPath:path,logger:false,catalog:[],runner});
  const url='/api/agents/recent-failures';
  const read=async()=>{
    const response=await host!.app.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    return response.json();
  };
  try{
    const store=await RunStore.open(path);
    const base=Date.now()-10_000;
    const ids=['one','two','three','four','five','six','expired','delivery','cancel','reset','old','missing','later'];
    const runId='run-preview';
    const run:RunFacts={id:runId,title:'private title',goal:'private goal',summary:'',specVersion:'v1',workspaceRoot:dir,
      stage:'execute',createdAt:new Date(base-90_000_000).toISOString(),nodeOrder:ids,nodes:{}};
    for(const id of ids)run.nodes[id]={id,type:'implement',title:'secret',description:'private',dependsOn:[],files:[],
      attempts:0,maxAttempts:3,agentId:'local'};
    await store.emit({type:'run.created',at:run.createdAt,runId,run});
    for(const [i,nodeId] of ids.entries()){
      const at=new Date(nodeId==='expired'?base-90_000_000:base+i).toISOString();
      const start=():OrchestratorEvent=>({type:'node.started',at,runId,nodeId,dispatch:{at,trigger:'automatic',
        agentId:'local',agentLabel:'private label',modelSource:'profile',policy:'default',resumed:false}});
      const usage=(id:string,status:AgentUsageRow['status']):OrchestratorEvent=>({type:'agent.usage',at,runId,
        record:{id,nodeId,agentId:'local',title:'private payload',reportedModel:'redacted',startedAt:at,finishedAt:at,status}});
      const fail:OrchestratorEvent={type:'node.failed',runId,nodeId,at,reason:'private provider error'};
      await store.emit(start());
      if(nodeId!=='missing')await store.emit(usage('call-'+nodeId,nodeId==='delivery'?'completed':nodeId==='cancel'?'interrupted':'failed'));
      if(nodeId==='later')await store.emit(usage('replacement','completed'));
      if(nodeId==='six'){
        await store.emit(usage('call-six','pending'));
        await store.emit(usage('other-pending','pending'));
        const auxiliary={...entry('auxiliary','local',nodeId),activityRole:'dialogue',startedAt:at,finishedAt:at};
        await store.emit({type:'agent.usage',at,runId,record:auxiliary});
        const planning={...auxiliary,id:'unrelated-planning',activityRole:'plan',status:'failed'} as const;
        await store.emit({type:'agent.usage',at,runId,record:planning});
        await store.emit({type:'agent.usage',at,runId,record:{...auxiliary,id:'different-agent',agentId:'unrelated'}});
      }
      await store.emit(fail);
      if(nodeId==='reset'||nodeId==='old'){
        await store.emit({type:'node.reset',runId,nodeId,at,reason:'retry'});
        if(nodeId==='old')await store.emitAll([start(),fail]); // same-ms fresh failure without a call receipt
      }
    }
    // A busy, unrelated workflow can fill the entire activity chart with successful
    // calls. This must not resolve an outstanding failure or require a journal scan.
    const busy='run-busy';
    await store.emit({type:'run.created',at:run.createdAt,runId:busy,run:{...run,id:busy,nodeOrder:[],nodes:{}}});
    await store.emitAll(Array.from({length:busyCount},(_,i)=>{
      const time=new Date(base+100+i).toISOString();
      return {type:'agent.usage' as const,runId:busy,at:time,
        record:{...entry('busy-'+i),startedAt:time,finishedAt:time}};
    }));
    host=await boot();
    const activity=(await host.app.inject('/api/agents/activity')).json().intervals;
    if(busyCount){
      expect(activity).toHaveLength(300);
      expect(activity.every((row:{runId:string})=>row.runId===busy)).toBe(true);
    }
    const expected=ids.slice(0,6).map((nodeId,i)=>({nodeId,runId,id:'call-'+nodeId,agentId:'local',finishedAt:new Date(base+i).toISOString()})).reverse();
    const before=host.store.history.length;
    expect(await read()).toEqual({failures:expected.slice(0,5)});
    expect(await read()).toEqual({failures:expected.slice(0,5)});
    expect(host.store.history).toHaveLength(before);
    const late={...entry('late','local','six','pending'),startedAt:new Date(base+5).toISOString()};
    await host.store.emit({type:'agent.usage',runId,at:new Date().toISOString(),record:late});
    await host.store.emit({type:'agent.usage',runId,at:new Date().toISOString(),
      record:{...late,status:'completed',finishedAt:new Date().toISOString()}});
    expect(await read()).toEqual({failures:expected.slice(0,5)});
    await host.store.emit({type:'node.reset',runId,nodeId:'six',at:new Date().toISOString(),reason:'user'});
    expect(await read()).toEqual({failures:expected.slice(1)});
    await host.app.close();
    vi.stubEnv('AGENT_RUNNER','mock');
    host=await boot();
    expect(await read()).toEqual({failures:[]});
    expect(runner.run).not.toHaveBeenCalled();
  }finally{
    await host?.app.close();
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
},20_000);

it('bounds live failure candidates by receipt time and retires forgotten runs', () => {
  const now = Date.parse(at);
  const runs = new Map<string, RunFacts>();
  const activity = new AgentActivity(id => runs.get(id), () => {});
  // Restore order need not match arrival time. The oldest call arrives last.
  for (let i = 0; i <= 300; i++) {
    const time = new Date(now - i).toISOString();
    const run: RunFacts = {
      id: 'r' + i, title: '', goal: '', summary: '', specVersion: 'v1', stage: 'execute', workspaceRoot: '',
      createdAt: time, nodeOrder: ['task'], nodes: {
        task: { id: 'task', type: 'implement', title: '', description: '', dependsOn: [], files: [],
          attempts: 1, maxAttempts: 3, agentId: 'local', startedAt: time, finishedAt: time, failureReason: 'error',
          dispatch: { at: time, trigger: 'automatic', agentId: 'local', agentLabel: 'local',
            modelSource: 'profile', policy: 'default', resumed: false } },
      },
    };
    runs.set(run.id, run);
    activity.recordOutcome(run, { ...entry('c' + i, 'local', 'task', 'failed'), startedAt: time, finishedAt: time });
  }
  const read = (skip: (id: string) => boolean) => activity.recentFailures(skip, now).map(row => row.id);
  expect(read(() => false)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  expect(read(id => id !== 'r299' && id !== 'r300')).toEqual(['c299']);
  activity.forget('r299');
  expect(read(id => id !== 'r299' && id !== 'r300')).toEqual([]);
  expect(activity.recentFailures(() => false, now + 86_400_001)).toEqual([]);
});

it('replays metadata by admission, not by whichever check or retry was open when output arrived', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-admission-history-'));
  const path = join(dir, 'events.jsonl');
  vi.stubEnv('AGENT_RUNNER', 'real');
  let host: Awaited<ReturnType<typeof buildApp>> | undefined;
  const runner = { run: vi.fn(async () => ({ ok: true, exitCode: 0, output: '' })) };
  try {
    const store = await RunStore.open(path);
    const runId = 'run-replay';
    const agentId = 'local';
    const nodeId = 'task';
    const run: RunFacts = { id: runId, title: '', goal: '', summary: '', specVersion: 'v1', workspaceRoot: dir,
      stage: 'execute', createdAt: at, nodeOrder: [nodeId], nodes: {
        task: { id: nodeId, type: 'implement', title: '实现', description: '', dependsOn: [], files: [],
          attempts: 0, maxAttempts: 3, agentId },
      } };
    const receipt = (id: string, requestedModel?: string) => emit(runId, {
      ...entry(id, agentId, nodeId), outputBinding: 'admission-v1', requestedModel,
    });
    const output = (callId: string, label: string): Extract<OrchestratorEvent, { type: 'agent.output' }> => ({
      type: 'agent.output', at, runId, nodeId, agentId, callId, kind: 'usage', chunk: label,
      reasoning: { label, mode: 'fixed' }, model: label,
    });
    await store.emit({ type: 'run.created', runId, at, run });
    await store.emitAll([
      { type: 'node.started', at, runId, nodeId },
      receipt('first'),
      { type: 'node.failed', at, runId, nodeId, reason: 'retry' },
      { type: 'node.reset', at, runId, nodeId, reason: 'retry' },
      { type: 'node.started', at, runId, nodeId },
      output('first', 'old'),
      output('unknown', 'orphan'),
      { ...output('second', 'wrong-agent'), agentId: 'other' },
      { ...output('second', 'wrong-node'), nodeId: 'other' },
      receipt('second'),
      output('third', 'new'),
      receipt('third', 'explicit'),
      { type: 'node.failed', at, runId, nodeId, reason: 'stop' },
      { type: 'plan.checking', at, runId, agentId },
      emit(runId, { id: 'check', agentId, title: '任务草案交叉核对', startedAt: at, finishedAt: at, status: 'failed' }),
      { type: 'agent.output', at, runId, agentId, kind: 'error', chunk: '真实校对诊断' },
      { ...output('first', 'old'), kind: 'error', chunk: '旧节点诊断' },
      { type: 'agent.output', at, runId, agentId, nodeId, kind: 'error', chunk: '无编号节点诊断' },
      { type: 'plan.failed', at, runId, message: 'stop' },
    ]);
    host = await buildApp({ logPath: path, logger: false, catalog: [], runner });
    const response = await host.app.inject('/api/agents/activity?runId=' + runId);
    expect(response.statusCode).toBe(200);
    const rows = response.json().intervals as { id: string; model?: string; reasoning?: unknown }[];
    expect(rows).toHaveLength(4);
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    expect(byId.second?.reasoning).toBeUndefined();
    expect(byId.second?.model).toBeUndefined();
    expect(byId.first).toMatchObject({ model: 'old', reasoning: { label: 'old' } });
    expect(byId.third).toMatchObject({ model: 'explicit', reasoning: { label: 'new' } });
    expect(byId.check).toMatchObject({ status: 'failed', progress: '真实校对诊断' });
    expect(runner.run).not.toHaveBeenCalled();
  } finally {
    await host?.app.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
