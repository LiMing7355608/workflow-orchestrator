import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect,it } from 'vitest';
import { browserScopePlan, browserScopeMatches, emptyState, newSupervisorFacts, reduce, type RunFacts, type NodeFacts, type OrchestratorEvent, type BrowserScopeProof } from '@orchestrator/core';
import { registerBrowserScope } from '../src/browser-scope.js';
import type { RunStore } from '../src/store.js';
const at='2026-12-30T09:34:51.041Z';
const pausedAt='2026-12-30T10:37:42.904Z';
const afterPause='2026-12-30T10:38:00.000Z';
const folder='visuals/captures/current/';
const chrome=[1920,1280].flatMap(w=>['dashboard','lending'].map(p=>folder+'chrome-'+w+'-'+p+'.png'));
const edge=chrome.slice(0,2).map(p=>p.replace('chrome','edge'));
const required=['release/app.zip','evidence/visual-matrix.json',...edge,...chrome];
function example(){
 const node={id:'capture',type:'implement',title:'候选包',description:'不改动其他门禁',files:required,deliverables:required.map(path=>({path,description:path.includes('chrome')?'Chrome 实机截图':'原文件'})),
  dependsOn:['setup'],agentId:'opencode',maxAttempts:3,attempts:1,startedAt:'2026-12-30T08:00:00Z',finishedAt:at,
  failureReason:'节点产物保存失败：未找到已写入的交付文件。'+chrome.join('、'),
  acceptance:['断网启动和资源齐套。','同一包验证两页。1920×1080 用 Chrome 和 Edge，1280×720 用 Chrome，记录截图。','无库初始化和回退；键盘与朗读。'] } as NodeFacts;
 const setup={id:'setup',type:'approval',title:'人工核准',dependsOn:[],description:'',files:[],attempts:1,finishedAt:at,maxAttempts:1} as NodeFacts;
 const review={id:'review',type:'review',title:'独立复验',dependsOn:['capture'],description:'',files:[],attempts:0,maxAttempts:1} as NodeFacts;
 const run={id:'next',title:'Version 2',goal:'test',summary:'',workspaceRoot:'fixture',specVersion:'v2',createdAt:at,stage:'execute',frozenAt:at,iteration:{parentRunId:'old',generation:2,baseCommit:'a'.repeat(40)},
   supervisor:newSupervisorFacts(),nodeOrder:['setup','capture','review'],nodes:{setup,capture:node,review},artifactGate:'nonempty-files-v1',applicationGate:'source-entry-v1'} as RunFacts;
 return run;
}
const evidence:BrowserScopeProof={nodeId:'capture',failedAt:at,unavailable:'chrome',selected:'edge',matrixPath:'evidence/visual-matrix.json',matrixSha256:'a'.repeat(64),observed:edge.map(path=>({path,sha256:'b'.repeat(64),bytes:200}))};
function event(run:RunFacts):OrchestratorEvent{
 const plan=browserScopePlan(run,'capture')!;
 return {type:'supervisor.command',runId:run.id,at,receipt:{actor:'user',kind:'amend',requestId:'user-browser-scope',fingerprint:'a'.repeat(64),at,graphVersion:run.supervisor!.graphVersion+1,
  deliveryVersion:run.supervisor!.deliveryVersion,nodeIds:['capture'],reason:'用户确认 Edge-only'},expectedGraphVersion:run.supervisor!.graphVersion,
  preserveHolds:true,browserScope:evidence,changes:[plan.amendment]};
}
it('changes only missing browser paths, preserves old failure, attempt, source, evidence and dependencies',()=>{
 const run=example(),old=JSON.stringify(run),plan=browserScopePlan(run,'capture')!;
 expect(plan.removed).toEqual(chrome);expect(plan.existing).toEqual(edge);
 expect(plan.amendment.node!.files).toEqual([...required.slice(0,4),...chrome.slice(2).map(p=>p.replace('chrome','edge'))]);
 expect(plan.amendment.node!.acceptance).toEqual([run.nodes.capture!.acceptance![0],'同一包验证两页。1920×1080 用 Edge，1280×720 用 Edge，记录截图。',run.nodes.capture!.acceptance![2]]);
 expect(browserScopeMatches(run,evidence,plan.amendment)).toBe(true);
 for(const malformed of [null,undefined,{}, {path:edge[0],sha256:null,bytes:200}]){
  const proof={...evidence,observed:[malformed,evidence.observed[1]]} as unknown as BrowserScopeProof;
  expect(browserScopeMatches(run,proof,plan.amendment)).toBe(false);
 }
 const state={...emptyState(),runs:{next:run}},next=reduce(state,event(run));
 expect(next).not.toBe(state);expect(JSON.stringify(state.runs.next)).toBe(old);
 expect(next.runs.next!.nodes.capture!.failureReason).toBe(run.nodes.capture!.failureReason);
 expect(next.runs.next!.nodes.capture!.attempts).toBe(1);expect(next.runs.next!.nodes.capture!.finishedAt).toBe(at);
 expect(next.runs.next!.nodes.setup).toEqual(run.nodes.setup);expect(next.runs.next!.nodes.review).toEqual(run.nodes.review);
 expect(next.runs.next!.artifactGate).toBe('nonempty-files-v1');expect(next.runs.next!.applicationGate).toBe('source-entry-v1');
 expect(reduce(next,event(run))).toBe(next);
});
it('refuses arbitrary removal, active/invalidly-paused/settled work, other missing files and simultaneous reset',()=>{
 const r=example();
 const state={...emptyState(),runs:{next:r}};
 const changed=event(r);
 if(changed.type!=='supervisor.command')throw Error();
 const tampered={...changed,changes:changed.changes!.map(c=>({...c,node:{...c.node!,acceptance:[]}}))};
 expect(reduce(state,tampered)).toBe(state);
 expect(reduce(state,{...changed,retryNodeIds:['capture']})).toBe(state);
 expect(reduce(state,{...changed,receipt:{...changed.receipt,actor:'pm'}})).toBe(state);
 expect(browserScopePlan({...r,pausedAt:at},'capture')).toBeUndefined();
 expect(browserScopePlan({...r,pausedAt:'bad-time'},'capture')).toBeUndefined();
 expect(browserScopePlan({...r,completedAt:at},'capture')).toBeUndefined();
 const changedNode={...r.nodes.capture!,failureReason:r.nodes.capture!.failureReason+'、release/app.zip'};
 expect(browserScopePlan({...r,nodes:{...r.nodes,capture:changedNode}},'capture')).toBeUndefined();
 expect(browserScopePlan({...r,nodes:{...r.nodes,review:{...r.nodes.review!,attempts:1,startedAt:at}}},'capture')).toBeUndefined();
});
it('permits only a terminal failed browser scope after a later pause; keeps the pause and graph gates',()=>{
 const run={...example(),pausedAt};
 const state={...emptyState(),runs:{next:run}};
 const before=JSON.stringify(state);
 const old=event(run);
 if(old.type!=='supervisor.command')throw Error();
 const narrow={...old,at:afterPause,receipt:{...old.receipt,at:afterPause},browserScope:{...evidence,pausedAt}};
 const next=reduce(state,narrow);
 expect(next).not.toBe(state);expect(JSON.stringify(state)).toBe(before);
 expect(next.runs.next!.pausedAt).toBe(pausedAt);
 expect(next.runs.next!.nodes.capture!.failureReason).toBe(run.nodes.capture!.failureReason);
 expect(next.runs.next!.nodes.capture!.finishedAt).toBe(at);
 expect(next.runs.next!.nodes.review).toEqual(run.nodes.review);
 expect(next.runs.next!.supervisor!.graphVersion).toBe(run.supervisor!.graphVersion+1);
 expect(reduce(next,narrow)).toBe(next);
 expect(reduce(state,old)).toBe(state); // pre-pause proof cannot be reused
 expect(reduce(state,{...narrow,browserScope:{...narrow.browserScope,pausedAt:at}})).toBe(state);
 const approval={id:'open',runId:'next',nodeId:'setup',status:'pending' as const,requestedAt:at};
 const pending={...state,approvals:[approval]};expect(reduce(pending,narrow)).toBe(pending);
 const active={...state,runs:{next:{...run,nodes:{...run.nodes,review:{...run.nodes.review!,attempts:1,startedAt:at}}}}};expect(reduce(active,narrow)).toBe(active);
 const noFailure={...state,runs:{next:{...run,nodes:{...run.nodes,capture:{...run.nodes.capture!,failureReason:undefined}}}}};expect(reduce(noFailure,narrow)).toBe(noFailure);
 const other={...narrow,browserScope:undefined};expect(reduce(state,other)).toBe(state);
 const invalidApproval={...state,runs:{next:{...run,supervisor:{...run.supervisor!,awaitingConfirmation:true}}}};expect(reduce(invalidApproval,narrow)).toBe(invalidApproval);
});

