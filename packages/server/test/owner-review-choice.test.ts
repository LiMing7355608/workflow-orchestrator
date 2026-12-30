import {it,expect,vi} from 'vitest';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {mkdtemp,writeFile,rm,lstat,readFile} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {buildApp} from '../src/app.js';
import {createHash} from 'node:crypto';
import {newSupervisorFacts,parseReviewIssues,type OrchestratorEvent,type NodeFacts,type RunFacts,type ReviewDecisionReceipt} from '@orchestrator/core';
vi.mock('../src/probe.js',async original=>({...await original<typeof import('../src/probe.js')>(),probeCatalog:async()=>[]}));
const at='2026-12-30T00:00:00.000Z',exec=promisify(execFile);
it.each(['waive','rerun','recheck','stale','no-pm','scope','no-content','archive-altered'] as const)('owner gate, group %s',{timeout:25000},async(mode)=>{
 const tmp=await mkdtemp(join(tmpdir(),'owner-review-fixture-')),repo=join(tmp,'repo');const {mkdir}=await import('node:fs/promises');await mkdir(repo);
 const git=async(...args:string[])=>(await exec('git',args,{cwd:repo,windowsHide:true,env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(tmp,'not-a-config')}})).stdout.trim();
 vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('WORKFLOW_DATA_DIR',join(tmp,'data'));vi.stubEnv('AGENT_ARTIFACT_DIR',join(tmp,'artifacts'));vi.stubEnv('AGENT_WORKTREE_DIR',join(tmp,'work'));
 let calls=0;const open=()=>buildApp({logPath:join(tmp,'host','events.jsonl'),logger:false,catalog:[],runner:{run:async()=>{calls++;return {ok:false,cancelled:true,exitCode:null,output:''};}}});
 let ctx=await open();try{
  await git('init','-q');await writeFile(join(repo,'data.txt'),'frozen');await writeFile(join(repo,'other.txt'),'unchanged');
  await git('add','--','data.txt','other.txt');await git('-c','user.name=Fixture','-c','user.email=fixture@localhost','commit','-qm','fixture');const head=await git('rev-parse','HEAD');
  const id='run-owner-fixture',reviewId='review',approvalId='ap-fixture',call='native-review',pmCall='native-pm';
  for(const role of ['data','other'])await git('update-ref','refs/orchestrator/published/'+id+'/'+role+'/commit',head);
  const n=(key:string,type:NodeFacts['type'],deps:string[],extra:Partial<NodeFacts>={}):NodeFacts=>({id:key,type,title:key,description:'x',files:[],acceptance:['contract'],agentId:'fixture',attempts:0,maxAttempts:3,dependsOn:deps,...extra});
  const parents=['data','other'],inputs=parents.map(nodeId=>({nodeId,commit:head}));
  const nodes=[...parents.map((key,i)=>n(key,'implement',[],{finishedAt:at,publishedCommit:head,files:[key+'.txt'],delivery:{storage:'project',revision:'r1',files:[{path:key+'.txt',bytes:i?9:6}],removed:[],fileCount:1}})),
    n('review','review',parents,{startedAt:at}),n('owner','approval',['review']),n('merge','implement',['owner'],{action:'merge'})];
  const run:RunFacts={id,title:'fixture',goal:'do not call a model',summary:'',stage:'execute',specVersion:'v2',createdAt:at,frozenAt:at,workspaceRoot:repo,
    plannerAgentId:'pm-fixture',roleModels:{plan:'pm-fixture-model'},supervisor:newSupervisorFacts(),nodeOrder:nodes.map(x=>x.id),nodes:Object.fromEntries(nodes.map(x=>[x.id,x]))};
  await ctx.store.registerProjectRun(id,repo);const emit=(e:OrchestratorEvent)=>ctx.store.emit(e);await emit({type:'run.created',runId:id,at,run});
  const output='ISSUES: '+JSON.stringify({issues:[{nodeId:'data',reason:'missing test',files:['data.txt'],requiredChanges:['test']} ]})+'\nVERDICT: CHANGES_REQUESTED';
  const pm:ReviewDecisionReceipt={reviewCallId:call,requestId:'pm-request',reviewNodeId:'review',agentId:'pm-fixture',model:'pm-fixture-model',pmCallId:pmCall,phase:'decided',action:mode==='recheck'?'recheck':'rework',reason:'A targeted repair.',quality:'Do not waive formal tests.',cost:'Only one worker.',targets:mode==='recheck'?[]:['data'],items:[{index:0,disposition:mode==='recheck'?'recheck':'fix',basis:'Frozen revision.'}]};
  await emit({type:'agent.output',runId:id,nodeId:'review',agentId:'fixture',callId:call,kind:'text',at,chunk:output});
  for(const [key,agent,role,model] of [[call,'fixture','review','review-model'],[pmCall,'pm-fixture','amend','pm-fixture-model']] as const){
    if(role==='amend'&&mode==='no-pm')continue;
    await emit({type:'agent.usage',runId:id,at,record:{id:key,agentId:agent,activityRole:role,requestedModel:model,reportedModel:model,outputBinding:'admission-v1',...(role==='review'&&{nodeId:'review'}),
      status:'completed',startedAt:at,finishedAt:at,title:'fixture'}} as OrchestratorEvent);
  }
  await emit({type:'orchestrator.message',at,runId:id,role:'orchestrator',text:'fixture PM proposal',decisionReceipt:pm});
  await emit({type:'review.verdict',at,runId:id,nodeId:reviewId,verdict:'changes_requested',callId:call,rework:{},decisionReceipt:pm,verifiedInputs:inputs,issues:parseReviewIssues(output)??[],
    ownerGate:{id:approvalId,graphVersion:run.supervisor!.graphVersion}});
  const details=async()=>{const res=await ctx.app.inject({url:'/api/runs/'+id});expect(res.statusCode,res.body).toBe(200);return res.json();};
  const path='/api/runs/'+id+'/nodes/review',post=(suffix:string,payload:object)=>ctx.app.inject({method:'POST',url:path+suffix,payload});
  const current=async()=>(await details()).ownerReviewChoices?.review;
  const v=await current();expect(v).toBeTruthy();expect(ctx.store.snapshot.runs[id]?.nodes.data?.publishedCommit).toBe(head);
  expect(ctx.store.snapshot.runs[id]?.nodes.review?.verdict).toBe('changes_requested');expect(calls).toBe(0);
  expect((await post('/approval',{expectedApprovalId:approvalId,decision:'approve'})).statusCode).toBe(409);
  expect((await ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/advance'})).statusCode).toBe(409);
  const choice={approvalId,kind:'rerun',scope:'formal-rerun',token:v.token};
  if(mode==='no-pm'){expect(v.canRerun).toBe(false);expect((await post('/review-choice',choice)).statusCode).toBe(409);return;}
  expect(v.canWaive,v.hardBlock).toBe(true);expect(v.canRerun,v.rerunBlock).toBe(true);
  if(mode==='stale'){await emit({type:'run.paused',at,runId:id});expect((await post('/review-choice',choice)).statusCode).toBe(409);return;}
  if(mode==='scope'){expect((await post('/review-choice',{...choice,kind:'waive'})).statusCode).toBe(422);expect((await post('/review-choice',{...choice,roots:['other']})).statusCode).toBe(422);return;}
  if(mode==='rerun'||mode==='recheck'){
    const res=await post('/review-choice',choice);expect(res.statusCode,res.body).toBe(200);expect((await post('/review-choice',choice)).json().replayed).toBe(true);
    expect(ctx.store.snapshot.runs[id]?.nodes.other?.publishedCommit).toBe(head);
    expect(ctx.store.snapshot.runs[id]?.nodes.data?.publishedCommit).toBe(mode==='recheck'?head:undefined);expect(ctx.store.eventsForRun(id).filter(e=>e.type==='approval.decided'&&e.ownerChoice)).toHaveLength(1);
    return;
  }
  const waive={...choice,kind:'waive',scope:'conditional-only'};
  const responses=await Promise.all([post('/review-choice',waive),post('/review-choice',waive)]);expect(responses.every(x=>x.statusCode===200),responses.map(r=>r.body).join(',')).toBe(true);
  expect((await post('/review-choice',choice)).statusCode).toBe(409);expect((await details()).nodes.find((n:NodeFacts)=>n.id==='review').ownerReviewLabel).toBe('已条件跳过');
  let w=await current();expect(w.outcome).toBe('waive');expect(w.trial).toMatchObject({gateId:'owner',mergeId:'merge',stage:'pending'});
  await ctx.app.close();ctx=await open();w=await current();expect(w.trial.stage).toBe('pending');expect(calls).toBe(0);
  const accept={approvalId,scope:'merge-published-files-only',projection:w.trial.projection,token:w.decisionToken};
  expect((await post('/approve-conditional',{...accept,projection:'0'.repeat(64)})).statusCode).toBe(409);
  if(mode==='no-content')await git('update-ref','-d','refs/orchestrator/published/'+id+'/data/commit');
  const r=await post('/approve-conditional',accept);
  if(mode==='no-content'){
    expect(r.statusCode,r.body).toBe(409);expect((await current()).trial.stage).toBe('accepted');
    expect((await ctx.app.inject({url:path+'/conditional-archive'})).statusCode).toBe(404);return;
  }
  expect(r.statusCode,r.body).toBe(200);expect(r.json()).toMatchObject({stage:'merged',package:{fileCount:2}});
  const archive=await ctx.app.inject({url:path+'/conditional-archive'});expect(archive.statusCode,archive.body.slice(0,200)).toBe(200);
  expect(createHash('sha256').update(archive.rawPayload).digest('hex')).toBe(r.json().package.digest);
  if(mode==='archive-altered'){
    const {conditionalArchivePath}=await import('../src/owner-trial-package.js');
    const target=await conditionalArchivePath(repo,ctx.store.snapshot.runs[id]!,w.decisionToken);
    await writeFile(target,'changed');expect((await ctx.app.inject({url:path+'/conditional-archive'})).statusCode).toBe(409);
  }
  expect((await post('/approve-conditional',accept)).json().replayed).toBe(true);
  expect(ctx.store.snapshot.runs[id]?.nodes.review?.verdict).toBe('changes_requested');
  expect(ctx.store.snapshot.runs[id]?.nodes.owner?.finishedAt).toBeUndefined();expect(ctx.store.snapshot.runs[id]?.completedAt).toBeUndefined();
  expect(calls).toBe(0);
 }finally{await ctx.app.close();vi.unstubAllEnvs();if(dirname(resolve(tmp))===resolve(tmpdir())&&tmp.startsWith(join(tmpdir(),'owner-review-fixture-')))await rm(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:50});}
});
