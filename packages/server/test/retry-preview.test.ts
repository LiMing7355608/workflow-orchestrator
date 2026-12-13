import {expect,it} from 'vitest';
import {DEFAULT_AGENT_PROFILES,freezeNodeHandoff,type NodeFacts,type RunFacts} from '@orchestrator/core';
import {retryPreview} from '../src/retry-preview.js';
const make=(id:string,extra:Partial<NodeFacts>={}):NodeFacts=>({id,type:'implement',title:id,description:'',dependsOn:[],files:[],attempts:0,maxAttempts:2,...extra});
const fixture=(integrated=false):RunFacts=>{
  const nodes=[make('calculate',{finishedAt:'t',failureReason:'200.1 != 220'}),make('review',{type:'review',dependsOn:['calculate'],finishedAt:'t'}),
    make('release',{type:'route',action:'merge',dependsOn:['review'],...(integrated && {mergedBranch:'integration',mergeReceipt:{merged:['calculate']}})}),
    make('independent',{finishedAt:'t',publishedCommit:'abcdef'})];
  return {id:'r',workspaceRoot:'/fixture',title:'fixture',summary:'',goal:'check 220',stage:'execute',createdAt:'t',specVersion:'1',
    nodes:Object.fromEntries(nodes.map(n=>[n.id,n])),nodeOrder:nodes.map(n=>n.id)};
};
const read=(run:RunFacts, agent?: (typeof DEFAULT_AGENT_PROFILES)[number])=>retryPreview({runs:{r:run},approvals:[]},run,'calculate',false,'retry',agent);
it('previews the real reducer without touching current facts or an unrelated branch',()=>{
 const run=fixture(); const initial=JSON.stringify(run); const p=read(run);
 expect(p.allowed).toBe(true);expect(p.nodes.map(n=>n.effect)).toEqual(['retry','invalidate','wait','preserve']);
 expect(JSON.stringify(run)).toBe(initial);expect(read(run).token).toBe(p.token);
 run.nodes.review!.finishedAt='different';expect(read(run).token).not.toBe(p.token);
});
it('compares recorded dispatch and ordered transitive published inputs, without exposing prompts',()=>{
 const run=fixture();
 const agent={...DEFAULT_AGENT_PROFILES[0]!,defaultModel:'current-model'};
 run.implementAgentId=agent.id;
 run.nodes.calculate!.dependsOn=['middle'];
 const old='a'.repeat(40), current='b'.repeat(40);
 run.nodes.base=make('base',{finishedAt:'t',publishedCommit:current});
 run.nodes.middle=make('middle',{type:'route',finishedAt:'t',dependsOn:['base']});
 run.nodeOrder.unshift('base','middle');
 const target=run.nodes.calculate!;
 target.agentId=agent.id;
 target.startedAt='attempt-time';
 target.dispatch={at:target.startedAt, agentId:agent.id,agentLabel:'Last Agent',requestedModel:'old-model',
   modelSource:'profile',trigger:'manual',policy:'accept-edits',resumed:false};
 target.handoff=freezeNodeHandoff(target,[{nodeId:'base',commit:old}]);
 target.description='private prompt';
 const result=read(run,agent);
 expect(result).toMatchObject({allowed:true,execution:{specVersion:'1',previous:{model:'old-model'},current:{model:'current-model'},
   inputChange:'changed',modelChange:'changed',inputs:[{id:'base',previousCommit:old,currentCommit:current}]}});
 expect(JSON.stringify(result)).not.toContain(target.description);
 expect(read(run,{...agent,defaultModel:'other'}).token).not.toBe(result.token);
 run.nodes.base.publishedCommit=old;
 expect(read(run,agent).token).not.toBe(result.token);
 expect(read(run,agent).execution?.inputChange).toBe('same');
 run.roleModels={implement:'override'};
 expect(read(run,agent).execution?.current?.model).toBe('override');
 run.specVersion='2';
 expect(read(run,agent).token).not.toBe(result.token);
 delete target.dispatch; // a failed preparation may retain an older handoff
 expect(read(run,agent).execution).toMatchObject({previousInputsRecorded:false,inputChange:'unknown',modelChange:'unknown'});
});

it('protects integrated revisions; busy previews cannot be submitted',()=>{
 const run=fixture(true);expect(read(run)).toMatchObject({allowed:false,protectDelivered:true});
 expect(retryPreview({runs:{r:run},approvals:[]},fixture(),'calculate',true).allowed).toBe(false);
});
it('blocks a manual reset of an integrated result and does not mutate the supplied facts',()=>{
  const run=fixture(true);
  delete run.nodes.calculate!.failureReason;
  const before=JSON.stringify(run);
  const p=retryPreview({runs:{r:run},approvals:[]},run,'calculate',false,'reset');
  expect(p).toMatchObject({allowed:false,protectDelivered:true});
  expect(JSON.stringify(run)).toBe(before);
});
