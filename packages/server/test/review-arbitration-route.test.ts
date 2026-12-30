import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,newSupervisorFacts,type AgentProfile,type NodeFacts,type OrchestratorEvent,type RunFacts} from '@orchestrator/core';
import {buildApp} from '../src/app.js';
import {supervisorService} from '../src/supervisor-provider-pin.js';
// Never inspect or launch a machine-installed agent during this end-to-end host test.
vi.mock('../src/probe.js',async original=>({...await original<typeof import('../src/probe.js')>(),
  probeCatalog:async(c:AgentProfile[])=>c.map(p=>({...p,availability:'ready',enabled:true}))}));
const at='2026-12-30T00:00:00.000Z';
it.each(['fix','recheck','human','mismatch','signed','codex','cold-fix','cold-recheck','cold-human','cold-manual','cold-extra'] as const)('original approval -> selected, bounded PM -> host, disposition %s; no forged approval', {timeout:25000},async mode=>{
 const root=await mkdtemp(join(tmpdir(),'review-pm-fixture-'));
 vi.stubEnv('AGENT_RUNNER','real');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('WORKFLOW_DATA_DIR',join(root,'data'));
 vi.stubEnv('AGENT_WORKTREE_DIR',join(root,'work'));vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
 let calls=0;const inputs:string[]=[];const native=mode==='codex',selectedModel=native?'gpt-6.2-sol':'fixture-model';
 const cold=mode.startsWith('cold-'),fix=['fix','signed','codex','cold-fix'].includes(mode),recheck=['recheck','cold-recheck'].includes(mode);
 const responseFor=(m:string)=>{
   inputs.push(m);const arb=m.includes('verifiedInputs')&&m.includes('confirmedScopeChanges');
   if(arb)calls++;
   return arb?{action:fix?'rework':recheck?'recheck':'human',reason:'Only verified date grouping, not the old Chrome matrix.',quality:'Evidence confirms the count regression; frozen Edge only.',cost:'One targeted task. Do not repeat unaffected work.',items:[
     {index:0,disposition:fix?'fix':recheck?'recheck':'human',basis:'Exact committed evidence and affected API contract.'},
     {index:1,disposition:'advisory',basis:'Superseded browser requirement.'}]}:{message:'Fixture only; no further operation.'};
 };
 const local=createServer(async(req,res)=>{
   const rows:Buffer[]=[];for await(const b of req)rows.push(b);const m=JSON.parse(Buffer.concat(rows).toString()).messages.map((a:{content:string})=>a.content).join(' ');
   const response=responseFor(m);
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({model:mode==='mismatch'?'wrong-model':'fixture-model',choices:[{message:{content:JSON.stringify(response)},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}));
 });local.listen(0,'127.0.0.1');await once(local,'listening');
 const address=local.address();if(!address||typeof address==='string')throw Error('loopback only');
 // Both the native wire and HTTP provider are test-owned. Never start a provider binary.
 const catalog=native?[{...DEFAULT_AGENT_PROFILES.find(p=>p.id==='codex')!,enabled:true,availability:'ready' as const,defaultModel:selectedModel}]:[];
 const reopen=()=>buildApp({logPath:join(root,'journal','events.jsonl'),logger:false,catalog,runner:{run:async(req,emit)=>{
   if(native&&req.agentId==='codex'&&req.supervisorControl){
     expect(req.exactModel).toBe(true);expect(req.model).toBe(selectedModel);
     const result=JSON.stringify(responseFor(req.prompt??''));
     emit(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:result}})+'\n');
     return {ok:true,exitCode:0,output:'private transport stdout is not the answer'};
   }
   return {ok:false,exitCode:null,output:'',cancelled:true};
 }}});
 let ctx=await reopen();
 try{
  const provider={label:'fixture local only',protocol:'openai' as const,baseUrl:'http://127.0.0.1:'+address.port+'/test',model:'fixture-model',streaming:false};
  const save=await ctx.app.inject({method:'POST',url:'/api/model-providers',payload:provider});expect(save.statusCode,save.body).toBe(200);const pm=native?'codex':save.json()[0].id;
  const id='run-iteration-fixture',reviewId='review-candidate',approvalId='original-ap',callId='source-call';
  const n=(key:string,type:NodeFacts['type'],deps:string[]=[],extra:Partial<NodeFacts>={}):NodeFacts=>({id:key,type,title:key,description:'contract',files:['src/'+key+'.ts'],acceptance:['Offline Edge current contract'],agentId:'fixture-disabled',dependsOn:deps,attempts:0,maxAttempts:3,...extra});
  const parents=['data','browser'];const inputsVerified=parents.map((nodeId,i)=>({nodeId,commit:String(i+1).repeat(40)}));
  const nodes=[...inputsVerified.map(({nodeId,commit})=>n(nodeId,'implement',[],{finishedAt:at,publishedCommit:commit})),n(reviewId,'review',parents,{startedAt:at,reviewRounds:2,attempts:2}),n('human-final','approval',[reviewId])];
  const run:RunFacts={id,title:'synthetic V2',goal:'test',summary:'',createdAt:at,frozenAt:at,pausedAt:at,stage:'execute',specVersion:'v2',workspaceRoot:root,plannerAgentId:pm,roleModels:{plan:selectedModel},
     supervisor:{...newSupervisorFacts(),pmService:supervisorService(pm,provider)},nodes:Object.fromEntries(nodes.map(n=>[n.id,n])),nodeOrder:nodes.map(n=>n.id)};
  await ctx.store.emit({type:'run.created',at,runId:id,run});
  const payload='public '.repeat(800)+'\nISSUES: '+JSON.stringify({issues:parents.map((nodeId,i)=>({nodeId,reason:(i?'obsolete Chrome target ':'wrong date aggregation ')+'z'.repeat(1900),files:['src/'+nodeId+'.ts'],requiredChanges:['Check against current contract']}))})+'\nVERDICT: CHANGES_REQUESTED';
  for(const chunk of [payload.slice(0,8192),payload.slice(8192)])await ctx.store.emit({type:'agent.output',at,runId:id,nodeId:reviewId,agentId:'fixture-disabled',callId,kind:'text',chunk});
  await ctx.store.emit({type:'agent.usage',at,runId:id,record:{id:callId,nodeId:reviewId,agentId:'fixture-disabled',requestedModel:'review-exact',outputBinding:'admission-v1',status:'completed',startedAt:at,finishedAt:at,title:'source',activityRole:'review'} } as OrchestratorEvent);
  await ctx.store.emit({type:'review.verdict',at,runId:id,nodeId:reviewId,verdict:'changes_requested',callId,rework:{}});
  await ctx.store.emit({type:'review.escalated',at,runId:id,nodeId:reviewId,record:{id:approvalId,runId:id,nodeId:reviewId,reworkOnly:true,verifiedInputs:inputsVerified,requestedAt:at,status:'pending'}});
  await ctx.store.emit({type:'run.resumed',at,runId:id});
  if(mode==='signed'||mode==='cold-extra'){
    await ctx.store.emit({type:'approval.requested',at,runId:id,record:{id:'frozen-human',runId:id,nodeId:'human-final',requestedAt:at,status:'pending',verifiedInputs:[inputsVerified[0]!]}});
    expect(ctx.store.snapshot.approvals.some(a=>a.id==='frozen-human'&&a.status==='pending')).toBe(true);
  }
  if(mode==='cold-manual')await ctx.store.emit({type:'run.paused',at,runId:id});
  let beforePause:string|undefined;
  if(cold){
    await ctx.app.close();ctx=await reopen();
    const r=ctx.store.snapshot.runs[id]!;beforePause=r.pausedAt;
    expect(beforePause).toBeTruthy();expect(calls).toBe(0);expect(r.coldReviewPause?.approvalId).toBe(['cold-manual','cold-extra'].includes(mode)?undefined:approvalId);
  }
  const post=(payload:Record<string,unknown>)=>ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/nodes/'+reviewId+'/approval',payload});
  expect((await post({expectedApprovalId:approvalId,decision:'approve'})).statusCode).toBe(409);
  expect((await post({expectedApprovalId:approvalId,decision:'review_rework',targetNodeIds:['data']})).statusCode).toBe(cold?409:422);
  const body={expectedApprovalId:approvalId,decision:'review_rework'};
  if(mode==='cold-manual'||mode==='cold-extra'){
    expect((await post(body)).statusCode).toBe(409);expect(calls).toBe(0);expect(ctx.store.snapshot.runs[id]?.pausedAt).toBe(beforePause);return;
  }
  const [one,two]=await Promise.all([post(body),post(body)]);expect(one.statusCode,one.body).toBe(200);const answer=one.json();
  expect(calls,JSON.stringify(answer)).toBe(1);
  expect(inputs[0]).toContain('wrong date aggregation');expect(inputs[0]).toContain('obsolete Chrome');
  expect(answer.decisionReceipt.reviewCallId).toBe(callId);expect(answer.decisionReceipt.pmCallId).toBeTruthy();
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='orchestrator.message'&&e.reviewHandoff?.kind==='request_pm_assessment')).toHaveLength(1);
  expect(ctx.store.eventsForRun(id).some(e=>e.type==='approval.decided')).toBe(false);
  expect(ctx.store.snapshot.runs[id]?.nodes['human-final']?.finishedAt).toBeUndefined();
  expect(answer).toMatchObject({applied:false,disposition:'human',decisionReceipt:{phase:mode==='mismatch'?'unavailable':'decided'}});
  if(mode==='signed')expect(answer.decisionReceipt.hostReason).toContain('人工');
  expect([200,409]).toContain(two.statusCode);
  expect(ctx.store.snapshot.approvals.find(a=>a.id===approvalId)).toMatchObject({status:'pending',ownerReview:{callId}});
  expect(ctx.store.snapshot.runs[id]?.nodes[reviewId]?.ownerReviewGate).toBe(approvalId);
  for(const i of inputsVerified)expect(ctx.store.snapshot.runs[id]?.nodes[i.nodeId]?.publishedCommit).toBe(i.commit);
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='node.reset')).toHaveLength(0);
  expect(ctx.store.eventsForRun(id).filter(e=>e.type==='review.verdict'&&e.minimalRework)).toHaveLength(0);
  if(cold){
    expect(answer.decisionReceipt.coldPause?.pausedAt).toBe(beforePause);
    expect(ctx.store.snapshot.runs[id]?.pausedAt).toBe(beforePause);
    expect(ctx.store.eventsForRun(id).filter(e=>e.type==='run.resumed')).toHaveLength(1);
  }
 }finally{await ctx.app.close(); const done=once(local,'close');local.close();local.closeAllConnections();await done;vi.unstubAllEnvs();await rm(root,{force:true,recursive:true,maxRetries:8,retryDelay:50});}
});
