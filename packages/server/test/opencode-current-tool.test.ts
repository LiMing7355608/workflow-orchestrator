import { expect, it } from 'vitest';
import { OpenCodePublicStream } from '../src/runners/spawn-public.js';

it('preserves current OpenCode tool identity and timings without replaying progress or leaking tool inputs',()=>{
  const rows:{part:Record<string,unknown>;progress:boolean}[]=[];
  const stream=new OpenCodePublicStream((line,progress)=>rows.push({part:JSON.parse(line).part,progress}),undefined,true);
  function emit(part:Record<string,unknown>){
    stream.push(JSON.stringify({type:'tool_use',part:{type:'tool',name:'webfetch',id:'call_123',
      time:{ran:1000,completed:1250},state:{status:'error',error:'PRIVATE',input:{url:'PRIVATE'}},...part}})+'\n');
  }
  emit({});
  emit({});
  emit({id:'prt_123'});
  emit({callID:'bad id'});
  emit({tool:'shell',callId:'call_other'});
  expect(rows.map(r=>r.progress)).toEqual([true,false,false,false,true]);
  expect(rows[0]?.part).toMatchObject({tool:'webfetch',toolPhase:'tool_failed',toolCallId:'call_123',
    toolEvidence:{durationMs:250}});
  expect(rows[4]?.part).toMatchObject({toolCallId:'call_other',tool:'shell'});
  expect(JSON.stringify(rows)).not.toMatch(/PRIVATE|prt_123|bad id/);
});
