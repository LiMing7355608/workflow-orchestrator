import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { type AgentRunner } from '@orchestrator/core';
const dag={title:'计算器验收',nodes:[
 {id:'calculate',type:'implement',title:'提交计算结果',agentId:'codex',files:['result.json'],deliverables:[{path:'result.json'}],acceptance:['示例结果满足冻结的字段契约']},
 {id:'review',type:'review',title:'复核',acceptance:['复核交付版本'],agentId:'codex',dependsOn:['calculate']},
 {id:'approval',type:'approval',title:'人工放行',executor:'owner',dependsOn:['review']},
 {id:'merge',type:'route',title:'交付',action:'merge',dependsOn:['approval']}
]};
const policy={artifactGate:'nonempty-files-v1',artifactExpectation:{nodeId:'calculate',path:'result.json',field:'result',equals:220}};
let root:string,ctx:AppContext|undefined;
afterEach(async()=>{await ctx?.app.close();ctx=undefined;if(root)await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});vi.unstubAllEnvs();});
it('real Git + HTTP: a nonempty wrong answer and producer self-approval cannot release; corrected revision passes and survives replay',async()=>{
  root=await mkdtemp(join(tmpdir(),'wf-acceptance-'));
  const cwd=join(root,'project'),logPath=join(root,'journal.jsonl');
  execFileSync('git',['init','-q',cwd],{windowsHide:true});
  await writeFile(join(cwd,'README.md'),'baseline');
  execFileSync('git',['-C',cwd,'add','README.md'],{windowsHide:true});
  execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','base'],{windowsHide:true});
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',undefined);
  let n=200.1;
  const runner:AgentRunner={async run(req,chunk){
    if(req.nodeId==='calculate')await writeFile(join(req.cwd,'result.json'),JSON.stringify({result:n}));
    const output=JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'msg',text:'VERDICT: APPROVED'}});
    chunk(output+'\n');return {ok:true,exitCode:0,output};
  }};
  ctx=await buildApp({logPath,runner,logger:false});
  const post=(url:string,payload:object={})=>ctx!.app.inject({method:'POST',url,payload});
  const body={title:'字段验收样例',goal:'把固定测试样例的输出写入 result.json',workspaceRoot:cwd,dag,...policy};
  expect((await post('/api/runs',{...body,artifactExpectation:{...policy.artifactExpectation,nodeId:'not-a-task'}})).json().error).toBe('invalid_artifact_expectation');
  const created=await post('/api/runs',body);
  expect(created.statusCode,created.body).toBe(201);
  const url='/api/runs/'+created.json().id;
  const view=async()=>(await ctx!.app.inject(url)).json();
  const impl=async()=>(await view()).nodes.find((v:{id:string})=>v.id==='calculate');
  await vi.waitFor(async()=>expect((await impl()).status).toBe('failed'),{timeout:12000,interval:60});
  const first=(await impl()).verification;
  expect(first).toMatchObject({status:'failed',checks:[{path:'result.json',status:'passed'},{field:'result',actual:200.1,expected:220,status:'failed'}]});
  expect(first.commit).toMatch(/^[0-9a-f]{40,64}$/);expect(first.revision).toBeTruthy();
  const diffUrl=url+'/nodes/calculate/artifact';
  const firstDiff=(await ctx!.app.inject(diffUrl)).json();
  expect(firstDiff).toMatchObject({scope:'rejected-candidate',comparison:{commit:first.commit}});
  expect(firstDiff.diff).toContain('+{"result":200.1}');
  for(const id of ['review','approval','merge']){
    const denied=await post(url+'/nodes/'+id+'/run');expect(denied.statusCode).toBe(409);expect(denied.json().error).toBe(id==='merge'?'merge_dependencies_pending':'upstream_not_verified');
  }
  expect((await post(url+'/nodes/approval/approval',{expectedApprovalId:'no-pending-request',decision:'approve'})).statusCode).toBe(409);
  expect((await view()).status).not.toBe('completed');
  n=220;
  const preview=async()=>(await ctx!.app.inject(url+'/nodes/calculate/retry-preview')).json();
  await vi.waitFor(async()=>expect((await preview()).allowed).toBe(true),{timeout:5000});
  const p=await preview();
  expect(p.nodes.map((n:{effect:string})=>n.effect)).toEqual(['retry','wait','wait','wait']);
  expect((await post(url+'/retry-failed',{nodeId:'calculate',previewToken:'0'.repeat(64)})).json().error).toBe('retry_preview_stale');
  expect((await impl()).verification).toEqual(first);
  const retried=await post(url+'/retry-failed',{nodeId:'calculate',previewToken:p.token});
  expect(retried.statusCode,retried.body).toBe(200);
  expect((await post(url+'/retry-failed',{nodeId:'calculate',previewToken:p.token})).json().error).toBe('retry_preview_stale');
  const passed=await impl();expect(passed.verification).toMatchObject({status:'passed',commit:passed.publishedCommit,revision:passed.delivery.revision,checks:[{status:'passed'},{field:'result',actual:220,expected:220,status:'passed'}]});
  expect(passed.verification.commit).not.toBe(first.commit);expect(passed.verification.revision).not.toBe(first.revision);
  const fixedDiff=(await ctx!.app.inject(diffUrl)).json();
  expect(fixedDiff).toMatchObject({scope:'published',comparison:{commit:passed.publishedCommit}});
  expect(fixedDiff.diff).toContain('+{"result":220}');
  expect(fixedDiff.diff).not.toContain('200.1');
  expect((await post(url+'/nodes/calculate/run')).json().error).toBe('reset_required');
  const review=await post(url+'/nodes/review/run');expect(review.statusCode,review.body).toBe(200);
  expect((await view()).nodes.find((v:{id:string})=>v.id==='review').status).toBe('completed');
  console.log('GATE_CONTROL_PAIR',JSON.stringify({wrong:first,right:passed.verification}));
  await ctx.app.close();ctx=await buildApp({logPath,runner,logger:false});
  expect((await impl()).verification).toEqual(passed.verification);
  expect((await view()).artifactExpectation).toEqual(policy.artifactExpectation);
  const accepted=await post(url+'/nodes/approval/run');
  expect(accepted.statusCode,accepted.body).toBe(200);
  const promote=await post(url+'/nodes/approval/approval',{expectedApprovalId:(await view()).pendingApprovals[0].id,decision:'approve',actor:'owner'});
  expect(promote.statusCode,promote.body).toBe(200);
  // Replayed runs remain paused until the operator explicitly resumes the scheduler.
  if((await view()).status==='paused'){
    const resumed=await post(url+'/resume');
    expect(resumed.statusCode,resumed.body).toBe(200);
  }
  await vi.waitFor(async()=>expect((await view()).status).toBe('completed'),{timeout:12000,interval:70});
  const integrated=(await view()).nodes.find((v:{id:string})=>v.id==='merge');
  const contract=(await ctx.app.inject(url+'/release-contract?revision='+integrated.delivery.revision)).json();
  expect(contract).toMatchObject({status:'passed',commit:integrated.delivery.archive.commit,digest:integrated.delivery.archive.digest,
    revision:integrated.delivery.revision,checks:[{field:'result',expected:220,actual:220,status:'passed',blocking:true}],
    evidence:{revision:integrated.delivery.revision,commit:integrated.delivery.archive.commit,
      archiveSha256:integrated.delivery.archive.digest,rulesSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
      checkedAt:expect.any(String),scope:'archive-json',behavior:'not-executed',humanApproval:'unchanged'}});
  expect(contract.evidence).not.toHaveProperty('text');
  expect(contract.evidence).not.toHaveProperty('cases');
  expect((await ctx.app.inject(url+'/release-contract?revision=stale')).statusCode).toBe(409);
  const child=await post('/api/runs',{iterateFrom:created.json().id,title:'V2 验收继承',goal:'整理不影响现有验收的说明。'});
  expect(child.statusCode,child.body).toBe(201);
  expect(child.json()).toMatchObject({...policy,iteration:{parentRunId:created.json().id,generation:2}});
  expect(child.json().goal).toContain('上一版已冻结的回归验收');
},45000);

