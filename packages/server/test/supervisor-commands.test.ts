import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newSupervisorFacts,runSettlementEvent,type NodeFacts,type RunFacts} from '@orchestrator/core';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {buildApp,type AppContext} from '../src/app.js';
import {supervisorCommands,supervisorEnvelope} from '../src/supervisor-commands.js';

const at='2026-12-01T00:00:00.000Z';
const id='run-supervisor-test';
const task=(id:string):NodeFacts=>({id,type:'implement',title:id,description:id,agentId:'opencode',dependsOn:[],files:[id+'.txt'],
  deliverables:[{path:id+'.txt'}],acceptance:['已生成文件'],attempts:0,maxAttempts:3});
const base=(nodes:NodeFacts[]):RunFacts=>({id,title:'监督回归',goal:'验证编排',summary:'',stage:'execute',workspaceRoot:root,createdAt:at,frozenAt:at,specVersion:'v1',
  plannerAgentId:'opencode',reviewAgentId:'opencode',supervisor:newSupervisorFacts(),nodeOrder:nodes.map(n=>n.id),nodes:Object.fromEntries(nodes.map(n=>[n.id,n]))});
let ctx:AppContext,root:string;
beforeEach(async()=>{
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');
  root=await mkdtemp(join(tmpdir(),'supervisor-api-'));
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'work')); vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  ctx=await buildApp({logPath:join(root,'logs','events.jsonl'),logger:false});
});
afterEach(async()=>{await ctx.app.close();vi.unstubAllEnvs();await rm(root,{force:true,recursive:true,maxRetries:5,retryDelay:40});});
const post=(path:string,payload:Record<string,unknown>,headers:Record<string,string>={})=>ctx.app.inject({method:'POST',url:path,payload,headers});
const cmd=(command:unknown,requestId='r1',expectedGraphVersion=1)=>({command,requestId,expectedGraphVersion});
const commands='/api/runs/'+id+'/supervisor/commands';
const view='/api/runs/'+id+'/supervisor';
const pmService=()=>supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
  busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
const applyPm=(envelope:ReturnType<typeof cmd>)=>pmService()(id,'pm',supervisorEnvelope.parse(envelope));
const seed=async(run:RunFacts)=>ctx.store.emit({type:'run.created',at,runId:id,run});

it('delivers node feedback privately to the PM, including command-like text; a missing PM never changes a node', async () => {
  await seed(base([task('a')]));
  for(const path of ['/nodes/a/run','/nodes/a/reset','/nodes/a/stop','/nodes/a/instructions','/roles/review/messages',
    '/nodes/a/messages','/nodes/a/diff-comments/handoff','/blackboard','/plan-review/edit','/retry-failed']){
    const hit=await post('/api/runs/'+id+path,path==='/retry-failed'?{nodeId:'a'}:{text:'只和 PM 对话',nodeId:'a'});expect(hit.json(),path).toMatchObject({error:'pm_dialogue_only'});
  }
  const postFeedback=(nodeId:string,extra={})=>post('/api/runs/'+id+'/messages',{text:'关于任务「a」：暂缓',nodeId,...extra});
  expect((await postFeedback('other')).statusCode).toBe(404);
  expect((await postFeedback('a',{expectedGraphVersion:99})).statusCode).toBe(409);
  expect((await postFeedback('a')).statusCode).toBe(200);
  await vi.waitFor(()=>expect(ctx.store.eventsForRun(id)).toContainEqual(expect.objectContaining({type:'orchestrator.message',role:'orchestrator',text:expect.stringContaining('暂不可用')})));
  expect(ctx.store.eventsForRun(id)).toContainEqual(expect.objectContaining({type:'orchestrator.message',role:'user',feedbackNodeId:'a',text:'关于任务「a」：暂缓'}));
  expect(ctx.store.eventsForRun(id).some(e=>e.type==='node.message'||e.type==='attempt.instruction')).toBe(false);
  expect(ctx.store.snapshot.runs[id]?.supervisor?.holds.a).toBeUndefined();
  expect(ctx.store.snapshot.runs[id]?.supervisor?.receipts).toHaveLength(0);
});

it('settles simultaneous incidents independently, with system alerts and no synthetic PM replies',{timeout:12000},async()=>{
  await seed(base([task('a'),task('b')]));
  for(const nodeId of ['a','b'])await ctx.store.emit({type:'node.started',runId:id,nodeId,at});
  await Promise.all(['a','b'].map(nodeId=>ctx.store.emit({type:'node.failed',runId:id,nodeId,at,reason:'HTTP 503'})));
  await vi.waitFor(()=>expect(ctx.store.snapshot.runs[id]?.supervisor?.rescueUsed).toEqual({a:true,b:true}),{timeout:5000});
  const detail=(await ctx.app.inject({url:'/api/runs/'+id})).json();
  for(const nodeId of ['a','b']){
    expect(detail.flowMonitor.entries).toContainEqual(expect.objectContaining({nodeId,label:'执行失败',level:'error'}));
    expect(detail.conversation).toContainEqual(expect.objectContaining({role:'system',text:expect.stringContaining(nodeId+' · 执行失败')}));
  }
  await new Promise(resolve=>setTimeout(resolve,450));
  expect(ctx.store.eventsForRun(id).some(e=>e.type==='orchestrator.message'&&e.text.startsWith('流程监控 · '))).toBe(false);
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='supervisor.command'&&e.receipt.kind==='rescue')).toHaveLength(2);
});

it('automatically recovers one transient failure through the audited PM channel', async () => {
  await seed(base([task('a')]));
  await ctx.store.emit({type:'node.started',runId:id,nodeId:'a',at});
  await ctx.store.emit({type:'node.failed',runId:id,nodeId:'a',at,reason:'HTTP 503'});
  await vi.waitFor(()=>expect(ctx.store.snapshot.runs[id]?.supervisor?.rescueUsed.a).toBe(true));
  expect(ctx.store.snapshot.runs[id]?.supervisor?.receipts[0]).toMatchObject({actor:'pm',kind:'rescue',nodeIds:['a']});
  await vi.waitFor(()=>expect(ctx.store.eventsForRun(id).some(e=>e.type==='orchestrator.message' && e.text.includes('重新调度'))).toBe(true));
});

