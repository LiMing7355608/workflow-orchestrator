import { tmpdir } from 'node:os';
import { DEFAULT_AGENT_PROFILES, type AgentRunRequest } from '@orchestrator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { OpenCodePublicStream } from '../src/runners/spawn-public.js';
import { SpawnAgentRunner } from '../src/runners.js';
import { planReviewHardLimitMs, startStructuredProgressDeadline, structuredProgressPolicy } from '../src/review-progress-deadline.js';

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));

afterEach(() => vi.useRealTimers());

const profile = DEFAULT_AGENT_PROFILES.find(agent => agent.id === 'opencode')!;
const policy = { hardLimitMs: 900_000, firstResponseMs: 480_000, inactivityMs: 180_000 };
const step = { type: 'step_start', sessionID:'fixture-session' };
const publicText = (text: string, id='fixture-part') => ({ type:'text',part:{type:'text',id,text} });
const tool = (status:string) => ({ type:'tool_use',part:{tool:'read',callID:'fixture-tool',state:{status}} });
const privateFrames = [step, {type:'reasoning',part:{text:'PRIVATE_THOUGHT'}},
  {type:'text',subtype:'reasoning',part:{type:'text',text:'PRIVATE_THOUGHT'}},
  {type:'text',part:{type:'reasoning',text:'PRIVATE_THOUGHT'}}, publicText('  '),
  {type:'tool_use',part:{tool:'read',callID:'fixture-tool',state:{status:'pending'}}},
  {type:'tool_use',part:{tool:'read',state:{status:'running'}}},
  {type:'step_finish',part:{id:'fixture-step',reason:'tool-calls',tokens:{input:1}}}];

function fakeTime() {
  vi.useFakeTimers();
  const expired=vi.fn();
  const deadline=startStructuredProgressDeadline(policy,expired);
  const frames:string[]=[];
  const stream=new OpenCodePublicStream((line,progress)=>{frames.push(line);if(progress)deadline.observe();},undefined,true);
  const offer=(...rows:object[])=>rows.forEach(row=>stream.push(JSON.stringify(row)+'\n'));
  return {expired,deadline,frames,offer};
}

it('uses a review-only default 15-minute existing long-turn budget with an explicit 20-minute ceiling and shortened client configurations',()=>{
  expect(profile.timeoutMs).toBe(300_000); // Other calls retain the original five-minute profile.
  expect(planReviewHardLimitMs(profile)).toBe(900_000);
  expect(planReviewHardLimitMs({...profile,timeoutMs:120_000})).toBe(120_000);
  expect(planReviewHardLimitMs({...profile,timeoutMs:1_200_000})).toBe(1_200_000);
  expect(planReviewHardLimitMs({...profile,timeoutMs:1_800_000})).toBe(1_200_000);
  expect(planReviewHardLimitMs({...profile,longTurnTimeoutMs:1_200_000})).toBe(1_200_000);
  expect(structuredProgressPolicy({timeoutMs:90_000,progressDeadline:{firstResponseMs:480_000,inactivityMs:180_000}}))
    .toEqual({hardLimitMs:90_000,firstResponseMs:90_000,inactivityMs:90_000});
  expect(structuredProgressPolicy({timeoutMs:90_000,progressDeadline:{firstResponseMs:NaN,inactivityMs:180_000}})).toBeUndefined();
});

it('reproduces a slow first result (> previous 180s) without timing out and accepts only genuine subsequent steps',()=>{
  const {expired,deadline,offer}=fakeTime();
  vi.advanceTimersByTime(180_000);
  expect(expired).not.toHaveBeenCalled(); // Old cross-check would already have been killed.
  vi.advanceTimersByTime(12_000);
  offer(publicText('第一段核对'),tool('running'));
  vi.advanceTimersByTime(170_000);
  expect(expired).not.toHaveBeenCalled();
  offer(tool('completed'),publicText('第二段核对'));
  vi.advanceTimersByTime(179_999);
  expect(expired).not.toHaveBeenCalled();
  deadline.close();
  vi.advanceTimersByTime(1_000_000);
  expect(expired).not.toHaveBeenCalled();
});

it('expires missing first public reply at 480 s despite private thought, tool pending, unknown activity, sessions and token frames',()=>{
  const {expired,frames,offer}=fakeTime();
  for(let i=0;i<7;i++){vi.advanceTimersByTime(60_000);offer(...privateFrames);}
  vi.advanceTimersByTime(59_999);expect(expired).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(expired).toHaveBeenCalledExactlyOnceWith('first-response',480_000);
  expect(frames.join('')).not.toContain('PRIVATE_THOUGHT');
  offer(publicText('late'));
  vi.advanceTimersByTime(1_000_000);
  expect(expired).toHaveBeenCalledTimes(1);
});

it('only new, identified tool states and changed public text may refresh the strict inactivity timer',()=>{
  const {expired,offer}=fakeTime();
  vi.advanceTimersByTime(192_000);
  offer(publicText('实际回复'),tool('running'));
  for(let i=0;i<2;i++){
    vi.advanceTimersByTime(60_000);
    offer(...privateFrames,publicText('实际回复'),tool('running'));
  }
  vi.advanceTimersByTime(59_999);
  expect(expired).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(expired).toHaveBeenCalledExactlyOnceWith('inactivity',180_000);
});