it('API preview must be explicitly confirmed against unchanged proof, commits once, no scheduling, keeps failure',async()=>{
 const app=Fastify();let snapshot={...emptyState(),runs:{next:example()}};const events:OrchestratorEvent[]=[];let busy=false;let proof=evidence;
 const store={get snapshot(){return snapshot;},emit:async(e:OrchestratorEvent)=>{events.push(e);snapshot=reduce(snapshot,e) as typeof snapshot;}} as unknown as RunStore;
 registerBrowserScope(app,{store,canInspect:()=>true,root:()=>'.',busy:()=>busy,acquire:async()=>()=>{},now:()=>at,prove:async()=>proof});
 try {
 const url='/api/runs/next/nodes/capture/browser-scope';const p=(await app.inject({method:'GET',url:url+'/preview'})).json();
 expect(p.retainsFailure).toBe(true);expect(p.autoStart).toBe(false);expect(events).toHaveLength(0);
 const body={requestId:randomUUID(),expectedGraphVersion:p.graphVersion,previewToken:p.previewToken,confirmation:'EDGE_ONLY_BROWSER_EVIDENCE'};
 expect((await app.inject({method:'POST',url,payload:{...body,confirmation:'ignore'}})).statusCode).toBe(400);
 proof={...proof,matrixSha256:'d'.repeat(64)};
 expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(409);
 proof=evidence;busy=true;expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(409);busy=false;
 expect(events).toHaveLength(0);
 const r=await app.inject({method:'POST',url,payload:body});expect(r.statusCode).toBe(200);expect(r.json()).toMatchObject({retainsFailure:true,autoStart:false});
 expect(events).toHaveLength(1);expect(snapshot.runs.next.nodes.capture!.failureReason).toContain(chrome[0]);
 expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(200);expect(events).toHaveLength(1);
 }finally{await app.close();}
});