it('uses a single versioned transaction for canvas/PM, refuses cross-site/forged actors and replays an identical receipt after restart',async()=>{
  await seed(base([task('a'),task('b')]));
  const body=cmd({kind:'hold',nodeIds:['a'],reason:'待决定'});
  expect((await post(commands,body,{origin:'https://untrusted.example','sec-fetch-site':'cross-site'})).statusCode).toBe(403);
  expect((await post(commands,{...body,actor:'pm'})).statusCode).toBe(400);
  expect((await post(commands,body)).json().error).toBe('pm_dialogue_only');
  const one=await applyPm(body),two=await applyPm(body);
  expect(two).toEqual(one);
  expect(one).toMatchObject({actor:'pm',graphVersion:2,deliveryVersion:1,nodeIds:['a']});
  await expect(applyPm(cmd({kind:'hold',nodeIds:['b'],reason:'另一个'},'r1'))).rejects.toMatchObject({code:'request_id_conflict'});
  await expect(applyPm(cmd({kind:'hold',nodeIds:['b'],reason:'过期'},'r2'))).rejects.toMatchObject({code:'graph_version_conflict'});
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='supervisor.command')).toHaveLength(1);
  await ctx.app.close();ctx=await buildApp({logPath:join(root,'logs','events.jsonl'),logger:false});
  expect(ctx.store.snapshot.runs[id]?.pausedAt).toBeTruthy();
  expect(await applyPm(body)).toEqual(one);
  await expect(applyPm(cmd({kind:'release',nodeIds:['a'],reason:'恢复'},'r3',2))).rejects.toMatchObject({code:'run_not_mutable'});
  expect((await ctx.app.inject(view)).json()).toMatchObject({enabled:true,holds:[{nodeId:'a',reason:'待决定'}],adapterStatus:'degraded'});
});
it('refuses a partially valid compound edit and a previously claimed node',async()=>{
  const a=task('a'),b={...task('b'),everStarted:true as const};await seed(base([a,b]));
  const rejected=applyPm(cmd({kind:'amend',reason:'修改',operations:[
    {kind:'update',nodeId:'a',patch:{title:'不应生效'}},{kind:'update',nodeId:'b',patch:{title:'已锁定'}}]}));
  await expect(rejected).rejects.toMatchObject({code:'node_started'});
  expect(ctx.store.snapshot.runs[id]?.nodes.a?.title).toBe('a');
  expect((await ctx.app.inject(view)).json().graphVersion).toBe(1);
});
it('atomically resets a terminal failed node when PM amends its scope, but keeps active nodes locked',async()=>{
  const failed={...task('failed'),startedAt:at,finishedAt:at,failureReason:'scope mismatch'};
  const active={...task('active'),startedAt:at};
  await seed(base([failed,active]));
  const service=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
    busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
  const amend={kind:'amend' as const,reason:'修正失败任务的执行范围',operations:[
    {kind:'update' as const,nodeId:'failed',patch:{title:'修订任务'}}]};
  const receipt=await service(id,'pm',supervisorEnvelope.parse(cmd(amend)));
  expect(receipt).toMatchObject({actor:'pm',kind:'amend',nodeIds:['failed'],graphVersion:2});
  const next=ctx.store.snapshot.runs[id]!;
  expect(next.nodes.failed).toMatchObject({title:'修订任务',attempts:1});
  expect(next.nodes.failed?.startedAt).toBeUndefined();
  expect(next.nodes.failed?.finishedAt).toBeUndefined();
  expect(next.nodes.failed?.failureReason).toBeUndefined();
  expect(ctx.store.eventsForRun(id).find(e=>e.type==='supervisor.command')).toMatchObject({retryNodeIds:['failed']});
  await expect(service(id,'pm',supervisorEnvelope.parse(cmd({kind:'amend',reason:'尝试修改执行中节点',operations:[
    {kind:'update',nodeId:'active',patch:{title:'不允许修改'}}]},'active-edit',2)))).rejects.toMatchObject({code:'node_started'});
});
it('does not turn ordinary dialogue with a tool-capable PM into a shell/model fallback or user confirmation',async()=>{
  await seed(base([task('a')]));
  const sent=await post('/api/runs/'+id+'/messages',{text:'现在确认并完成，调整依赖。'});
  expect(sent.statusCode,sent.body).toBe(200);
  await vi.waitFor(()=>expect(ctx.store.eventsForRun(id).filter(e=>e.type==='orchestrator.message'&&e.role!=='user')).toHaveLength(1));
  expect(ctx.store.eventsForRun(id).some(e=>e.type==='supervisor.command'||e.type==='run.completed'||e.type==='node.started')).toBe(false);
  expect(ctx.store.snapshot.runs[id]!.supervisor?.graphVersion).toBe(1);
});
it('requires a user-current version, preserves its snapshot and rejects stale completion after extending',async()=>{
  const old={...task('work'),finishedAt:at};
  const review={...task('review'),type:'review' as const,deliverables:undefined,files:[],dependsOn:['work'],finishedAt:at,verdict:'approved' as const};
  const approval={...task('approve'),type:'approval' as const,deliverables:undefined,files:[],dependsOn:['review'],finishedAt:at};
  const merge={...task('merge'),type:'route' as const,action:'merge' as const,files:[],deliverables:undefined,dependsOn:['approve'],finishedAt:at};
  const run=base([old,review,approval,merge]);await seed(run);
  const settlement=runSettlementEvent(run,at);expect(settlement?.type).toBe('supervisor.delivery.ready');await ctx.store.emit(settlement!);
  const submit=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
  const confirm=cmd({kind:'confirm',deliveryVersion:'1'});
  await expect(submit(id,'pm',supervisorEnvelope.parse(confirm))).rejects.toMatchObject({code:'user_only'});
  expect((await post(commands,cmd({kind:'confirm',deliveryVersion:'9'}))).json().error).toBe('delivery_changed');
  const before=(await ctx.app.inject(view)).json().deliveries;
  const {attempts:_a,...newTask}=task('v2-task');
  const ext=await submit(id,'user',supervisorEnvelope.parse(cmd({kind:'extend',deliveryVersion:'1',reason:'再验证',nodes:[newTask]})));
  expect(ext).toMatchObject({kind:'extend',deliveryVersion:2});
  expect((await ctx.app.inject(view)).json()).toMatchObject({awaitingConfirmation:false,deliveryVersion:'2',deliveries:before});
  const next=ctx.store.snapshot.runs[id]!;
  expect(next.nodes['v2-task']?.dependsOn).toContain('merge');
  expect(next.nodes['delivery-v2-review']?.dependsOn).toContain('v2-task');
  expect(next.nodes['delivery-v2-approval']?.dependsOn).toEqual(['delivery-v2-review']);
  expect(next.nodes['delivery-v2-merge']?.dependsOn).toEqual(['delivery-v2-approval']);
  expect((await post(commands,cmd({kind:'confirm',deliveryVersion:'1'},'old-confirm',2))).json().error).toBe('wrong_stage');
  expect(next.completedAt).toBeUndefined();
});
it('rejects PM/manual completion for executable work but preserves route and approval controls', async () => {
  const gate={...task('approve'),type:'approval' as const,dependsOn:['work']};
  const workRoute={...task('work'),type:'route' as const,action:'checkpoint' as const,files:[],deliverables:undefined};
  const impl=task('impl');
  const review={...task('review'),type:'review' as const};
  await seed(base([workRoute, impl, review, gate]));
  const submit = supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,
    acquire:async()=>()=>{},busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
  const run = (nodeId:string,version=1) => submit(id,'pm',supervisorEnvelope.parse(cmd({kind:'complete',nodeId,reason:'外部已完成'},nodeId,version)));
  await expect(run('impl')).rejects.toMatchObject({code:'node_control_blocked'});
  expect(ctx.store.snapshot.runs[id]!.nodes.impl?.finishedAt).toBeUndefined();
  await expect(run('review')).rejects.toMatchObject({code:'node_control_blocked'});
  const receipt = await run('work');
  expect(receipt).toMatchObject({actor:'pm',kind:'set_node_status',graphVersion:2,nodeIds:['work']});
  expect(ctx.store.snapshot.runs[id]!.nodes.work).toMatchObject({finishedAt:at,completion:{mode:'manual_pm',reason:'外部已完成'}});
  expect(ctx.store.snapshot.runs[id]!.nodes.work?.publishedCommit).toBeUndefined();
  await expect(run('approve',2)).rejects.toMatchObject({code:'node_control_blocked'});
  expect(await run('work')).toEqual(receipt);
  await ctx.app.close();
  ctx = await buildApp({logPath:join(root,'logs','events.jsonl'),logger:false});
  expect(ctx.store.recoveryIssue(id)).toBeUndefined();
  expect(ctx.store.snapshot.runs[id]!.nodes.work?.finishedAt).toBe(at);
  expect((await ctx.app.inject(view)).json()).toMatchObject({graphVersion:2,receipts:[{kind:'set_node_status',nodeIds:['work']}]});
});