it('checks frozen cards against the committed JSON with a blocking and an advisory result',async()=>{
  root=await mkdtemp(join(tmpdir(),'wf-acceptance-cards-'));
  const cwd=join(root,'project'),logPath=join(root,'journal.jsonl');
  execFileSync('git',['init','-q',cwd],{windowsHide:true});
  await writeFile(join(cwd,'README.md'),'baseline');
  execFileSync('git',['-C',cwd,'add','README.md'],{windowsHide:true});
  execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','base'],{windowsHide:true});
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',undefined);
  let result=200.1;
  const runner:AgentRunner={async run(req,chunk){
    if(req.nodeId==='calculate')await writeFile(join(req.cwd,'result.json'),JSON.stringify({result,error:'WRONG',cart:{amounts:[100,120],items:[{qty:1},{qty:1}]}}));
    const output=JSON.stringify({type:'item.completed',item:{type:'agent_message',id:'msg',text:'VERDICT: APPROVED'}});
    chunk(output+'\n');return {ok:true,exitCode:0,output};
  }};
  ctx=await buildApp({logPath,runner,logger:false});
  const post=(url:string,payload:object={})=>ctx!.app.inject({method:'POST',url,payload});
  const cases=[
    {scenario:'200 + 10%',path:'result.json',field:'result',equals:220,blocking:true},
    {scenario:'合计',path:'result.json',field:'/cart/amounts',check:'sum',equals:220,blocking:true},
    {scenario:'件数',path:'result.json',field:'/cart/items',check:'count',equals:2,blocking:true},
    {scenario:'首项',path:'result.json',field:'/cart/items/0/qty',check:'pointer',equals:1,blocking:true},
    {scenario:'除以零',path:'result.json',field:'error',equals:'DIVIDE_BY_ZERO',blocking:false},
  ];
  const request={title:'验收卡回归',goal:'输出两项用例的 JSON',workspaceRoot:cwd,dag,acceptanceCases:cases};
  expect((await post('/api/runs',{...request,acceptanceCases:[cases[0],cases[0]]})).statusCode).toBe(422);
  expect((await post('/api/runs',{...request,acceptanceCases:[{...cases[0],path:'not-declared.json'}]})).statusCode).toBe(422);
  const created=await post('/api/runs',request);
  expect(created.statusCode,created.body).toBe(201);
  expect(created.json()).toMatchObject({acceptanceCases:cases,artifactGate:'nonempty-files-v1'});
  const url='/api/runs/'+created.json().id;
  const impl=async()=>(await ctx!.app.inject(url)).json().nodes.find((v:{id:string})=>v.id==='calculate');
  await vi.waitFor(async()=>expect((await impl()).verification?.status).toBe('failed'),{timeout:12000,interval:60});
  expect((await impl()).verification.checks).toEqual(expect.arrayContaining([
    expect.objectContaining({field:'result',status:'failed',actual:200.1,expected:220,blocking:true}),
    expect.objectContaining({field:'error',status:'failed',actual:'WRONG',expected:'DIVIDE_BY_ZERO',blocking:false}),
  ]));
  result=220;
  const preview=async()=>(await ctx!.app.inject(url+'/nodes/calculate/retry-preview')).json();
  await vi.waitFor(async()=>expect((await preview()).allowed).toBe(true),{timeout:5000});
  const retried=await post(url+'/retry-failed',{nodeId:'calculate',previewToken:(await preview()).token});
  expect(retried.statusCode,retried.body).toBe(200);
  const saved=await impl();
  expect(saved).toMatchObject({status:'completed',verification:{status:'passed',checks:expect.arrayContaining([
    expect.objectContaining({field:'result',actual:220,status:'passed',blocking:true}),
    expect.objectContaining({check:'sum',actual:220,status:'passed'}),
    expect.objectContaining({check:'count',actual:2,status:'passed'}),
    expect.objectContaining({check:'pointer',actual:1,status:'passed'}),
    expect.objectContaining({field:'error',status:'failed',blocking:false}),
  ])}});
  const review=await post(url+'/nodes/review/run');
  expect(review.statusCode,review.body).toBe(200);
},30000);