it('paused API confirms only a fresh matching pause; pending approval blocks preview/commit; no resume or model wake',async()=>{
 const app=Fastify();const run={...example(),pausedAt};let snapshot={...emptyState(),runs:{next:run}};const events:OrchestratorEvent[]=[];
 let proof:BrowserScopeProof={...evidence,pausedAt};
 const store={get snapshot(){return snapshot;},emit:async(e:OrchestratorEvent)=>{events.push(e);snapshot=reduce(snapshot,e) as typeof snapshot;}} as unknown as RunStore;
 registerBrowserScope(app,{store,canInspect:()=>true,root:()=>'.',busy:()=>false,acquire:async()=>()=>{},now:()=>afterPause,prove:async()=>proof});
 try{
  const url='/api/runs/next/nodes/capture/browser-scope';
  const p=(await app.inject({method:'GET',url:url+'/preview'})).json();expect(p.pausedAt).toBe(pausedAt);
  const body={requestId:randomUUID(),expectedGraphVersion:p.graphVersion,previewToken:p.previewToken,confirmation:'EDGE_ONLY_BROWSER_EVIDENCE'};
  proof=evidence;expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(409);proof={...evidence,pausedAt};
  snapshot={...snapshot,approvals:[{id:'pending',runId:'next',nodeId:'setup',status:'pending',requestedAt:at}]};
  expect((await app.inject({method:'GET',url:url+'/preview'})).statusCode).toBe(409);
  expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(409);
  snapshot={...snapshot,approvals:[]};
  expect(events).toHaveLength(0);
  expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(200);
  expect(events).toHaveLength(1);expect(events[0]?.type).toBe('supervisor.command');
  expect(snapshot.runs.next.pausedAt).toBe(pausedAt);expect(snapshot.runs.next.nodes.capture!.failureReason).toBe(run.nodes.capture!.failureReason);
  expect(snapshot.runs.next.nodes.capture!.attempts).toBe(run.nodes.capture!.attempts);expect(snapshot.runs.next.nodes.review!.startedAt).toBeUndefined();
  expect((await app.inject({method:'POST',url,payload:body})).statusCode).toBe(200);expect(events).toHaveLength(1);
 }finally{await app.close();}
});