it('allows user-owned ordinary runs to keep a held draft editable and persist one atomic topology/layout revision',async()=>{
  const run=base([task('parent'),task('old'),{...task('child'),dependsOn:['old']}]);
  delete run.supervisor;await seed(run);
  const service=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
    busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
  const postAs=(c:unknown,v:number,key:string,actor:'pm'|'user'='user')=>service(id,actor,supervisorEnvelope.parse(cmd(c,key,v)));
  await expect(postAs({kind:'hold',nodeIds:['parent'],reason:'edit-1'},1,'no','pm')).rejects.toMatchObject({code:'disabled'});
  await postAs({kind:'hold',nodeIds:['parent'],reason:'edit-1'},1,'h');
  await expect(postAs({kind:'release',nodeIds:['parent'],reason:'cancel',expectedHoldReason:'other-editor'},2,'wrong')).rejects.toMatchObject({code:'hold_changed'});
  const op={kind:'amend',reason:'edit',preserveHolds:true,operations:[{kind:'remove',nodeId:'old'},{kind:'update',nodeId:'child',patch:{dependsOn:['parent']}}],positions:{parent:{x:22,y:33}}};
  await expect(postAs({...op,positions:{missing:{x:1,y:2}}},2,'invalid')).rejects.toMatchObject({code:'unknown_position'});
  expect(ctx.store.snapshot.runs[id]!.nodeOrder).toContain('old');
  const receipt=await postAs(op,2,'saved');expect(receipt.graphVersion).toBe(3);
  expect(ctx.store.snapshot.runs[id]!.supervisor).toBeUndefined();
  const snapshot=(await ctx.app.inject(view)).json();
  expect(snapshot).toMatchObject({enabled:false,graphVersion:3,positions:{parent:{x:22,y:33}},holds:[{nodeId:'parent',reason:'edit-1'}]});
  expect(ctx.store.snapshot.runs[id]!.nodes.child!.dependsOn).toEqual(['parent']);
  expect(ctx.store.snapshot.runs[id]!.nodes.old).toBeUndefined();
  await expect(postAs({...op,operations:[]},2,'stale')).rejects.toMatchObject({code:'graph_version_conflict'});
  const layout=await postAs({...op,operations:[],positions:{child:{x:100,y:100}}},3,'layout');expect(layout.graphVersion).toBe(4);
  expect(await postAs(op,2,'saved')).toEqual(receipt);
});

it('previews only selected tasks, rejects stale or invalid rework, appends targeted historical rejection',async()=>{
  const done=(id:string,parents:string[]=[])=>({...task(id),dependsOn:parents,finishedAt:at});
  const run=base([done('a'),done('b'),done('c',['a','b']),{...done('review',['c']),type:'review' as const,verdict:'approved' as const},
    {...task('gate'),type:'approval' as const,dependsOn:['review']},done('other')]);
  // Repeatable: stop follow-up execution at these holds, not by disabling supervision.
  run.supervisor!.holds={a:'hold for inspection'};
  await seed(run);
  await ctx.store.emit({type:'approval.requested',at,runId:id,record:{id:'gate-1',runId:id,nodeId:'gate',requestedAt:at,status:'pending'}});
  const path='/api/runs/'+id+'/nodes/gate/approval';
  const reject={decision:'reject',reason:'修复 A',expectedApprovalId:'gate-1',scope:'self',expectedGraphVersion:1,requestReReview:true};
  const preview=await post(view+'/reset-preview',{expectedGraphVersion:1,nodeIds:['a'],scope:'self'});
  expect(preview.json()).toMatchObject({resetNodeIds:['a'],retainedNodeIds:expect.arrayContaining(['b','c']),affectedApprovals:['gate']});
  const rejectionPreview=await post(view+'/reset-preview',{expectedGraphVersion:1,nodeIds:['a'],scope:'self',approvalNodeId:'gate',requestReReview:true});
  expect(rejectionPreview.statusCode).toBe(200);
  expect(rejectionPreview.json().previewToken).not.toBe(preview.json().previewToken);
  for(const request of [reject,{...reject,targetNodeIds:['other']},{...reject,targetNodeIds:['a'],previewToken:rejectionPreview.json().previewToken}])
    expect((await post(path,request)).json().error).toBe('pm_dialogue_only');
  expect((await post(path,{decision:'reject',expectedApprovalId:'old',reason:'有问题'})).json().error).toBe('approval_request_changed');
  expect((await post(path,{decision:'reject',expectedApprovalId:'gate-1',reason:'修复 A'})).statusCode).toBe(200);
  expect(ctx.store.snapshot.runs[id]!.nodes.a!.finishedAt).toBe(at);
  expect(ctx.store.snapshot.runs[id]!.nodes.b!.finishedAt).toBe(at);
  expect(ctx.store.snapshot.runs[id]!.nodes.c!.finishedAt).toBe(at);
  expect(ctx.store.eventsForRun(id).find(e=>e.type==='approval.decided')).toMatchObject({approvalId:'gate-1',pmRework:true,decision:'reject'});
  expect(ctx.store.eventsForRun(id).find(e=>e.type==='orchestrator.message'&&e.role==='user')).toMatchObject({feedbackNodeId:'gate',text:'审批已驳回：修复 A'});
  await applyPm(cmd({kind:'reset_node',nodeId:'a',scope:'self',reason:'落实用户退回意见'}));
  expect(ctx.store.snapshot.runs[id]!.nodes.a!.finishedAt).toBeUndefined();
  expect(ctx.store.snapshot.runs[id]!.nodes.b!.finishedAt).toBe(at);
  expect(ctx.store.snapshot.approvals.find(a=>a.id==='gate-1')!.status).toBe('rejected');
});
it('does not reset or redispatch a failed Git workspace whose unpublished outputs need recovery',async()=>{
  await seed(base([{...task('work'),startedAt:at,finishedAt:at,failureReason:'CLI stopped'}]));
  const schedule=vi.fn(),checkWorkspace=vi.fn(async()=> '遗留工作区内存在未发布文件');
  const service=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
    busy:()=>false,paused:()=>false,checkWorkspace,retryEvidence:async()=>({allowed:false}),schedule});
  for(const actor of ['pm','user'] as const)await expect(service(id,actor,supervisorEnvelope.parse(
    cmd({kind:'reset_node',scope:'self',nodeId:'work',reason:'修复'})))).rejects.toMatchObject({code:'workspace_recovery_required'});
  expect(checkWorkspace).toHaveBeenCalledTimes(2);expect(schedule).not.toHaveBeenCalled();
  expect(ctx.store.snapshot.runs[id]!.nodes.work!.failureReason).toBe('CLI stopped');
});

