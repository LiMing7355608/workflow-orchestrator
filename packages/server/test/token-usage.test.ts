import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentUsageReport, AgentUsageRow, OrchestratorEvent, RunFacts, TokenUsage } from '@orchestrator/core';
import { expect, it } from 'vitest';
import { AgentActivity } from '../src/agent-activity.js';
import { RunStore } from '../src/store.js';
import { CodeBuddyPublicStream } from '../src/runners/codebuddy.js';
import { OpenCodePublicStream } from '../src/runners/spawn-public.js';
import { HeadlessPublicStream } from '../src/runners/headless-public.js';
import { collectTokens, deriveTokenUsage, queryTokenUsage, httpTokens, openCodeTokens } from '../src/token-usage.js';
import { buildApp } from '../src/app.js';

const at = '2026-12-11T08:00:00.000Z';
const row: AgentUsageRow = {id:'attempt-1', agentId:'workbuddy',nodeId:'implement',title:'校验功能',status:'pending',startedAt:at};
const ev = (record: AgentUsageRow): OrchestratorEvent => ({type:'agent.usage',runId:'run-token-test',at,record});

it('does not count cache or reasoning twice across the explicitly distinct wire protocols', () => {
  expect(openCodeTokens({input:10, output:2, reasoning:1, cache:{read:4,write:0}})).toEqual(
    {input:14,output:3,cacheRead:4,cacheWrite:0,reasoning:1,total:17});
  expect(httpTokens({prompt_tokens:14,completion_tokens:3,total_tokens:17,prompt_tokens_details:{cached_tokens:4}},'openai'))
    .toEqual({input:14,output:3,total:17,cacheRead:4});
  expect(httpTokens({input_tokens:10,output_tokens:3,cache_read_input_tokens:4,cache_creation_input_tokens:2},'anthropic'))
    .toEqual({input:16,output:3,cacheRead:4,cacheWrite:2,total:19});
  expect(httpTokens({prompt_tokens:0,completion_tokens:0},'openai')).toEqual({input:0,output:0,total:0});
  expect(httpTokens({prompt_tokens:'99',completion_tokens:-1},'openai')).toEqual({});
  expect(collectTokens([{total:3,input:2}, {total:5}])).toEqual({total:8});
  expect(collectTokens([{total:3}, {}])).toEqual({});
});

it('uses IDs for duplicate OpenCode steps and replaces cumulative CodeBuddy terminal usage', () => {
  const received = new Map<string,TokenUsage>();
  const sink = (p: AgentUsageReport) => received.set(p.key,p.tokens);
  const open = new OpenCodePublicStream(() => {}, sink);
  for (const id of ['part_one','part_one','part_two']) {
    const wire = JSON.stringify({type:'step_finish',part:{id,reason:'stop',tokens:{input:6,output:1,total:7,reasoning:0,cache:{read:0,write:0}}}})+'\n';
    open.push(wire.slice(0,10)); open.push(wire.slice(10));
  }
  expect(collectTokens([...received.values()]).total).toBe(14);
  received.clear();
  const code = new CodeBuddyPublicStream(() => {}, 'CodeBuddy', sink);
  for (const total of [3,5,5]) code.push(JSON.stringify({type:'result',result:'ok',usage:{input_tokens:3,total_tokens:total,usd:500}})+'\n');
  expect(collectTokens([...received.values()])).toEqual({input:3,total:5});
});

it('keeps partial, retry, explicit zero and missing rows separate, including after reopening the journal', async () => {
  const folder = await mkdtemp(join(tmpdir(),'workflow-token-test-'));
  try {
    const file = join(folder,'events.jsonl');
    const run: RunFacts = {id:'run-token-test',title:'Token 测试',goal:'测试',summary:'',specVersion:'v1',stage:'execute',
      workspaceRoot:folder,createdAt:at,frozenAt:at,nodeOrder:['implement'],nodes:{implement:{id:'implement',title:'执行',description:'测试',
        type:'implement',agentId:'workbuddy',dependsOn:[],files:[],attempts:0,maxAttempts:3}}};
    const store = await RunStore.open(file);
    await store.emit({type:'run.created',runId:run.id,at,run});
    const activity = new AgentActivity(() => run, () => {}, undefined, {
      write: (_,record) => store.emit(ev(record)), attempt: () => trial,
    });
    let trial = 1;
    const runner = activity.observe({async run(request) {
      if (trial === 1) {
        const stream = new HeadlessPublicStream('gemini', () => {}, request.onUsage);
        const result = JSON.stringify({type:'result',status:'error',stats:
          {input_tokens:10,total_tokens:12,models:{'gemini-fixture':{total_tokens:12}}}})+'\n';
        stream.push(result + result);
      } else if (trial === 3) {
        request.onUsage?.({key:'final',source:'codebuddy',tokens:{total:0}});
      }
      return {ok:trial===3,cancelled:trial===1,exitCode:trial===3?0:1,output:''};
    }}, () => undefined, async () => undefined);
    const request: AgentRunRequest = {runId:run.id,nodeId:'implement',agentId:'workbuddy',bin:'fixture',argv:[],cwd:folder,timeoutMs:500,policy:'default'};
    for (;trial <= 3;trial++) await runner.run(request,()=>{});
    const reboot = await RunStore.open(file);
    const events = reboot.eventsForRun(run.id);
    const view = deriveTokenUsage(events);
    expect(view).toMatchObject({tracked:3,reported:2,totalsReported:2,total:12,rows:[
      {attempt:3,tokens:{total:0}},
      {attempt:2,status:'failed'},
      {attempt:1,status:'interrupted',source:'gemini',reportedModel:'gemini-fixture',tokens:{input:10,total:12}},
    ]});
    const duplicated = deriveTokenUsage([...events,...events]);
    expect(duplicated).toEqual(view);
    const app = await buildApp({logPath:file,logger:false,catalog:[],runner:{run:async()=>({ok:true,output:'',exitCode:0})}});
    try {
      expect((await app.app.inject('/api/agents/activity?runId='+run.id)).json().tokenUsage).toEqual(view);
      expect((await app.app.inject('/api/agents/activity')).json().tokenUsage).toBeUndefined();
    } finally { await app.app.close(); }
  } finally { await rm(folder,{recursive:true,force:true}); }
}, 20_000);

