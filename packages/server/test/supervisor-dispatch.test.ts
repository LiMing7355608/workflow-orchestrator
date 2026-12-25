import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newSupervisorFacts,type NodeFacts,type RunFacts} from '@orchestrator/core';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {buildApp,type AppContext} from '../src/app.js';
import {supervisorCommands,supervisorEnvelope} from '../src/supervisor-commands.js';
import {buildSupervisorContext,parseSupervisorProposal} from '../src/supervisor-turn.js';

const at='2026-12-01T00:00:00.000Z';
const id='run-dispatch-test';
const task=(id:string):NodeFacts=>({id,type:'implement',title:id,description:id,agentId:'opencode',dependsOn:[],files:[id+'.txt'],
  deliverables:[{path:id+'.txt'}],acceptance:['已生成文件'],attempts:0,maxAttempts:3});
const base=(nodes:NodeFacts[]):RunFacts=>({id,title:'启动回归',goal:'验证启动命令',summary:'',stage:'execute',workspaceRoot:root,createdAt:at,frozenAt:at,specVersion:'v1',
  plannerAgentId:'opencode',reviewAgentId:'opencode',supervisor:newSupervisorFacts(),nodeOrder:nodes.map(n=>n.id),nodes:Object.fromEntries(nodes.map(n=>[n.id,n]))});
let ctx:AppContext,root:string;
beforeEach(async()=>{
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');
  root=await mkdtemp(join(tmpdir(),'dispatch-api-'));
  vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'work')); vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  ctx=await buildApp({logPath:join(root,'logs','events.jsonl'),logger:false});
});
afterEach(async()=>{await ctx.app.close();vi.unstubAllEnvs();await rm(root,{force:true,recursive:true,maxRetries:5,retryDelay:40});});
type Deps=Parameters<typeof supervisorCommands>[0];
const service=(overrides:Partial<Deps>={})=>supervisorCommands({store:ctx.store,now:()=>at,catalog:ctx.getCatalog,acquire:async()=>()=>{},
  busy:()=>false,paused:()=>false,retryEvidence:async()=>({allowed:false}),schedule:()=>{},...overrides});
const envelope=(command:unknown,requestId='pm:1',expectedGraphVersion=1)=>supervisorEnvelope.parse({command,requestId,expectedGraphVersion});
const seed=async(run:RunFacts)=>ctx.store.emit({type:'run.created',at,runId:id,run});

it('publishes a start request for one ready node and leaves the task graph alone', async () => {
  await seed(base([task('a')]));
  const started:string[]=[];
  const receipt=await service({dispatch:(_runId,nodeId)=>{started.push(nodeId);}})(id,'pm',
    envelope({kind:'dispatch_node',nodeId:'a',reason:'用户要求执行'}));
  expect(receipt).toMatchObject({kind:'dispatch_node',nodeIds:['a'],actor:'pm'});
  // 启动不改任务图：图版本保持原值，回执不会把待确认的提案顶掉。
  expect(receipt.graphVersion).toBe(1);
  expect(ctx.store.snapshot.runs[id]?.supervisor?.graphVersion).toBe(1);
  expect(ctx.store.snapshot.runs[id]?.supervisor?.receipts.at(-1)).toMatchObject({kind:'dispatch_node',nodeIds:['a']});
  expect(started).toEqual(['a']);
});

it('refuses a start request that does not name one ready work node', async () => {
  await seed(base([task('a'),{...task('b'),dependsOn:['a']}]));
  const started:string[]=[];
  const pm=service({dispatch:(_runId,nodeId)=>{started.push(nodeId);}});
  await expect(pm(id,'pm',envelope({kind:'dispatch_node',nodeId:'b',reason:'启动'},'pm:1'))).rejects.toMatchObject({code:'node_not_ready'});
  await expect(pm(id,'pm',envelope({kind:'dispatch_node',nodeId:'missing',reason:'启动'},'pm:2'))).rejects.toMatchObject({code:'unknown_node'});
  await expect(pm(id,'pm',envelope({kind:'dispatch_node',nodeId:'a',reason:'启动'},'pm:3'))).resolves.toMatchObject({kind:'dispatch_node'});
  expect(started).toEqual(['a']);
});

it('refuses a held or gated target and never starts it', async () => {
  const held=base([task('a'),{...task('gate'),type:'approval'}]);
  held.supervisor!.holds.a='编辑中';
  await seed(held);
  const started:string[]=[];
  const pm=service({dispatch:(_runId,nodeId)=>{started.push(nodeId);}});
  // 暂缓中的任务不能被编排器启动。
  await expect(pm(id,'pm',envelope({kind:'dispatch_node',nodeId:'a',reason:'启动'},'pm:1'))).rejects.toMatchObject({code:'node_not_dispatchable'});
  // 审批不是可派发的工作任务。
  await expect(pm(id,'pm',envelope({kind:'dispatch_node',nodeId:'gate',reason:'启动'},'pm:2'))).rejects.toMatchObject({code:'node_not_dispatchable'});
  expect(started).toEqual([]);
});

it('refuses to start a node that is already running', async () => {
  await seed(base([task('a')]));
  const started:string[]=[];
  await expect(service({busy:()=>true,dispatch:(_runId,nodeId)=>{started.push(nodeId);}})(id,'pm',
    envelope({kind:'dispatch_node',nodeId:'a',reason:'启动'},'pm:1'))).rejects.toMatchObject({code:'node_running'});
  expect(started).toEqual([]);
});

it('refuses to start a node whose declared scope collides with a running node', async () => {
  const running={...task('busy'),files:['shared.txt'],deliverables:[{path:'shared.txt'}],startedAt:at};
  const target={...task('next'),files:['shared.txt'],deliverables:[{path:'shared.txt'}]};
  await seed(base([running,target]));
  const started:string[]=[];
  await expect(service({dispatch:(_runId,nodeId)=>{started.push(nodeId);}})(id,'pm',
    envelope({kind:'dispatch_node',nodeId:'next',reason:'启动'},'pm:1'))).rejects.toMatchObject({code:'write_scope_busy'});
  expect(started).toEqual([]);
});

it('lets the PM publish a start request and tells it which nodes may be started', () => {
  expect(parseSupervisorProposal(JSON.stringify({message:'开始执行',action:{kind:'dispatch_node',nodeId:'a',reason:'用户要求执行'}})))
    .toMatchObject({action:{kind:'dispatch_node',nodeId:'a'}});
  expect(parseSupervisorProposal(JSON.stringify({message:'ok',action:{kind:'dispatch_node',nodeId:'a',reason:'r'},
    command:{kind:'hold',nodeIds:['a'],reason:'h'}}))).toBeUndefined();
  const context=buildSupervisorContext(base([task('a'),{...task('b'),dependsOn:['a']}]),[],[]);
  const facts=JSON.parse(context.document) as {availableActions:string[];dispatchTargets:{nodeId:string}[]};
  expect(facts.availableActions).toContain('dispatch_node');
  expect(facts.dispatchTargets.map(item=>item.nodeId)).toEqual(['a']);
});