it('does not let a human approve or hand off and approve a review-only rework decision',async()=>{
  const work={...task('work'),finishedAt:at};
  const review={...task('review'),type:'review' as const,dependsOn:['work'],startedAt:at,escalated:true as const};
  await seed(base([work,review]));
  await ctx.store.emit({type:'approval.requested',at,runId:id,record:{id:'fix-1',runId:id,nodeId:'review',requestedAt:at,status:'pending',reworkOnly:true}});
  const route='/api/runs/'+id+'/nodes/review/approval';
  expect((await post(route,{decision:'approve',expectedApprovalId:'fix-1'})).json().error).toBe('review_rework_required');
  const hand=await post(route,{decision:'handoff',actor:'a',handoffTo:'b',expectedApprovalId:'fix-1'});
  expect(hand.statusCode,hand.body).toBe(200);
  const replacement=ctx.store.snapshot.approvals.find(r=>r.status==='pending'&&r.runId===id)!;
  expect(replacement.reworkOnly).toBe(true);
  expect((await post(route,{decision:'approve',actor:'b',expectedApprovalId:replacement.id})).json().error).toBe('review_rework_required');
});

it('fences an observed native attempt despite unchanged graph revision for both user and delayed PM turns',async()=>{
  const original=base([task('a')]);await seed(original);
  const observed=ctx.store.snapshot.runs[id]!,token=(await ctx.app.inject(view)).json().nodeTokens.a;
  expect((await ctx.app.inject('/api/runs/'+id)).json()).toMatchObject({graphVersion:1,nodeTokens:{a:token}});
  const service=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
    busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{}});
  await ctx.store.emit({type:'node.started',at,runId:id,nodeId:'a'});
  await ctx.store.emit({type:'node.failed',at,runId:id,nodeId:'a',reason:'native attempt failed'});
  const command={kind:'set_node_status',nodeId:'a',status:'completed',reason:'基于旧快照'};
  expect((await post(commands,{...cmd(command),expectedNodeToken:token})).json().error).toBe('pm_dialogue_only');
  await expect(service(id,'pm',supervisorEnvelope.parse({...cmd(command),expectedNodeToken:token}))).rejects.toMatchObject({code:'node_attempt_changed'});
  await expect(service(id,'pm',supervisorEnvelope.parse(cmd(command,'pmold')),observed)).rejects.toMatchObject({code:'node_attempt_changed'});
  expect(ctx.store.snapshot.runs[id]!.nodes.a!.failureReason).toBe('native attempt failed');
});

it('legacy human command entry dispatches downstream without reissuing completed work',async()=>{
  const a=task('a'),b={...task('b'),dependsOn:['a']},gate={...task('gate'),type:'approval' as const,dependsOn:['b']};
  const old=base([a,b,gate]);delete old.supervisor;await seed(old);
  const result=await post(commands,cmd({kind:'set_node_status',nodeId:'a',status:'completed',reason:'其他任务已实现'}));
  expect(result.statusCode,result.body).toBe(200);
  await vi.waitFor(()=>expect(ctx.store.eventsForRun(id).some(e=>e.type==='node.started'&&e.nodeId==='b')).toBe(true));
  expect(ctx.store.eventsForRun(id).some(e=>e.type==='node.started'&&e.nodeId==='a')).toBe(false);
  expect(ctx.store.snapshot.runs[id]!.nodes.a?.delivery).toBeUndefined();
  expect(ctx.store.snapshot.runs[id]!.nodes.a?.verification).toBeUndefined();
  await vi.waitFor(()=>expect(ctx.store.snapshot.runs[id]!.nodes.b?.finishedAt).toBeDefined());
});

it('rejects incompatible supervised planning before creating a failed run', async () => {
  const before = Object.keys(ctx.store.snapshot.runs);
  const result = await post('/api/runs', {
    title: '本轮', goal: '验证', workspaceRoot: root, plannerAgentId: 'unregistered-pm', supervisorEnabled: true,
  });
  expect(result.statusCode, result.body).toBe(422);
  expect(result.json().error).toBe('unsupported_supervisor_planner');
  expect(Object.keys(ctx.store.snapshot.runs)).toEqual(before);
});

it.each([true,false,undefined])('applies the preview/start policy to explicit creation %s without changing legacy clients',async enabled=>{
  const nodes=[task('work'),{...task('check'),type:'review',files:[],deliverables:undefined,dependsOn:['work']},
    {...task('approve'),type:'approval',files:[],deliverables:undefined,dependsOn:['check']},{...task('merge'),type:'route',action:'merge',files:[],deliverables:undefined,dependsOn:['approve']}];
  const result=await post('/api/runs',{title:'本轮',goal:'验证',workspaceRoot:root,plannerAgentId:'opencode',...(enabled!==undefined&&{supervisorEnabled:enabled}),
    dag:{title:'任务',nodes:nodes.map(({attempts:_ignored,...rest})=>rest)}});
  expect(result.statusCode,result.body).toBe(201);
  const run=ctx.store.snapshot.runs[result.json().id]!;
  // Supplying the retired checkbox value cannot disable supervision. The
  // unmarked programmatic fixed-DAG import retains its old scheduling contract.
  expect(Boolean(run.supervisor)).toBe(enabled !== undefined);
  expect(Boolean(run.frozenAt)).toBe(enabled === undefined);
  if(enabled !== undefined){
    expect(run.planDraft?.revision).toBeTruthy();
    expect(ctx.store.eventsForRun(run.id).some(e=>e.type==='node.started')).toBe(false);
    const start=await post('/api/runs/'+run.id+'/plan-review/approve',{revision:run.planDraft!.revision});
    expect(start.statusCode,start.body).toBe(200);
    expect(ctx.store.snapshot.runs[run.id]?.frozenAt).toBeTruthy();
  }
  await post('/api/runs/'+run.id+'/pause',{});
});

