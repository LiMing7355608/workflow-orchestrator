import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {fileURLToPath} from 'node:url';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,type AgentProfile,type RunFacts} from '@orchestrator/core';
import {availableIterationReviewAgents,iterationReviewers,resolveIterationReviewer,invokeIterationReviewer} from '../src/iteration-review-agent.js';
import {modelInListing,reviewBlockReason,textReviewTransport} from '../src/iteration-cli-catalog.js';
import {SpawnAgentRunner} from '../src/runners.js';import * as probe from '../src/probe.js';
const providers={get:()=>undefined,resolveProvider:async()=>undefined},run={nodes:{}} as RunFacts;
const native=['claude','dsh-acp','pi','codex','opencode','workbuddy','qwen','qoder','gemini'];
const profiles=DEFAULT_AGENT_PROFILES.map(x=>({...x,enabled:true,availability:'ready' as const}));
const fixture=fileURLToPath(new URL('./fixtures/review-cli-catalog.cjs',import.meta.url));
describe('real catalog, explicit native transports and positive model/scope evidence',()=>{
 let folder='',marker='';
 beforeEach(async()=>{folder=await mkdtemp(join(tmpdir(),'review-catalog-test-'));marker=join(folder,'native-request');});
 afterEach(async()=>{vi.restoreAllMocks();await rm(folder,{recursive:true,force:true,maxRetries:3});});
 it('considers every default CLI without implying missing/disabled/foreign clients work',()=>{
  const catalog=availableIterationReviewAgents(profiles,providers);
  expect(catalog).toHaveLength(18);expect(catalog.filter(x=>x.transport).map(x=>x.agentId).sort()).toEqual([...native].sort());
  for(const a of profiles){expect(availableIterationReviewAgents([{...a,enabled:false}],providers)[0]?.reason).toContain('启用');
   expect(availableIterationReviewAgents([{...a,availability:'missing'}],providers)[0]?.reason).toContain('安装');
   if(!native.includes(a.id))expect(catalog.find(x=>x.agentId===a.id)?.reason).toBe(reviewBlockReason(a.id));}
  expect(new Set(catalog.filter(x=>!x.transport).map(x=>x.reason)).size).toBe(9);
  expect(textReviewTransport({...profiles.find(x=>x.id==='qwen')!,launch:{...profiles.find(x=>x.id==='qwen')!.launch,bin:'other'}})).toBeUndefined();
 });
 it('includes a frozen Pi review grant as well as explicit Pi selection',()=>{
  const pi=profiles.find(x=>x.id==='pi')!;
  const found=iterationReviewers({...run,modelGrants:{implement:[],review:[{agentId:'pi',model:'provider/fixed'}]}} as RunFacts,[pi],providers);
  expect(found.reviewers).toHaveLength(1);expect(found.reviewers[0]).toMatchObject({agentId:'pi',model:'provider/fixed',transport:'pi-rpc'});
 });
 it('requires an exact enabled Qoder list entry, not a substring/description',()=>{
  expect(modelInListing('{"models":[{"id":"m-1"}]}','m-1')).toBe(true);expect(modelInListing('m-10 description m-1','m-1')).toBe(false);
  expect(modelInListing('{"models":[{"id":"m-1","enabled":false}]}','m-1')).toBe(false);
 });
 async function invoke(id:'qwen'|'qoder',flavor:string,effort?:string){
  const a=profiles.find(x=>x.id===id)!;const selected=resolveIterationReviewer(run,[a],providers,{agentId:id,model:'model-v1',reasoningEffort:effort});
  if(!('reviewer' in selected))return {result:{ok:false,error:selected.reason},count:0};
  vi.spyOn(probe,'resolveExecutable').mockImplementation(async bin=>({command:process.execPath,prefixArgs:[fixture,bin,flavor,marker],path:fixture}));
  const result=await invokeIterationReviewer(selected.reviewer,'SIGNED_MATERIAL @private','receipt',new AbortController().signal,{mode:'real',providers,current:()=>({run,catalog:[a]}),pool:{withSlot:(_j:any,cb:any)=>cb(new SpawnAgentRunner())} as any});
  return {result,count:(await readFile(marker,'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).length};
 }
 for(const id of ['qwen','qoder'] as const){
  it(id+' emits one public answer from the exact model without tools',async()=>{const {result,count}=await invoke(id,'ok',id==='qoder'?'high':undefined);expect(result).toMatchObject({ok:true,output:'PUBLIC',reportedModel:'model-v1'});expect(count).toBe(1);});
  for(const flavor of ['wrong','mixed','no-id','tool'])it(id+' rejects '+flavor+' and does not auto-retry',async()=>{const {result,count}=await invoke(id,flavor);expect(result.ok).toBe(false);expect(count).toBe(1);});
 }
 it('Qwen without required native safety flags refuses before send',async()=>{const {result,count}=await invoke('qwen','unsupported');expect(result.ok).toBe(false);expect(count).toBe(0);});
 it('Qwen never silently removes an explicitly selected effort',async()=>{const {result,count}=await invoke('qwen','ok','high');expect(result.ok).toBe(false);expect(count).toBe(0);});
 it('rejects moving, invalid or unconfirmed selectors before review allocation',()=>{
  for(const id of ['qoder','qwen','gemini']){
   const profile=profiles.find(a=>a.id===id)!;
   for(const model of ['auto','automatic','default','latest','bad model','performance','fast']){
    const choice=resolveIterationReviewer(run,[profile],providers,{agentId:id,model});
    expect(choice).toHaveProperty('reason');
   }
   const exact=id==='gemini'?'gemini-2.5-flash':'model-v1';
   expect(resolveIterationReviewer(run,[profile],providers,{agentId:id,model:exact})).toMatchObject({reviewer:{model:exact}});
   expect(resolveIterationReviewer(run,[profile],providers,{agentId:id,model:exact,reasoningEffort:'high'})).toHaveProperty(id==='qoder'?'reviewer':'reason');
  }
 });
 it('Qoder missing exact model refuses before send',async()=>{const {result,count}=await invoke('qoder','missing');expect(result.ok).toBe(false);expect(count).toBe(0);});
});
