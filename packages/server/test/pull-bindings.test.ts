import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import type {RunFacts} from '@orchestrator/core';
import {buildApp,type AppContext} from '../src/app.js';
import {inspectPullChecks,parsePullUrl} from '../src/github-checks.js';

const url='https://github.com/org/project/pull/25', sha='ab'.repeat(20), changed='c1'.repeat(20), runId='run-collab-core',nodeId='impl-account';
const owner={url,headSha:sha,runId,nodeId};
const route='/api/github/pull-bindings';
const review=(state:string,id=1,commit_id=sha)=>({state,user:{id},commit_id,body:'untrusted remote content'});
function source(){
  const state={sha,open:true,merged:false,mergeable:false as boolean|null,reviews:[review('CHANGES_REQUESTED')],ci:'failure',offline:false};
  const fetcher=vi.fn<typeof fetch>(async(input,init)=>{
    expect(init?.method).toBe('GET');expect(new URL(String(input)).hostname).toBe('api.github.com');
    if(state.offline)throw new Error('offline');
    const path=new URL(String(input)).pathname;
    const body=path.endsWith('/reviews')?state.reviews:path.endsWith('/check-runs')?
      {total_count:1,check_runs:[{id:1,name:'untrusted remote content',conclusion:state.ci,status:'completed'}]}:
      path.endsWith('/status')?{total_count:0,statuses:[]}:
      {state:state.open?'open':'closed',merged:state.merged,head:{ref:'feature/example',sha:state.sha,repo:{full_name:'org/project'}},mergeable:state.mergeable};
    return new Response(JSON.stringify(body));
  });return {state,fetcher};
}
let root='',ctx:AppContext|undefined;
async function open(fetcher:typeof fetch,prompts?:string[]){
  if(!root)root=await mkdtemp(join(tmpdir(),'wf-pr-bindings-'));
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');
  vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'worktrees'));
  ctx=await buildApp({logger:false,catalog:prompts?undefined:[],logPath:join(root,'journal.jsonl'),githubFetch:fetcher,
    ...(prompts && {runner:{async run(req){prompts.push(req.prompt??req.stdin??req.argv.join(' '));return {ok:true,output:'done',exitCode:0};}}})});return ctx;
}
const post=(path:string,payload:object)=>ctx!.app.inject({method:'POST',url:path,payload});
afterEach(async()=>{await ctx?.app.close();ctx=undefined;if(root)await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});root='';vi.unstubAllEnvs();});
it('validates targets, normalizes aliases, serializes writes, persists through restart, and forgets the selected PR',async()=>{
  const {fetcher}=source();await open(fetcher);
  expect((await post(route,{...owner,nodeId:'absent'})).statusCode).toBe(404);
  expect((await post(route,{...owner,runId:'__proto__'})).statusCode).toBe(404);
  expect((await post(route,{...owner,headSha:'bad'})).statusCode).toBe(400);
  const other=url.replace('25','26');
  const [saved,saved2]=await Promise.all([post(route,{...owner,url:url.replace('org','ORG')+'/files#diff',headSha:sha.toUpperCase()}),post(route,{...owner,url:other})]);
  expect(saved.json().binding).toMatchObject(owner);expect(saved2.statusCode).toBe(200);
  await ctx!.app.close();await open(fetcher);
  expect((await post(route+'/lookup',{url:url+'/checks'})).json().binding).toEqual(saved.json().binding);
  expect((await ctx!.app.inject(route)).json().bindings).toHaveLength(2);
  expect((await ctx!.app.inject({method:'DELETE',url:route,payload:{url}})).json()).toEqual({binding:null});
  expect((await post(route+'/lookup',{url})).json()).toEqual({binding:null});expect(fetcher).not.toHaveBeenCalled();
});
it('counts only current-head explicit reviewer requests and treats incomplete data as unknown',async()=>{
  const {state,fetcher}=source();
  state.reviews=[review('CHANGES_REQUESTED'),review('COMMENTED'),review('CHANGES_REQUESTED',2),review('APPROVED',2),
    review('CHANGES_REQUESTED',3,changed),review('CHANGES_REQUESTED',4),review('DISMISSED',4)];
  const read=()=>inspectPullChecks(parsePullUrl(url)!,fetcher);
  expect(await read()).toMatchObject({reviewChanges:1,mergeability:'conflict',headRef:'feature/example'});
  state.mergeable=null;state.reviews=Array.from({length:100},()=>review('APPROVED'));
  expect(await read()).toMatchObject({reviewChanges:null,mergeability:'unknown'});
});
it('stores a confirmed handoff once without executing, and fails closed on missing, stale or no-longer-active signals',async()=>{
  const {state,fetcher}=source();const {store}=await open(fetcher);
  const hand=(signal='review',overrides={})=>post(route+'/handoff',{...owner,signal,...overrides});
  expect((await hand()).statusCode).toBe(409);
  await post(route,owner);
  const before=store.eventsForRun(runId).length;
  expect((await hand()).json()).toEqual({ok:true});
  expect((await hand()).json()).toEqual({ok:true,alreadyRecorded:true});
  const events=store.eventsForRun(runId).slice(before);
  expect(events).toHaveLength(1);expect(events[0]).toMatchObject({type:'node.message',nodeId,role:'user'});
  expect(events[0]).not.toHaveProperty('dialogueOnly');expect(JSON.stringify(events)).not.toContain('untrusted remote content');
  expect(JSON.stringify(events)).toContain(sha);
  state.reviews=[];state.ci='success';state.mergeable=true;
  for(const signal of ['ci','review','conflict'])expect((await hand(signal)).statusCode).toBe(409);
  state.ci='failure';state.sha=changed;expect((await hand('ci')).statusCode).toBe(409);
  state.sha=sha;state.open=false;expect((await hand('ci')).statusCode).toBe(409);
  state.open=true;state.offline=true;expect((await hand('ci')).statusCode).toBe(409);
  state.offline=false;expect((await hand('ci',{nodeId:'review-account'})).statusCode).toBe(409);
  expect(store.eventsForRun(runId).length).toBe(before+1);
});
it('guarded retry rechecks before reset, sends the fixed source to the selected runner once, and rejects stale preview replay',async()=>{
  const {state,fetcher}=source(),prompts:string[]=[];
  const {store,app}=await open(fetcher,prompts);
  const id='run-pr-guard',node='fix',at=new Date().toISOString();
  const run:RunFacts={id,title:'PR regression',summary:'',goal:'local task',workspaceRoot:root,specVersion:'v1',createdAt:at,stage:'execute',
    nodeOrder:[node],nodes:{[node]:{id:node,type:'implement',title:'fix',description:'',agentId:'codex',files:[],dependsOn:[],attempts:0,maxAttempts:3}}};
  await store.emit({type:'run.created',at,runId:id,run});await store.emit({type:'run.frozen',at,runId:id});
  await store.emit({type:'node.failed',at,runId:id,nodeId:node,reason:'local failure'});
  await post(route,{...owner,nodeId:node,runId:id});
  const token=(await app.inject('/api/runs/'+id+'/nodes/'+node+'/retry-preview')).json().token;
  const retry=()=>post('/api/runs/'+id+'/retry-failed',{nodeId:node,previewToken:token,prGuard:{url,headSha:sha,signal:'ci'}});
  const length=store.eventsForRun(id).length;
  state.sha=changed;expect((await retry()).statusCode).toBe(409);
  expect(store.eventsForRun(id)).toHaveLength(length);expect(prompts).toHaveLength(0);
  state.sha=sha;const accepted=await retry();expect(accepted.statusCode,accepted.body).toBe(200);
  expect(prompts).toHaveLength(1);expect(prompts[0]).toContain('CI 检查失败');expect(prompts[0]).toContain(sha);expect(prompts[0]).not.toContain('untrusted remote content');
  expect((await retry()).statusCode).toBe(409);expect(prompts).toHaveLength(1);
},15000);