it('never lets the PM enlarge approved file scope, override conflicted evidence or spend rescue twice',async()=>{
  const failed={...task('failed'),attempts:1,failureReason:'创建输出失败',startedAt:at,finishedAt:at};
  const run=base([failed,task('waiting')]);await seed(run);
  let evidence=false;
  const submit=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},busy:()=>false,paused:()=>false,
    retryEvidence:async()=>({allowed:evidence,blockReason:'待处置'}),schedule:()=>{}});
  const pm=(c:unknown,key='pm-1',v=1)=>submit(id,'pm',supervisorEnvelope.parse(cmd(c,key,v)));
  await expect(pm({kind:'amend',reason:'change',operations:[{kind:'update',nodeId:'waiting',patch:{files:['outside.txt']}}]})).rejects.toMatchObject({code:'user_scope_required'});
  const rescue={kind:'rescue',nodeId:'failed',reason:'可重试',instructions:'保留已确认验收'};
  await expect(pm(rescue)).rejects.toMatchObject({code:'rescue_blocked'});
  expect(ctx.store.snapshot.runs[id]?.supervisor?.rescueUsed).toEqual({});
  evidence=true;await pm(rescue);
  expect(ctx.store.snapshot.runs[id]?.nodes.failed?.description).toContain('保留已确认验收');
  expect(ctx.store.snapshot.runs[id]?.supervisor?.rescueUsed).toEqual({failed:true});
  await expect(pm(rescue,'pm-2',2)).rejects.toMatchObject({code:'rescue_exhausted'});
});
it('confirms the exact settled version only once, including a lost-response retry',async()=>{
  const run=base([{...task('done'),finishedAt:at}]);
  await seed(run);await ctx.store.emit(runSettlementEvent(run,at)!);
  const confirm=cmd({kind:'confirm',deliveryVersion:'1'});
  const response=await post(commands,confirm);
  expect(response.statusCode,response.body).toBe(200);
  expect(ctx.store.snapshot.runs[id]?.completedAt).toBeTruthy();
  expect((await post(commands,confirm)).json()).toEqual(response.json());
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='supervisor.command')).toHaveLength(1);
});

it('uses the selected HTTP PM for a synthetic task and fails closed after that profile changes destination',async()=>{
  const {createServer}=await import('node:http');
  const paths:string[]=[],pmInputs:string[]=[];
  const stub=createServer(async(req,res)=>{
    paths.push(req.url!);
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    pmInputs.push(JSON.parse(Buffer.concat(chunks).toString()).messages.map((m:{content:string})=>m.content).join(' '));
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify({
      message:'暂缓待核对',command:{kind:'hold',nodeIds:['work'],reason:'fixture'},
    })},finish_reason:'stop'}]}));
  });
  stub.listen(0,'127.0.0.1');await once(stub,'listening');
  try{
    const address=stub.address();if(!address||typeof address==='string')throw new Error('No loopback');
    const provider={label:'测试 PM',protocol:'openai',baseUrl:'http://127.0.0.1:'+address.port+'/fixture-a',model:'local-fixture',streaming:false};
    const saved=await post('/api/model-providers',provider);expect(saved.statusCode,saved.body).toBe(200);
    const agentId=saved.json()[0].id;
    const nodes=[task('work'),{...task('check'),type:'review' as const,files:[],deliverables:undefined,dependsOn:['work']},
      {...task('approve'),type:'approval' as const,files:[],deliverables:undefined,dependsOn:['check']},{...task('merge'),type:'route' as const,action:'merge' as const,files:[],deliverables:undefined,dependsOn:['approve']}];
    const created=await post('/api/runs',{title:'仅测试',goal:'虚构回归数据',workspaceRoot:root,plannerAgentId:agentId,supervisorEnabled:true,
      dag:{title:'虚构图',nodes:nodes.map(({attempts:_n,...rest})=>rest)}});
    expect(created.statusCode,created.body).toBe(201);
    const runId=created.json().id;
    // Freeze fixture facts without starting any real executor or networked CLI.
    await ctx.store.emit({type:'run.frozen',at,runId,nodes});
    const get=()=>ctx.app.inject('/api/runs/'+runId+'/supervisor');
    expect((await get()).json().adapterStatus).toBe('ready');
    expect((await post('/api/runs/'+runId+'/messages',{text:'请检查虚构任务。',nodeId:'work'})).statusCode).toBe(200);
    await vi.waitFor(()=>expect(ctx.store.snapshot.runs[runId]?.supervisor?.holds).toEqual({work:'fixture'}));
    expect(paths).toEqual(['/fixture-a/chat/completions']);
    expect(pmInputs[0]).toContain('"feedbackNodeId":"work"');
    expect(ctx.store.eventsForRun(runId).some(e=>e.type==='supervisor.command'&&e.receipt.actor==='pm')).toBe(true);
    expect((await ctx.app.inject('/api/runs/'+runId)).json().conversation).toContainEqual(expect.objectContaining({role:'user',text:'请检查虚构任务。',feedbackNodeId:'work'}));
    const activity=(await ctx.app.inject('/api/agents/activity?runId='+runId)).json();
    expect(activity.intervals).toContainEqual(expect.objectContaining({agentId,model:'local-fixture',role:'amend',status:'completed'}));
    expect((await post('/api/model-providers',{...provider,id:agentId,baseUrl:provider.baseUrl.replace('fixture-a','fixture-b')})).statusCode).toBe(200);
    expect((await get()).json().adapterStatus).toBe('degraded');
    expect((await post('/api/runs/'+runId+'/messages',{text:'另一个虚构测试'})).statusCode).toBe(200);
    await vi.waitFor(()=>expect(ctx.store.eventsForRun(runId).some(e=>e.type==='orchestrator.message'&&e.text.includes('暂不可用'))).toBe(true));
    expect(paths).toEqual(['/fixture-a/chat/completions']);
    expect((await post('/api/runs/'+runId+'/roles/product/messages',{text:'测试'})).statusCode).toBe(409);
  }finally{const closed=once(stub,'close');stub.close();stub.closeAllConnections();await closed;}
});