it('never extends the absolute 900 s hard deadline, even with fresh public progress',()=>{
  const {expired,offer}=fakeTime();
  for(let i=0;i<8;i++){vi.advanceTimersByTime(100_000);offer(publicText('新段-'+i));}
  vi.advanceTimersByTime(99_999);expect(expired).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);expect(expired).toHaveBeenCalledExactlyOnceWith('overall',900_000);
});

const successful = {type:'step_finish',part:{id:'end',reason:'stop'}};
/** Real local node subprocess; mocked executable resolution means no CLI/provider is contacted.
 * Scaled milliseconds complement the exact virtual-clock boundary tests above. */
it.each(['late-first','silent','replayed','hard','explicit-error','missing-terminal','cancel'] as const)(
  'uses the real SpawnAgentRunner lifecycle in a bounded review (%s)', async mode=>{
    const controller=new AbortController();
    const runner=new SpawnAgentRunner();
    const emit = 'const emit=x=>console.log(JSON.stringify(x));';
    const serialized = (x:object)=>JSON.stringify(x);
    const scenarios:Record<typeof mode,string> = {
      'late-first': 'setTimeout(()=>{emit('+serialized(publicText('{"summary":"通过","findings":[]}'))+');emit('+serialized(successful)+');},800);',
      silent: 'setInterval(()=>'+JSON.stringify(privateFrames)+'.forEach(emit),60);',
      replayed: 'setInterval(()=>{emit('+serialized(publicText('旧回复'))+');emit('+serialized(tool('running'))+');},60);',
      hard: 'let n=0;setInterval(()=>emit({type:"text",part:{type:"text",id:"part",text:"新段"+(n++)}}),60);',
      'explicit-error': 'setTimeout(()=>emit({type:"error",error:{message:"authentication required"}}),100);setInterval(()=>{},60);',
      'missing-terminal': 'emit('+serialized(publicText('已回复但未结算'))+');',
      cancel: 'setInterval(()=>{},60);',
    };
    const request:AgentRunRequest={runId:'review-timeout-test',nodeId:mode,agentId:'opencode',cwd:tmpdir(),bin:'opencode',
      policy:'default',argv:['opencode','-e',emit+scenarios[mode],'--','--format','json'],timeoutMs:1800,
      progressDeadline:{firstResponseMs:1200,inactivityMs:500},signal:controller.signal};
    const start=Date.now();
    const response=runner.run(request,()=>{});
    const cancelTimer=mode==='cancel'?setTimeout(()=>controller.abort(),250):undefined;
    const result=await response;
    clearTimeout(cancelTimer);
    if(mode==='late-first'){expect(result).toMatchObject({ok:true,timedOut:false});expect(Date.now()-start).toBeGreaterThan(650);}
    if(mode==='silent')expect(result).toMatchObject({ok:false,timedOut:true,diagnostic:{timeoutSource:'first-response',limitMs:1200}});
    if(mode==='replayed')expect(result).toMatchObject({ok:false,timedOut:true,diagnostic:{timeoutSource:'inactivity',limitMs:500}});
    if(mode==='hard')expect(result).toMatchObject({ok:false,timedOut:true,diagnostic:{timeoutSource:'overall',limitMs:1800}});
    if(mode==='explicit-error'){
      expect(result).toMatchObject({ok:false,timedOut:false,diagnostic:{kind:'response'}});
      expect(Date.now()-start).toBeLessThan(1200);
    }
    if(mode==='missing-terminal')expect(result).toMatchObject({ok:false,timedOut:false,diagnostic:{kind:'response'}});
    if(mode==='cancel')expect(result).toMatchObject({ok:false,timedOut:false,cancelled:true});
    expect(result.output).not.toContain('PRIVATE_THOUGHT');
    expect(await runner.cancel({runId:request.runId})).toBe(0);
  },10_000);

it('keeps the real 949-second review within budget; no heartbeat can extend the 20-minute absolute cap',()=>{
 vi.useFakeTimers();const expire=vi.fn();
 const guard=startStructuredProgressDeadline({hardLimitMs:1_200_000,firstResponseMs:480_000,inactivityMs:300_000},expire);
 const stream=new OpenCodePublicStream((_line,progress)=>{if(progress)guard.observe()},undefined,true);
 let at=0;
 // Public tool completions from the reported workload, followed by an on-time original terminal reply.
 for(const next of [12,28,53,125,196,338,505,650,850,949]){
   vi.advanceTimersByTime((next-at)*1000);at=next;
   stream.push(JSON.stringify(publicText('新进度'+next))+'\n');
 }
 expect(expire).not.toHaveBeenCalled();
 vi.advanceTimersByTime(251_000);
 expect(expire).toHaveBeenCalledExactlyOnceWith('overall',1_200_000);guard.close();
});
