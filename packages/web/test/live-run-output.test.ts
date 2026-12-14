import { expect,it } from 'vitest';
import { discardPriorNodeOutput, mergeRunEvents, outputTimes, safeLiveEvent,visibleRunEvents } from '../src/lib/live-run-output';
import type {WorkflowEvent} from '../src/types/workflow';
const ev=(id:string,kind:WorkflowEvent['kind'],at:string,extra:Partial<WorkflowEvent>={}):WorkflowEvent=>({id,at:'2026-12-10T00:00:'+at+'Z',type:'agent',kind,message:id,...extra});
it('keeps snapshot history, appends only novel SSE chunks, preserves whitespace and ignores hidden reasoning',()=>{
  const a=ev('a','text','01',{message:'public '});const b=ev('b','summary','02',{message:'published summary'});
  const events=mergeRunEvents([a,ev('private','thinking','00')],[a,b,b]);
  expect(events.map(e=>e.id)).toEqual(['a','b']);expect(events[0]?.message).toBe('public ');
  expect(outputTimes(events)).toEqual({first:a.at,last:b.at});
  expect(safeLiveEvent(ev('tool','tool','03',{toolName:'read_file',message:'raw arguments'}))?.message).not.toContain('raw');
});
it('pairs observed tool boundaries only within same agent/node/call and omits ambiguous durations',()=>{
  const tool={toolName:'read_file',nodeId:'n',agent:'a',callId:'dispatch',toolCallId:'same'};
  const a=ev('start','tool','01',{...tool,toolPhase:'tool_started'});
  const b=ev('end','tool','03',{...tool,toolPhase:'tool_completed'});
  const c={...b,id:'other',nodeId:'another'};
  const result=mergeRunEvents([a,c],[b]);
  expect(result.find(e=>e.id==='end')?.toolElapsedMs).toBe(2000);expect(result.find(e=>e.id==='other')?.toolElapsedMs).toBeUndefined();
  expect(mergeRunEvents([a,{...a,id:'start2'}],[b]).at(-1)?.toolElapsedMs).toBeUndefined();
  expect(mergeRunEvents([a],[b,{...b,id:'end2'}]).every(row=>row.toolElapsedMs===undefined)).toBe(true);
  for (const missing of ['agent','callId','toolCallId']) {
    expect(mergeRunEvents([{...a,[missing]:undefined}],[{...b,[missing]:undefined}]).at(-1)?.toolElapsedMs).toBeUndefined();
  }
  for (const mismatch of ['agent','callId','toolCallId','toolName']) {
    expect(mergeRunEvents([a],[{...b,[mismatch]:'write_file'}]).at(-1)?.toolElapsedMs).toBeUndefined();
  }
});
it('epoch reset hides the stale snapshot until replaced; scoped reset retains newer and other-node events',()=>{
  const old=ev('old','text','01',{nodeId:'n'}),peer=ev('peer','text','01',{nodeId:'p'}),next=ev('new','text','03',{nodeId:'n'});
  expect(visibleRunEvents([old,peer],[next],true,new Map()).map(e=>e.id)).toEqual(['new']);
  const marker=ev('reset',undefined,'01',{nodeId:'n',lifecycle:'node.reset'});
  const sameTick=ev('same-tick','text','01',{nodeId:'n'});
  const borders=new Map([['n',marker.id]]);
  const observed=discardPriorNodeOutput([old,peer],'n');
  expect(visibleRunEvents([old,peer],[...observed,marker,sameTick,next],false,borders).map(e=>e.id))
    .toEqual(['peer','reset','same-tick','new']);
  expect(visibleRunEvents([peer,marker,sameTick],[marker,sameTick,next],false,borders).map(e=>e.id))
    .toEqual(['peer','reset','same-tick','new']);
});