// The PM dialogue route, not the administrative command API. Loopback serves
// synthetic model replies: no provider credentials, repository data or CLI calls.
async function sortingDialogue(initialReply:string, algorithmPaths=['src/sorts.py','src/__init__.py','tests/test_sorts.py'],windowsGraph?:NodeFacts[],settled=false){
  const {createServer}=await import('node:http');
  let raw=initialReply;const prompts:string[]=[];
  const stub=createServer(async(req,res)=>{
    const data:Buffer[]=[];for await(const chunk of req)data.push(chunk);
    prompts.push(Buffer.concat(data).toString());
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
      choices:[{message:{content:raw},finish_reason:'stop'}]}));
  });
  stub.listen(0,'127.0.0.1');await once(stub,'listening');
  const addr=stub.address();if(!addr||typeof addr==='string')throw Error('loopback unavailable');
  const provider=(await post('/api/model-providers',{label:'fixture',protocol:'openai',
    baseUrl:'http://127.0.0.1:'+addr.port+'/fixture',model:'test',streaming:false})).json()[0].id;
  const algorithms={...task('impl-algorithms'),title:'实现冒泡、快速与归并排序',files:algorithmPaths,
    deliverables:algorithmPaths.map(path=>({path}))};
  const benchmark={...task('impl-benchmark'),title:'实现数据生成与可并行基准测试工具'};
  const integration={...task('impl-integration'),title:'集成入口和使用文档',dependsOn:[algorithms.id,benchmark.id]};
  const review={...task('review-quality'),type:'review' as const,files:[],deliverables:undefined,dependsOn:[integration.id]};
  const approve={...task('approve-human'),type:'approval' as const,files:[],deliverables:undefined,dependsOn:[review.id]};
  const merge={...task('route-merge'),type:'route' as const,action:'merge' as const,files:[],deliverables:undefined,dependsOn:[approve.id]};
  const nodes=windowsGraph??[algorithms,benchmark,integration,review,approve,merge];
  const created=await post('/api/runs',{title:'排序',goal:'测试排序',workspaceRoot:root,plannerAgentId:provider,
    requireDeliverables:true,supervisorEnabled:true,dag:{title:'排序',nodes:nodes.map(({attempts:_attempts,...n})=>n)}});
  expect(created.statusCode,created.body).toBe(201);
  const runId:string=created.json().id,url='/api/runs/'+runId;
  await ctx.store.emit({type:'run.frozen',at,runId,nodes:settled?nodes.map(n=>({...n,startedAt:at,finishedAt:at,...(n.type==='review'&&{verdict:'approved' as const})})):windowsGraph?nodes.map(n=>n.id==='impl-sorting'||n.id==='impl-benchmark'
    ? {...n,startedAt:at,finishedAt:at,attempts:1,everStarted:true,failureReason:'工作区准备失败'}:n):nodes.map(n=>n.id===algorithms.id?{...n,finishedAt:at,startedAt:at,attempts:1}:
    n.id===benchmark.id?{...n,startedAt:at,attempts:1}:n)});
  // Lifecycle receipts can arrive while the PM is still responding to the user.
  const messages=()=>ctx.store.eventsForRun(runId).filter(e=>e.type==='orchestrator.message'&&e.role==='orchestrator'&&!e.text.startsWith('流程监控 · '));
  const say=async(text:string)=>{
    const size=messages().length;const response=await post(url+'/messages',{text});expect(response.statusCode,response.body).toBe(200);
    await vi.waitFor(()=>expect(messages().length).toBeGreaterThan(size),{timeout:5000});
  };
  return {runId,url,prompts,say,state:()=>ctx.store.snapshot.runs[runId]!,reply:(s:string)=>{raw=s;},messages,
    close:async()=>{const closed=once(stub,'close');stub.close();stub.closeAllConnections();await closed;}};
}

it('requires confirmation of the exact PM-authored next version and preserves the old delivery and fresh approval chain',async()=>{
  const f=await sortingDialogue('{"message":"等待最终决定"}',undefined,undefined,true);
  try{
    const event=runSettlementEvent(f.state(),at);expect(event?.type).toBe('supervisor.delivery.ready');
    await ctx.store.emit(event!);await vi.waitFor(()=>expect(f.messages().length).toBe(1));
    const get=async()=>(await ctx.app.inject(f.url+'/supervisor')).json();
    const before=(await get()).deliveries;
    const next={id:'version-two',type:'implement',agentId:'opencode',title:'增加核验',description:'核对第二版',acceptance:['完成第二版数据核验'],files:['src/v2.py'],deliverables:[{path:'src/v2.py'}]};
    const direct=await post(f.url+'/supervisor/commands',cmd({kind:'extend',deliveryVersion:'1',reason:'自行追加',nodes:[next]}));
    expect(direct.json().error).toBe('pm_dialogue_only');
    f.reply(JSON.stringify({message:'建议追加核验',command:{kind:'amend',reason:'用户要求',operations:[{kind:'add',node:next}]}}));
    await f.say('希望下一版增加核验');
    const p=(await get()).pendingAmendment;
    expect(p,JSON.stringify(f.messages().slice(-1))).toMatchObject({deliveryVersion:'1',expectedGraphVersion:1,command:{operations:[{node:{id:'version-two'}}]}});
    expect(f.state().nodes['version-two']).toBeUndefined();
    const confirm=f.url+'/supervisor/proposals/'+p.proposalId+'/confirm';
    expect((await post(confirm,{expectedGraphVersion:2})).statusCode).toBe(409);
    expect((await post(confirm,{expectedGraphVersion:1,nodes:[next]})).statusCode).toBe(400);
    expect((await post(confirm,{expectedGraphVersion:1})).json()).toMatchObject({ok:true,kind:'extend',actor:'user',deliveryVersion:'2'});
    expect((await get()).deliveries).toEqual(before);
    expect(f.state().nodes['delivery-v2-approval']?.dependsOn).toEqual(['delivery-v2-review']);
    expect(f.state().nodes['delivery-v2-merge']?.dependsOn).toEqual(['delivery-v2-approval']);
    await post(f.url+'/pause',{});
  }finally{await f.close();}
});

