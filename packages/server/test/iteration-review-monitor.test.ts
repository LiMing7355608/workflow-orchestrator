import {afterEach,describe,expect,it,vi} from 'vitest';
import {openReviewMonitor,publicReviewNote,reviewMonitorSchema,withReviewMonitor} from '../src/iteration-review-monitor.js';
const id='524bd153-d810-430e-a0a6-4319c155504a';
afterEach(()=>vi.useRealTimers());
describe('private-safe review monitor',()=>{
 it('coalesces actual data with no synthetic progress or clock heartbeat',()=>{
   vi.useFakeTimers();const changed=vi.fn(),now=()=>new Date().toISOString(),s=openReviewMonitor(id,now,changed,500);
   vi.advanceTimersByTime(5000);expect(changed).not.toHaveBeenCalled();
   for(let n=0;n<2000;n++)s.observe({kind:'public_output',chars:n+1});
   for(let n=0;n<20;n++)s.observe({kind:'search'});
   vi.advanceTimersByTime(1000);expect(changed).toHaveBeenCalledTimes(1);
   vi.advanceTimersByTime(9000);expect(changed).toHaveBeenCalledTimes(1);
   s.finish('failed');s.observe({kind:'read'});
   expect(reviewMonitorSchema.parse(s.snapshot()).events.map(e=>[e.kind,e.count??e.chars??0])).toEqual([['accepted',0],['public_output',2000],['search',20],['failed',0]]);
   expect(withReviewMonitor([s.snapshot()],s.snapshot())).toHaveLength(1);
 });
 it('shows excerpts only from a complete top-level first public field; does not leak tools or credentials',()=>{
   const answer='核对界面留白，随后检查离线导出。';
   expect(publicReviewNote(JSON.stringify({assistantMessage:answer,plan:{}}))).toBe(answer);
   expect(publicReviewNote('{"assistantMessage":"尚未返回完')).toBeUndefined();
   expect(publicReviewNote(JSON.stringify({suggestions:[{rationale:'nested quote, { "assistantMessage": "not this" }'}],assistantMessage:answer,plan:{}}))).toBe(answer);
   expect(publicReviewNote(JSON.stringify({source:{},assistantMessage:answer}))).toBeUndefined();
   expect(publicReviewNote(JSON.stringify({assistantMessage:'<b>untrusted markup</b>'}))).toBeUndefined();
   expect(publicReviewNote('raw process data: '+JSON.stringify({assistantMessage:answer}))).toBeUndefined();
   expect(publicReviewNote(JSON.stringify({source:{assistantMessage:'a nested quote'}}))).toBeUndefined();
   expect(publicReviewNote(JSON.stringify({assistantMessage:'password=abc123'}))).toBeUndefined();
   expect(publicReviewNote(JSON.stringify({assistantMessage:'<think>not public</think>'}))).toBeUndefined();
 });
});