import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentProfile, AgentRunRequest } from '@orchestrator/core';
import * as probe from '../src/probe.js';
import { listPiModels } from '../src/runners/pi.js';
import { RoutingAgentRunner } from '../src/runners/routing.js';

const script = fileURLToPath(new URL('./pi-rpc-fixture.cjs',import.meta.url));
const model='first/family/model';
let cwd:string;
const req=(changes:Partial<AgentRunRequest>={}):AgentRunRequest=>({
  runId:'run-1',nodeId:'n1',agentId:'pi',bin:'pi',argv:['pi','--extension','DO_NOT_RUN'],
  policy:'default',cwd,timeoutMs:8_000, model,reasoningEffort:'high',stdin:'fixture request',...changes,
});
const route=()=>new RoutingAgentRunner(()=>'pi-rpc');
const trace=async()=> (await readFile(join(cwd,'trace.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line) as
  {type?:string;provider?:string;modelId?:string;argv?:string[]});
const scenario=(s:string)=>writeFile(join(cwd,'scenario'),s);
beforeEach(async()=>{
  cwd=await mkdtemp(join(tmpdir(),'orch-pi-rpc-'));
  vi.spyOn(probe,'resolveExecutable').mockImplementation(async bin => bin==='pi'?{
    path:process.execPath,command:process.execPath,prefixArgs:[script],
  }:undefined);
  await scenario('ok');
});
afterEach(async()=>{vi.restoreAllMocks();await rm(cwd,{recursive:true,force:true});});

it('discovers exact providers, deduplicates IDs and negotiates levels only for the selected model without starting a prompt',async()=>{
  const result=await listPiModels({launch:{bin:'pi'}} as AgentProfile,cwd,model);
  expect(result.defaultModel).toBe('second/family/model'); expect(result.selectedModel).toBe(model);
  expect(result.models.map(m=>m.id)).toEqual(['second/family/model',model]);
  expect(result.models[1]?.reasoning?.levels.map(l=>l.id)).toEqual(['off','low','high']);
  const lines=await trace(); expect(lines.find(l=>l.type==='set_model')).toMatchObject({provider:'first',modelId:'family/model'});
  expect(lines.some(l=>l.type==='prompt')).toBe(false);expect(lines[0]?.argv).toContain('--no-tools');
});

it('routes Pi over RPC, applies the exact provider/model/effort before prompt, waits through a retry and exposes only public facts',async()=>{
  const wire:string[]=[];
  const result=await route().run(req(),line=>wire.push(line));
  expect(result).toMatchObject({ok:true,output:'最终结果'});
  expect(wire.join('')).not.toMatch(/SECRET_|not final/);
  expect(wire.map(line=>JSON.parse(line))).toMatchObject([
    {type:'tool_call',name:'read',toolPhase:'tool_started',toolCallId:'call-1'},
    {type:'tool_call',name:'read',toolPhase:'tool_completed',toolCallId:'call-1'},
    {type:'final',text:'最终结果'},
  ]);
  const lines=await trace();expect(lines.slice(1).map(l=>l.type)).toEqual([
    'get_available_models','set_model','get_state','get_available_thinking_levels','set_thinking_level','get_state','prompt',
  ]);
  expect(lines[0]?.argv).toEqual(expect.arrayContaining(['--no-extensions','--no-mcp','--no-approve','--no-session','read,grep,find,ls']));
  expect(lines[0]?.argv).not.toContain('--extension');
});
it.each([
  ['wrong-model',{},'模型 ID'],['wrong-level',{},'档位'],['ok',{model:'family/model'},'模型 ID'],
  ['ok',{reasoningEffort:'xhigh'},'档位'],
] as const)('rejects unsupported/ambiguous or unconfirmed grants before prompt (%s %j)',async(mode,changes,text)=>{
  await scenario(mode);const result=await route().run(req(changes),()=>{});
  expect(result.ok).toBe(false);expect(result.error).toContain(text);expect((await trace()).some(l=>l.type==='prompt')).toBe(false);
});
it('does not mistake a handled prompt or a failed assistant turn for a completed task',async()=>{
  for(const mode of ['handled','failed']){
    await scenario(mode);const r=await route().run(req(),()=>{});
    expect(r).toMatchObject({ok:false,output:''});expect(r.timedOut).not.toBe(true);
  }
});
it('streams only public text deltas, private activity cannot mask idle and the final answer does not duplicate deltas',async()=>{
  await scenario('private-only'); const wire:string[]=[], phases:string[]=[];
  const result=await route().run(req({timeoutMode:'idle',timeoutMs:1500,onProcessStatus:phase=>phases.push(phase)}),s=>wire.push(s));
  expect(result).toMatchObject({ok:true,output:'公开答复'}); expect(phases).toContain('cli_quiet'); expect(phases).toContain('cli_active');
  expect(wire.map(s=>JSON.parse(s))).toEqual([{type:'text',text:'公开答复'}]);
}, 10_000);
it('confirmed scoped process-tree cancellation, without pursuing unrelated nodes',async()=>{
  await scenario('hang');const router=route();const work=router.run(req(),()=>{});
  for(let i=0;i<150;i++){
    if(await trace().then(a=>a.some(l=>l.type==='prompt')).catch(()=>false)) break;
    await sleep(20);
  }
  expect(await router.cancel({runId:'run-1',nodeId:'other'})).toBe(0);
  expect(await router.cancel({runId:'run-1',nodeId:'n1'})).toBe(1);
  expect(await work).toMatchObject({ok:false,cancelled:true});
});
it('runs an independent text-only review with native no-tools/no-session flags, rejects even read-tool receipts',async()=>{
  await scenario('private-only');const pure=await route().run(req({supervisorControl:true,timeoutMs:5000}),()=>{});
  expect(pure).toMatchObject({ok:true,output:'公开答复'});
  const first=(await trace())[0]?.argv??[];expect(first).toEqual(expect.arrayContaining(['--no-tools','--no-session','--no-mcp','--no-extensions','--no-skills']));expect(first).not.toContain('--tools');
  await scenario('ok');const wire:string[]=[];const denied=await route().run(req({supervisorControl:true}),line=>wire.push(line));
  expect(denied.ok).toBe(false);expect(denied.output).toBe('');expect(denied.error).toContain('工具调用');
  expect(wire.join('')).not.toContain('最终结果');expect(wire.join('')).not.toContain('tool_call');
},10_000);
it('refuses to impersonate a past session when Pi has no verified native resume',async()=>{
  expect(await route().run(req({sessionId:'old-run'}),()=>{})).toMatchObject({ok:false,error:expect.stringContaining('历史会话')});
});