it('aggregates per-field usage over the full journal, not the display limit', () => {
  const events = Array.from({ length: 201 }, (_, i) => ev({
    ...row, id: String(i), status: 'completed', finishedAt: at,
    tokens: i === 0 ? { input: 50, total: 100, cacheRead: 4 } : { input: 1, cacheRead: 0 },
  }));
  // Settled updates replace the matching row rather than accumulating another copy.
  const view = deriveTokenUsage([...events, events[0]!]);
  expect(view.fields).toEqual({ input: { reported: 201, subtotal: 250 }, cacheRead: { reported: 201, subtotal: 4 } });
  expect(view.rows).toHaveLength(200);
  expect(view).toMatchObject({ total: 100, totalsReported: 1, tracked: 201 });
});

it('reads token payloads once per match even when the cursor has settled outside the filter', () => {
  let reads = 0;
  const events = Array.from({length:1000}, (_, i) => ev({...row, id:String(i),
    get tokens() { reads++; return {input:0, total:Number.MAX_SAFE_INTEGER}; }
  }));
  events.push(ev({...row,id:'4',status:'completed',finishedAt:at}));
  const result = queryTokenUsage(events,{status:'pending',after:'4',limit:2});
  expect(result?.rows.map(r => r.id)).toEqual(['3','2']);
  expect(result).toMatchObject({matched:999,start:996,end:997,next:'2',totalsReported:999,
    fields:{input:{reported:999,subtotal:0}}});
  expect(result?.total).toBeUndefined();
  expect(reads).toBe(999);
  expect(queryTokenUsage(events,{after:'missing',limit:1})).toBeNull();
});

it('does not count invalid-only token reports as coverage, but accepts explicit zero', () => {
  const events = [
    ev({...row,id:'a',tokens:{input:-1,total:1.2}}),
    ev({...row,id:'b',tokens:{total:Number.MAX_SAFE_INTEGER + 1}}),
    ev({...row,id:'c',tokens:{input:0,total:-1}}),
  ];
  const expected = { tracked:3, reported:1, totalsReported:0, fields:{input:{reported:1,subtotal:0}} };
  expect(deriveTokenUsage(events)).toMatchObject(expected);
  expect(queryTokenUsage(events,{limit:1})).toMatchObject(expected);
});

it('keeps admission order through late settlements without mutating prior snapshots', () => {
  const events = ['a','b','c'].map(id => ev({...row,id}));
  const first = deriveTokenUsage(events);
  events.push(ev({...row,id:'a',status:'completed',finishedAt:at,tokens:{total:12}}), ev({...row,id:'a'}), ev({...row,id:'d'}));
  expect(deriveTokenUsage(events)).toMatchObject({tracked:4,total:12,rows:[{id:'d'},{id:'c'},{id:'b'},{id:'a',status:'completed'}]});
  expect(queryTokenUsage(events,{after:'c',limit:2})?.rows.map(r=>r.id)).toEqual(['b','a']);
  expect(first.rows.map(r=>r.status)).toEqual(['pending','pending','pending']);
});

it('returns an empty range when all pending calls after the cursor settle between pages', () => {
  const events = ['a','b','c'].map(id => ev({...row,id}));
  const filter = {status:'pending' as const, limit:2};
  const first = queryTokenUsage(events,filter)!;
  expect(first).toMatchObject({start:1,end:2,matched:3,next:'b'});
  events.push(ev({...row,id:'a',status:'completed',finishedAt:at,tokens:{total:12}}));
  for (const history of [events, [...events]]) {
    const page = queryTokenUsage(history,{...filter,after:first.next})!;
    expect(page).toMatchObject({start:0,end:0,matched:2,rows:[],reported:0});
    expect(page.next).toBeUndefined();
    expect(queryTokenUsage(history,filter)?.rows.map(r=>r.id)).toEqual(['c','b']);
  }
});
