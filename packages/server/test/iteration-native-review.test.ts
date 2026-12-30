import Fastify from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,link,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {fileURLToPath} from 'node:url';import {join} from 'node:path';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,type AgentProfile,type RunFacts} from '@orchestrator/core';
import {registerIterationReviews,iterationReviewScope,parseIterationSuggestions,type IterationBaseline} from '../src/iteration-review.js';
import {availableIterationReviewAgents,resolveIterationReviewer,invokeIterationReviewer} from '../src/iteration-review-agent.js';
import {frozenIterationSource} from '../src/iteration-plan.js';
import {nativeReviewTransport,isReviewModel} from '../src/iteration-native.js';
import {SpawnAgentRunner} from '../src/runners.js';import {AcpRunner} from '../src/runners/acp.js';import {CodexAppServerRunner} from '../src/runners/codex.js';import * as probe from '../src/probe.js';
const peer=fileURLToPath(new URL('./fixtures/iteration-review-peer.cjs',import.meta.url));
const routes=[['codex','codex','gpt-6.2-sol'],['workbuddy','codebuddy','hy4.1-flash'],['dsh-acp','dsh','["deepseek-official","deepseek-v4-flash"]']] as const;
const catalog=routes.map(([id])=>({...DEFAULT_AGENT_PROFILES.find(x=>x.id===id)!,enabled:true,availability:'ready' as const}));
const providers={get:()=>undefined,resolveProvider:async()=>undefined},run={nodes:{}} as RunFacts;
const b:IterationBaseline={runId:'synth-run',commit:'a'.repeat(40),archiveSha256:'c'.repeat(64),deliveryRevision:randomUUID(),generation:1};
const url='/api/runs/'+b.runId+'/iteration-review';
describe('native V2 sign-off review via the real HTTP handler, real transport runner and inert native peer',()=>{
 let root:string,app:ReturnType<typeof Fastify>,marker:string,flavor:string,service:ReturnType<typeof registerIterationReviews>;
 beforeEach(async()=>{root=await mkdtemp(join(tmpdir(),'fixture-native-review-'));marker=join(root,'intent.txt');app=Fastify();flavor='ok';vi.stubEnv('DSH_HOME',join(root,'nativeHome'));const codexHome=join(root,'codexHome');vi.stubEnv('CODEX_HOME',codexHome);await mkdir(codexHome);await writeFile(join(codexHome,'AGENTS.md'),'Synthetic native user guide');await writeFile(join(codexHome,'AGENTS.override.md'),'Synthetic candidate guide');
  vi.spyOn(probe,'resolveExecutable').mockImplementation(async bin=>({command:process.execPath,prefixArgs:[peer,bin,flavor,marker],path:peer}));
  const ctx={baseline:b,reviewers:[],reviewAgents:availableIterationReviewAgents(catalog,providers),unavailableReviewers:[],facts:{title:'signed'},
   readPlanSource:async()=>frozenIterationSource('合成版','原版离线交付与前后端验收边界',{acceptance:['保持已签收离线行为']}),
   readSnapshot:async()=>new Map([['backend/test.py',Buffer.from('return 4')],['src/large.ts',Buffer.from(Array.from({length:800},(_,i)=>i===423?'const targetValue = 424;':'const state = '+i+';').join('\n'))],['.env',Buffer.from('FORBIDDEN_SYNTHETIC_SECRET')]]),
   resolveReviewer:(ch:any)=>resolveIterationReviewer(run,catalog,providers,ch)};
  service=registerIterationReviews(app,{get:()=>ctx,historyPath:async()=>join(root,'history.json'),planArtifactPath:async(_id,reviewId)=>join(root,reviewId+'.md'),now:()=>new Date().toISOString(),mode:'real',
   invoke:(_c,r,p,id,signal,reviewSnapshotRead,observe)=>invokeIterationReviewer(r,p,id,signal,{mode:'real',providers,reviewSnapshotRead,observe,current:()=>({run,catalog}),
    pool:{withSlot:(_job:any,f:any)=>f(r.agentId==='workbuddy'?new SpawnAgentRunner():r.agentId==='codex'?new CodexAppServerRunner():new AcpRunner())} as any})});
 });
 afterEach(async()=>{await app.close();vi.unstubAllEnvs();vi.restoreAllMocks();await rm(root,{recursive:true,force:true,maxRetries:3})});
 async function testRun(row:typeof routes[number],expected:'completed'|'failed',didSend=true,feedback=false,expectedError?:RegExp){const [agentId,bin,model]=row;
  const req=(method:'GET'|'POST',payload?:any)=>app.inject({method,url,headers:{host:'127.0.0.1:18080'},payload});const before=(await req('GET')).json();expect(before.reviewAgents.find((a:any)=>a.agentId===agentId)?.transport).toBeTruthy();
  const id=randomUUID(),body={requestId:id,expectedCommit:b.commit,deliveryRevision:b.deliveryRevision,authorized:true,agentId,model,reasoningEffort:'high'};
  expect((await req('POST',body)).statusCode).toBe(202);let r:any;await vi.waitFor(async()=>{const poll=await Promise.all(Array.from({length:5},()=>req('GET')));r=poll.at(-1)!.json().review;expect(r.status).not.toBe('running')},{timeout:20000});expect(r.status,r.error).toBe(expected);if(expectedError)expect(r.error).toMatch(expectedError);
  expect((await req('POST',body)).statusCode).toBe(200);expect((await readFile(marker,'utf8').catch(()=>''))).toBe(didSend?bin+'\n':'');
  expect(r.monitor[0].requestId).toBe(id);const events=r.monitor[0].events;
  expect(events[0].kind).toBe('accepted');expect(events.at(-1).kind).toBe(expected);
  expect(JSON.stringify(events)).not.toContain('FORBIDDEN_SYNTHETIC_SECRET');
  if(expected==='completed'){expect(events.map((e:any)=>e.kind)).toEqual(expect.arrayContaining(['checking','dispatched','returned','validating','completed']));expect(r.reviewer).toMatchObject({agentId,model,reasoningEffort:'high'});expect(r.suggestions[0].evidence[0].verified).toBe(true);expect(r.reviewPolicy).toBe('fullstack-v2');
    if(feedback){const human='请核验 src/large.ts:424 的行并修订优先级。';const requestId=randomUUID();
     const f=await app.inject({method:'POST',url:url+'/dialogue',headers:{host:'127.0.0.1:18080'},payload:{requestId,reviewId:r.id,expectedPlanRevision:r.plan.revision,expectedPlanSha256:r.plan.sha256,message:human,authorized:true}});
     expect(f.statusCode,f.body).toBe(202);let newer:any;await vi.waitFor(async()=>{newer=(await req('GET')).json().review;expect(newer.dialogue.status).not.toBe('running')},{timeout:10000});
     expect(newer.dialogue.status,newer.dialogue.error).toBe('ready');expect(newer.dialogue.sessionId).toBe(id);expect(newer.plan.revision).toBe(2);expect(newer.reviewer.model).toBe(model);expect(newer.dialogue.turns.map((x:any)=>x.role)).toEqual(['assistant','user','assistant']);
     expect(newer.suggestions[0].evidence[0]).toMatchObject({path:'src/large.ts',line:424,verified:true});expect(await readFile(marker,'utf8')).toBe(bin+'\n'+bin+'\n');
     const adoption=await service.selection(b.runId,b.commit,{reviewId:id,suggestionIds:[newer.suggestions[0].id],planRevision:2,planSha256:newer.plan.sha256});
     expect(adoption.planImport?.markdown).toContain('按意见');}
  }
 }
 for(const row of routes)it(row[1]+' signs a local synthetic review',async()=>testRun(row,'completed',true,true),25000);
 it('Codex accepts its exact local personal guide and explicitly disabled MCP rows',async()=>{flavor='personal';await testRun(routes[0],'completed',true,true)},25000);
 it('Codex accepts the exact local AGENTS.override.md native guide',async()=>{flavor='personal-override';await testRun(routes[0],'completed')},25000);
 it('Codex verifies all disabled inventory pages including the final page',async()=>{flavor='paged';await testRun(routes[0],'completed')},25000);
 for(const kind of ['paged-active','paged-stale','paged-duplicate','paged-cursor','mcp'])it('Codex refuses '+kind+' inventory before any input',async()=>{flavor=kind;await testRun(routes[0],'failed',false,false,/MCP 工具均已停用.*未发送/)},25000);
 for(const kind of ['foreign','double-guide'])it('Codex refuses '+kind+' instruction paths',async()=>{flavor=kind;await testRun(routes[0],'failed',false,false,/全局指令范围.*未发送/)},25000);
 it('Codex refuses even an exact guide filename when it hardlinks to another file',async()=>{flavor='personal-linked';const p=join(root,'codexHome','AGENTS.md');await rm(p);await link(join(root,'codexHome','AGENTS.override.md'),p);await testRun(routes[0],'failed',false,false,/全局指令范围.*未发送/)},25000);
 it('Codex cannot accept provider rerouting',async()=>{flavor='wrong';await testRun(routes[0],'failed')},25000);
 it('Codex native output schema and several public final items select exactly one wrapped complete plan, not commentary',async()=>{flavor='split-final';await testRun(routes[0],'completed')},25000);
 it('Codex native completion cannot promote two conflicting final JSON objects',async()=>{flavor='conflict-final';await testRun(routes[0],'failed')},25000);
 it('Codex native completion cannot promote a truncated 12th plan chapter',async()=>{flavor='trunc-final';await testRun(routes[0],'failed')},25000);
 it('CodeBuddy rejects reported model drift after receiving a valid provider receipt',async()=>{flavor='wrong';await testRun(routes[1],'failed')},25000);
 it('CodeBuddy does not accept tool-bearing responses',async()=>{flavor='tool';await testRun(routes[1],'failed')},25000);
 it('DSH rejects a permission request, never upgrades from read-only',async()=>{flavor='tool';await testRun(routes[2],'failed')},25000);
 it('archive access is bounded, immutable, excludes private/secret lines and never upgrades unseen evidence',()=>{
   const rows=Array.from({length:800},(_,i)=>i===423?'const targetValue = 424;':i===424?'const token = "SENSITIVE_EXAMPLE";':'let line = '+i+';');
   const a=new Map([['src/large.ts',Buffer.from(rows.join('\n'))],['.ssh/personal.json',Buffer.from('PRIVATE')],['.env',Buffer.from('PRIVATE')],['src/bin.ts',Buffer.from([1,0,2])]]);
   const snap=iterationReviewScope(b,{},a,undefined,true),r=snap.reader!;expect(r.call({action:'list'}).text).not.toContain('personal.json');
   expect(r.call({action:'read',path:'../../src/large.ts'}).ok).toBe(false);expect(r.call({action:'read',path:'.env'}).ok).toBe(false);expect(r.call({action:'read',path:'src/bin.ts'}).ok).toBe(false);
   const res=r.call({action:'read',path:'src/large.ts',from:424});expect(res.text).toContain('targetValue');expect(res.text).not.toContain('SENSITIVE_EXAMPLE');
   expect(r.call({action:'search',query:'targetValue'}).text).toContain('"line":424');expect(r.call({action:'write',path:'src/large.ts'}).ok).toBe(false);
   expect(r.verify('src/large.ts',424,'targetValue')).toBe(true);expect(r.verify('src/large.ts',425,'SENSITIVE_EXAMPLE')).toBe(false);
   expect(r.forMessage('看 src/large.ts:424')).toContain('targetValue');expect(r.forMessage('秘密 .env')).toBe('');
   for(let i=0;i<18;i++)r.call({action:'list'});expect(r.call({action:'list'}).ok).toBe(false);
  });
 it('never promotes missing, disabled, altered, unknown or fabricated endpoints',()=>{
  expect(isReviewModel('["deepseek-official","deepseek-v4-flash"]')).toBe(true);for(const s of ['{"provider":"a"}','["a","../ x"]',' ["a","b"]','["a","b","c"]'])expect(isReviewModel(s)).toBe(false);
  const a=catalog[0]!;expect(nativeReviewTransport({...a,launch:{...a.launch,bin:'other-codex'}})).toBeUndefined();
  const off=availableIterationReviewAgents([{...a,enabled:false},{...a,availability:'missing'},{...a,id:'unknown'}],providers);expect(off.every(x=>x.reason&&!x.transport)).toBe(true);
 });
});