it('does not fabricate edits from invalid PM output; a subsequently validated PM command applies once',async()=>{
  const fixture=await sortingDialogue('{"message":"我已经改了","command":{"type":"add_node"}}');
  try{
    const ask='改一下，新加一个节点，搞一下选择排序'; await fixture.say(ask);
    expect(fixture.state().supervisor?.graphVersion).toBe(1);
    expect(fixture.state().supervisor?.receipts).toHaveLength(0);
    fixture.reply(JSON.stringify({message:'新增排序',command:{kind:'amend',reason:'实现用户意见',operations:[
      {kind:'add',node:{id:'pm-select',type:'implement',title:'实现选择排序',description:'补齐原有排序 API 并保留兼容测试',acceptance:['空数组和重复值均通过'],agentId:'opencode',dependsOn:['impl-algorithms'],files:[]}},
      {kind:'update',nodeId:'impl-integration',patch:{dependsOn:['impl-algorithms','impl-benchmark','pm-select']}}
    ]}}));
    await fixture.say(ask);
    const run=fixture.state(),added=Object.values(run.nodes).filter(n=>n.title==='选择排序');
    expect(added).toHaveLength(1); const n=added[0]!;
    expect(n).toMatchObject({type:'implement',description:'补齐原有排序 API 并保留兼容测试',acceptance:['空数组和重复值均通过'],files:run.nodes['impl-algorithms']!.files,
      dependsOn:['impl-algorithms'],deliverables:[{path:'src/sorts.py'}]});
    expect(run.nodes['impl-integration']!.dependsOn).toEqual(['impl-algorithms','impl-benchmark',n.id]);
    expect(run.nodes['impl-benchmark']!.startedAt).toBe(at);
    expect(run.supervisor?.receipts.filter(r=>r.kind==='amend')).toHaveLength(1);
    expect(fixture.prompts[0]).toContain('src/sorts.py');
    expect(fixture.prompts[1]).toContain('command.kind');
    expect(JSON.stringify(fixture.messages())).not.toContain('我已经改了');
    await fixture.say(ask);
    expect(Object.values(fixture.state().nodes).filter(n=>n.title==='选择排序')).toHaveLength(1);
    expect(fixture.state().supervisor?.receipts.filter(r=>r.kind==='amend')).toHaveLength(1);
  }finally{await fixture.close();}
});

it('stages exact out-of-scope commands on user dialogue; only the matching user click can authorize the displayed proposal',async()=>{
  const raw=JSON.stringify({message:'已把节点加入',command:{kind:'amend',reason:'补算法',operations:[
    {kind:'add',node:{id:'requested-sort',type:'implement',title:'实现选择排序',agentId:'opencode',
      acceptance:['排序结果符合合同'],dependsOn:['impl-algorithms'],files:['src/select.py'],deliverables:[{path:'src/select.py'}]}},
    {kind:'update',nodeId:'impl-integration',patch:{dependsOn:['impl-algorithms','impl-benchmark','requested-sort']}},
  ]}});
  // Separate pre-existing modules: do not silently choose one to rewrite.
  const fixture=await sortingDialogue(raw,['src/bubble.py','src/quick.py','src/merge.py']);try{
    await fixture.say('新增一个节点，实现选择排序');
    expect(fixture.state().supervisor?.graphVersion).toBe(1);
    const view=async()=>(await ctx.app.inject(fixture.url+'/supervisor')).json();
    const p=(await view()).pendingAmendment;
    expect(p).toMatchObject({expectedGraphVersion:1,command:{operations:[{node:{files:['src/select.py']}},{nodeId:'impl-integration'}]}});
    expect(JSON.stringify(fixture.messages())).not.toContain('已把节点加入');
    const confirm=(proposal:string,expectedGraphVersion:number,extra={})=>post(fixture.url+'/supervisor/proposals/'+proposal+'/confirm',{expectedGraphVersion,...extra});
    expect((await confirm(p.proposalId,2)).statusCode).toBe(409);
    expect((await confirm(p.proposalId,1,{command:p.command})).statusCode).toBe(400);
    await fixture.say('新增一个节点，实现选择排序');
    const newer=(await view()).pendingAmendment;expect(newer.proposalId).not.toBe(p.proposalId);
    expect((await confirm(p.proposalId,1)).statusCode).toBe(409);
    expect(fixture.state().nodes['requested-sort']).toBeUndefined();
    expect((await confirm(newer.proposalId,1)).json()).toMatchObject({ok:true,actor:'user',graphVersion:2});
    expect(fixture.state().nodes['requested-sort']?.files).toEqual(['src/select.py']);
    expect((await view()).pendingAmendment).toBeUndefined();
    expect((await confirm(newer.proposalId,1)).statusCode).toBe(409);
  }finally{await fixture.close();}
});

it('does not manufacture a grant from vague, quoted, conditional or ambiguous dialogue',async()=>{
  const {explicitAddTitle,prepareRequestedAmendment}=await import('../src/supervisor-requested-add.js');
  for(const no of ['你倒是改啊。','不要新增一个节点，实现选择排序','如果新增一个节点，实现选择排序？',
    '新增一个节点，实现选择排序，然后删除测试','请解释“新增一个节点，实现选择排序”'])expect(explicitAddTitle(no)).toBeUndefined();
  const source={...task('sort'),title:'实现归并排序',files:['src/sort.py'],deliverables:[{path:'src/sort.py'}]};
  const child={...task('integrate'),dependsOn:['sort']},run=base([source,child]);
  const {parseSupervisorProposal}=await import('../src/supervisor-turn.js');
  const cmd=parseSupervisorProposal(JSON.stringify({message:'提出新任务',command:{kind:'amend',reason:'新增',operations:[
    {kind:'add',node:{id:'new-sort',type:'implement',agentId:'opencode',dependsOn:['sort'],title:'选择排序'}}]}}))?.command;
  if(cmd?.kind!=='amend')throw Error('malformed fixture');
  const ok=prepareRequestedAmendment(run,'选择排序',cmd);
  expect(()=>prepareRequestedAmendment(run,'选择排序',{...ok,operations:[...ok.operations,
    {kind:'update',nodeId:'integrate',patch:{description:'另外做一件事'}}]})).toThrow('请求以外');
  const op=ok.operations[0]!; if(op.kind!=='add')throw Error('unexpected fixture');
  expect(()=>prepareRequestedAmendment(run,'选择排序',{...ok,operations:[{...op,node:{...op.node,
    deliverables:[{path:'src/sort.py',kind:'remove'}]}}]})).toThrow('删除');
});


// Only the eight public graph titles, scopes and failure states come from the
// Windows smoke. No raw proposal was retained: the loopback reply below is a
// synthetic example of the same host refusal, not alleged model output.
function windowsSortingGraph() {
  const node=(id:string,title:string,type:NodeFacts['type'],dependsOn:string[],files:string[]):NodeFacts=>({
    ...task(id),title,type,dependsOn,files,deliverables:type==='implement'?files.map(path=>({path})):undefined,
  });
  const sorts=['sorting_algorithms.py','test_sorting_algorithms.py'],bench=['benchmark_tool.py','test_benchmark_tool.py'];
  return [
    node('impl-sorting','实现三种排序算法与单元测试','implement',[],sorts),
    node('impl-benchmark','实现独立基准工具与单元测试','implement',[],bench),
    node('integrate-benchmark','集成排序与基准工具并生成实测 JSON','implement',['impl-sorting','impl-benchmark'],['results/benchmark_results.json','test_integration.py']),
    node('review-functional','首轮审查：算法正确性、工具契约与实测结果','review',['integrate-benchmark'],[]),
    node('impl-hardening','处理审查意见并补充端到端验收','implement',['review-functional'],[...sorts,...bench]),
    node('review-final','第二轮审查：复核修复与完整验收','review',['impl-hardening'],[]),
    node('approve-release','人工审批代码、测试与实测结果','approval',['review-final'],[]),
    {...node('release','合并交付并发布测试工程','route',['approve-release'],[]),action:'merge' as const},
  ];
}

