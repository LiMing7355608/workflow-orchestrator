import {expect,it,vi} from 'vitest';
import {newSupervisorFacts,type OrchestratorEvent as E,type RunFacts} from '@orchestrator/core';
import {reviewArbitration,reviewArbitrationMaterial,arbitrationImpact,recheckKey,type ReviewArbitrationHost} from '../src/review-arbitration.js';
const at='2026-12-30T09:00:00Z',id='fixture-review-grant',nodeId='review',callId='original-review-admission';
const make=(approved=false)=>{
 const ids=['ui-pilot','integrate-app','data-statistics','offline-candidate','ui-management'];
 const inputs=ids.map((nodeId,i)=>({nodeId,commit:String(i).repeat(40)}));
 const review={id:nodeId,type:'review',agentId:'review-cli',dependsOn:ids,title:'独立审查',attempts:3,reviewRounds:3,maxAttempts:3,files:[],description:'read'} as const;
 const run={id,title:'test',stage:'execute',goal:'fixture',summary:'',specVersion:'2',frozenAt:at,createdAt:at,workspaceRoot:'.',
   supervisor:newSupervisorFacts(),plannerAgentId:'pm-cli',roleModels:{plan:'pm-exact'},nodeOrder:[...ids,nodeId],
   nodes:Object.fromEntries([...inputs.map(i=>[i.nodeId,{id:i.nodeId,type:'implement',title:i.nodeId,description:i.nodeId,dependsOn:[],files:['src/main.ts'],attempts:1,maxAttempts:3,publishedCommit:i.commit,finishedAt:at}]),[nodeId,review]])} as RunFacts;
 const issues=ids.map((n,i)=>({nodeId:n,files:['src/main.ts'],requiredChanges:['check evidence '+i],reason:'verified real condition '+i+' '+('x'.repeat(1100))}));
 const verdict=approved?'approved':'changes_requested';
 const body=approved?'Optional layout suggestion, not a blocking problem.\nVERDICT: APPROVED':'public evidence. '.repeat(290)+'\nISSUES: '+JSON.stringify({issues})+'\nVERDICT: CHANGES_REQUESTED';
 const row=(id:string,agentId:string,node?:string)=>({type:'agent.usage',runId:run.id,at,record:{id,agentId,nodeId:node,activityRole:node?'review':'amend',
    outputBinding:'admission-v1',status:'completed',startedAt:at,finishedAt:at,title:'fixture',requestedModel:node?'review-original':'pm-exact'}}) as E;
 const input={run,review:run.nodes[nodeId]!,verdict:verdict as 'approved'|'changes_requested',callId,inputs,cwd:'.'};
 const output=(chunk:string,call=callId)=>({type:'agent.output',at,runId:id,nodeId,agentId:'review-cli',callId:call,kind:'text',chunk}) as E;
 const events:E[]=[{type:'node.started',at,runId:id,nodeId},output('FORBIDDEN-OTHER-CALL','other'),{...output('FORBIDDEN-PRIVATE'),kind:'thinking'} as E,output(body.slice(0,8192)),output(body.slice(8192)),row(callId,'review-cli',nodeId)];
 let raw=JSON.stringify({action:approved?'accept':'rework',reason:'Reproduce and correct the single confirmed error; retain freeze.',quality:'Edge-only remains signed; keep integrity',cost:'one targeted worker, not five',
   items:approved?[]:ids.map((_,i)=>({index:i,disposition:i===0?'fix':'advisory',basis:'measurement '+i}))});
 let ledger=true,reported:string|undefined,guard:string|undefined,active=true;
 const invoke=vi.fn(async(_r,_m,prompt,_c,_s,start)=>{expect(prompt).not.toMatch(/FORBIDDEN/); start('pm-admission');if(ledger){const e=row('pm-admission','pm-cli') as Extract<E,{type:'agent.usage'}>;e.record.reportedModel=reported;events.push(e);}return raw;});
 const host:ReviewArbitrationHost={events:()=>events,now:()=>at,profile:()=>({agentId:'pm-cli',model:'pm-exact'}),emit:async e=>{events.push(e)},invoke,active:()=>active,guard:()=>guard};
 return {input,events,issues,ids,invoke,host,setRaw:(v:any)=>{raw=JSON.stringify(v)},setLedger:()=>{ledger=false},setReported:(x:string)=>{reported=x},setGuard:(x:string)=>{guard=x},stop:()=>{active=false}};
};
it('forwards every long same-call finding before an independent cost/quality decision; concurrent clicks and restart charge one native admission',async()=>{
 const f=make(), broker=reviewArbitration(f.host);const [a,b]=await Promise.all([broker.assess(f.input),broker.assess(f.input)]);
 expect(a).toEqual(b);expect(a).toMatchObject({phase:'decided',pmCallId:'pm-admission',reviewCallId:callId,action:'rework',targets:['ui-pilot']});expect(a.hostReason).toBeUndefined();
 expect(a.items).toHaveLength(5);expect(f.invoke).toHaveBeenCalledTimes(1);
 const data=JSON.parse(f.invoke.mock.calls[0]![2].split('\nDATA ')[1]!);expect(data.findings.map((i:any)=>i.nodeId)).toEqual(f.ids);
 expect(data.verifiedInputs.map((i:any)=>i.commit)).toEqual(f.input.inputs.map(x=>x.commit));
 expect(await reviewArbitration(f.host).assess(f.input)).toEqual(a);expect(f.invoke).toHaveBeenCalledTimes(1);
 const pi=f.events.findIndex(e=>e.type==='agent.usage'&&e.record.id==='pm-admission');f.events.splice(pi,1);
 expect((await reviewArbitration(f.host).assess(f.input)).phase).toBe('unavailable');expect(f.invoke).toHaveBeenCalledTimes(1);
});
it('stops only the requested run’s PM decision and never re-sends a cancelled provider turn',async()=>{
 const f=make();let started!:()=>void; const wait=new Promise<void>(r=>{started=r});
 f.host.invoke=async(_r,_m,_p,_c,signal)=>{started();await new Promise<void>(done=>signal.addEventListener('abort',()=>done(),{once:true}));return undefined;};
 const b=reviewArbitration(f.host);const next=b.assess(f.input);await wait;
 expect(b.has(id)).toBe(true);expect(b.cancel('other')).toBe(0);expect(b.cancel(id)).toBe(1);expect((await next).phase).toBe('unavailable');expect((await b.assess(f.input)).phase).toBe('unavailable');
});
it('forwards approved advisory text but never permits a PM to pass a failed independent review',async()=>{
 const f=make(true);expect((await reviewArbitration(f.host).assess(f.input)).action).toBe('accept');expect(f.invoke.mock.calls[0]![2]).toContain('Optional layout suggestion');
 const fail=make();fail.setRaw({action:'accept',items:[],reason:'force',cost:'free',quality:'ignored'});expect((await reviewArbitration(fail.host).assess(fail.input)).phase).toBe('unavailable');
});
it('requires an attested same-call reviewer, exact settled PM and exhaustive disjoint findings',async()=>{
 const f=make();f.setLedger();expect((await reviewArbitration(f.host).assess(f.input)).phase).toBe('unavailable');
 const g=make();g.setReported('substituted-model');expect((await reviewArbitration(g.host).assess(g.input)).phase).toBe('unavailable');
 const h=make();h.setRaw({action:'rework',items:[{index:0,disposition:'fix',basis:'one'}],reason:'missing others',cost:'cheap',quality:'none'});expect((await reviewArbitration(h.host).assess(h.input)).phase).toBe('unavailable');
 const drift=make();drift.input.run.reviewAgentId='review-cli';drift.input.run.roleModels={review:'unrequested-different'};expect(reviewArbitrationMaterial(drift.input,drift.events)).toBeUndefined();
 const v=make();v.events.pop();expect(reviewArbitrationMaterial(v.input,v.events)).toBeUndefined();expect((await reviewArbitration(v.host).assess(v.input)).phase).toBe('unavailable');expect(v.invoke).not.toHaveBeenCalled();
});
it('holds true budget exhaustion, prior signed gates, repeated unchanged versions and interrupted claimed requests',async()=>{
 const f=make();f.setGuard('signed human checkpoint');const r=await reviewArbitration(f.host).assess(f.input);expect(r.hostReason).toBe('signed human checkpoint');
 const g=make();for(let i=0;i<3;i++)g.events.push({type:'review.verdict',runId:id,nodeId,at,callId:'past-'+i,verdict:'changes_requested',minimalRework:{nodeIds:['ui-pilot']},rework:{}});
 expect(arbitrationImpact(g.input.run,g.input.review,g.events,['ui-pilot'],g.input.inputs)).toContain('上限');
 const last=g.events.at(-1) as Extract<E,{type:'review.verdict'}>;last.verifiedInputs=g.input.inputs;expect(arbitrationImpact(g.input.run,g.input.review,g.events,['ui-pilot'],g.input.inputs)).toContain('同一版本');
 const start=f.events.find(e=>e.type==='orchestrator.message'&&e.decisionReceipt?.phase==='requested')!;
 const k=make();k.events.push(start);expect((await reviewArbitration(k.host).assess(k.input)).hostReason).toContain('未重复调用');expect(k.invoke).not.toHaveBeenCalled();
 expect(recheckKey(nodeId,g.input.inputs)).toBe(recheckKey(nodeId,[...g.input.inputs].reverse()));
});