import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it,expect,vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES,type AgentRunRequest,type RunFacts } from '@orchestrator/core';
import { AgentActivity } from '../src/agent-activity.js';
import { scopedOpenCodeModels } from '../src/cli-models.js';

const workspace=join(tmpdir(),'project dir','worktree B');
const selected='opencode-go/deepseek-v4.1-flash';
const target={id:'deepseek-v4.1-flash',providerID:'opencode-go',enabled:true,variants:[]};
const fallback={...target,providerID:'opencode'};
const near={...target,id:'deepseek-v4.1-flash-fast'};
const args=['api','model.list','--header','x-opencode-directory:'+encodeURIComponent(workspace)];
function fixture(get:(call:number,warm:boolean)=>unknown[],directory=workspace,lines=selected){
  let elapsed=0,apiCalls=0,warms=0;
  const execute=vi.fn(async(flags:string[],timeout:number)=>{
    expect(timeout).toBeGreaterThan(0);expect(timeout).toBeLessThanOrEqual(45000-elapsed);
    if(flags.join(' ')==='models'){warms++;elapsed+=Math.min(2000,timeout);return {stdout:lines};}
    expect(flags).toEqual(args);elapsed+=Math.min(1000,timeout);
    return {stdout:JSON.stringify({location:{directory},data:get(++apiCalls,warms>0)})};
  });
  return {execute,clocks:{now:()=>elapsed,sleep:async(ms:number)=>{elapsed+=ms;}},summary:()=>({elapsed,apiCalls,warms})};
}
it('waits through incomplete catalogs past three probes, warms only the same cwd, and returns only location-attested exact model',async()=>{
  const f=fixture((n,warm)=>n===1?[]:n<5||!warm?[fallback,near]:[target]);
  const rows=await scopedOpenCodeModels(workspace,selected,f.execute,f.clocks);
  expect(rows.map(m=>m.id)).toEqual([selected]);expect(f.summary()).toMatchObject({warms:1,apiCalls:5});
});
it('rejects an absent or disabled grant even when native models prints its ID; never borrows another provider, variant or location',async()=>{
  const f=fixture(()=>[fallback,near,{...target,enabled:false},{...target,enabled:undefined}]);
  await expect(scopedOpenCodeModels(workspace,selected,f.execute,f.clocks)).rejects.toThrow(/精确模型/);
  expect(f.summary().elapsed).toBeLessThanOrEqual(45000);expect(f.summary().warms).toBe(1);
  const other=fixture(()=>[target],join(workspace,'different'));
  await expect(scopedOpenCodeModels(workspace,selected,other.execute,other.clocks)).rejects.toThrow(/当前工作区/);
  expect(other.summary()).toMatchObject({warms:0,apiCalls:1});
});
it('does not prewarm or use cached negatives when fresh scoped data is immediately ready; missing can become available on a later call',async()=>{
  const f=fixture(()=>[target]);await scopedOpenCodeModels(workspace,selected,f.execute,f.clocks);
  expect(f.summary()).toMatchObject({warms:0,apiCalls:1});
});
it('does not populate picker with unconfirmed native IDs from a different provider',async()=>{
  const f=fixture(()=>[fallback]);
  const rows=await scopedOpenCodeModels(workspace,undefined,f.execute,f.clocks);
  expect(rows.map(m=>m.id)).toEqual(['opencode/'+target.id]);expect(f.summary().warms).toBe(1);
});
it('reauthenticates new pinned workers in their actual worktree; revoked model cannot reach the transport',async()=>{
  const p={...DEFAULT_AGENT_PROFILES.find(p=>p.id==='opencode')!,enabled:true,availability:'ready' as const};
  const grant={agentId:p.id,model:selected};
  const run={id:'fixture',workspaceRoot:join(workspace,'..'),modelGrants:{implement:[grant],review:[grant]},
    nodes:{task:{id:'task',type:'implement',agentId:p.id,modelSlot:'I1',dependsOn:[]}},nodeOrder:['task']} as unknown as RunFacts;
  const transport={run:vi.fn()};const resolve=vi.fn(async()=>undefined);
  const runner=new AgentActivity(()=>run,()=>{}).observe(transport,()=>p,resolve,true);
  const request={runId:'fixture',nodeId:'task',agentId:p.id,model:selected,cwd:workspace,bin:'opencode',argv:[],timeoutMs:2000,policy:'default'} as AgentRunRequest;
  const result=await runner.run(request,()=>{});
  expect(resolve).toHaveBeenCalledWith(p,selected,workspace,true);
  expect(result.ok).toBe(false);expect(transport.run).not.toHaveBeenCalled();
});