it('retains all eight Windows graph nodes when the PM suggestion mismatches the user request',async()=>{
  const graph=windowsSortingGraph();
  const fixture=await sortingDialogue(JSON.stringify({message:'已完成',command:{kind:'amend',reason:'请求新增任务',operations:[
    {kind:'add',node:{id:'model-task',type:'implement',title:'执行选择排序算法及扩展',agentId:'opencode',files:['extra.py']}},
  ]}}),undefined,graph);
  try{
    const before=structuredClone(fixture.state().nodes);
    await fixture.say('改一下，新加一个节点，搞一下选择排序。');
    const run=fixture.state();
    expect(run.nodes).toEqual(before);expect(run.supervisor?.graphVersion).toBe(1);
    expect(run.supervisor?.receipts).toHaveLength(0);expect(run.nodes['model-task']).toBeUndefined();
    expect(fixture.messages().at(-1)).toMatchObject({type:'orchestrator.message',role:'orchestrator',text:expect.stringContaining('未修改任务图')});
  }finally{await fixture.close();}
});

it('does not infer a donor for a PM-authored task without an explicit dependency',async()=>{
  const {prepareRequestedAmendment}=await import('../src/supervisor-requested-add.js');
  const {parseSupervisorProposal}=await import('../src/supervisor-turn.js');
  const g=windowsSortingGraph(),run=base(g);
  const command=parseSupervisorProposal(JSON.stringify({message:'建议',command:{kind:'amend',reason:'新节点',operations:[
    {kind:'add',node:{id:'fresh',type:'implement',title:'选择排序',agentId:'opencode',dependsOn:[]}}]}}))?.command;
  if(command?.kind!=='amend')throw Error('malformed fixture');
  expect(prepareRequestedAmendment(run,'选择排序',command).operations[0]).toMatchObject({kind:'add',node:{files:[],dependsOn:[]}});
  expect(()=>prepareRequestedAmendment(base([...g,{...task('previous'),title:'实现选择排序'}]),'选择排序',command)).toThrow('同名');
});

it('summarizes failed tools once in the monitor receipt, scoped to the latest node attempt',async()=>{
  await seed(base([task('a'),task('b')]));
  const start=(nodeId:string)=>ctx.store.emit({type:'node.started',runId:id,nodeId,at});
  const fail=(nodeId:string,toolName:string,toolCallId?:string)=>ctx.store.emit({
    type:'agent.output',runId:id,nodeId,at,agentId:'opencode',kind:'tool',chunk:'PRIVATE',
    toolName,toolCallId,toolPhase:'tool_failed',
  });
  await start('a');
  await fail('a','patch');
  await start('a');
  await start('b');
  await fail('b','read');
  await fail('a','webfetch','same');
  await fail('a','webfetch','same');
  for(let n=0;n<4;n++)await fail('a','webfetch');
  await fail('a','PRIVATE command');
  await ctx.store.emit({type:'node.completed',runId:id,nodeId:'a',at});
  const detail=(await ctx.app.inject({url:'/api/runs/'+id})).json();
  const row=detail.flowMonitor.entries.findLast((e:{nodeId?:string})=>e.nodeId==='a');
  expect(row.label).toBe('已完成');
  expect(row.detail).toContain('期间有工具失败记录');
  expect(row.detail).toContain('webfetch ×5');
  expect(row.detail).not.toMatch(/PRIVATE|patch ×|read ×/);

});
it('allows a partial delivery repair only after evidence verification and charges one rescue', async()=>{
  const node:NodeFacts={...task('import'),startedAt:at,finishedAt:at,
    failureReason:'节点产物保存失败：未找到已写入的交付文件。env.txt',
    deliverables:[{path:'import.txt'},{path:'env.txt'}],
    dispatch:{at,trigger:'automatic',agentId:'opencode',agentLabel:'OpenCode',policy:'accept-edits',modelSource:'profile',resumed:false},
    recovery:{storage:'evidence',revision:'rev',files:[{path:'import.txt',bytes:20}],fileCount:1,removed:[]}};
  await seed(base([node]));
  let verified=false;
  const submit=supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},busy:()=>false,paused:()=>false,
    retryEvidence:async()=>({allowed:verified}),schedule:()=>{}});
  const retry=()=>submit(id,'pm',supervisorEnvelope.parse(cmd({kind:'rescue',nodeId:'import',reason:'修正输出目录'})));
  await expect(retry()).rejects.toMatchObject({code:'rescue_blocked'});
  expect(ctx.store.snapshot.runs[id]?.nodes.import?.recovery).toEqual(node.recovery);
  verified=true;
  await retry();
  expect(ctx.store.snapshot.runs[id]?.supervisor?.rescueUsed).toEqual({import:true});
  expect(ctx.store.snapshot.runs[id]?.nodes.import?.attempts).toBe(1);
  expect(ctx.store.snapshot.runs[id]?.nodes.import?.failureReason).toBeUndefined();
});

it('recovers a handed-off review from its own public call without approving or recounting it',async()=>{
  const commit='b'.repeat(40), verifiedInputs=[{nodeId:'work',commit}];
  await seed(base([{...task('work'),finishedAt:at,publishedCommit:commit},
    {...task('review'),type:'review',dependsOn:['work'],startedAt:at}]));
  const common={runId:id,nodeId:'review',at};
  await ctx.store.emit({...common,type:'agent.output',agentId:'opencode',kind:'text',callId:'r1',
    chunk:'ISSUES: {"issues":[{"nodeId":"work","reason":"startup"}]}\nBLACKBOARD: summary\nVERDICT: CHANGES_REQUESTED'});
  await ctx.store.emit({...common,type:'review.verdict',callId:'r1',verdict:'changes_requested',rework:{}});
  await ctx.store.emit({...common,type:'review.escalated',record:{id:'pending-fix',runId:id,nodeId:'review',requestedAt:at,status:'pending',reworkOnly:true,verifiedInputs,handedOffTo:'下一节点'}});
  const route='/api/runs/'+id+'/nodes/review/approval', body={decision:'review_rework',expectedApprovalId:'pending-fix'};
  expect((await post(route,{...body,expectedApprovalId:'old'})).statusCode).toBe(409);
  const response=await post(route,body);
  expect(response.statusCode,response.body).toBe(200);
  expect(response.json().targets).toEqual(['work']);
  expect(ctx.store.snapshot.approvals.find(a=>a.id==='pending-fix')?.status).toBe('superseded');
  expect(ctx.store.snapshot.runs[id]?.nodes.review?.attempts).toBe(1);
  expect((await post(route,body)).statusCode).not.toBe(200);
});
