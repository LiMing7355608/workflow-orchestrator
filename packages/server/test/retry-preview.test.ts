import {expect,it} from 'vitest';
import type {NodeFacts,RunFacts} from '@orchestrator/core';
import {retryPreview} from '../src/retry-preview.js';
const make=(id:string,extra:Partial<NodeFacts>={}):NodeFacts=>({id,type:'implement',title:id,description:'',dependsOn:[],files:[],attempts:0,maxAttempts:2,...extra});
const fixture=(integrated=false):RunFacts=>{
  const nodes=[make('calculate',{finishedAt:'t',failureReason:'200.1 != 220'}),make('review',{type:'review',dependsOn:['calculate'],finishedAt:'t'}),
    make('release',{type:'route',action:'merge',dependsOn:['review'],...(integrated && {mergedBranch:'integration',mergeReceipt:{merged:['calculate']}})}),
    make('independent',{finishedAt:'t',publishedCommit:'abcdef'})];
  return {id:'r',workspaceRoot:'/fixture',title:'fixture',summary:'',goal:'check 220',stage:'execute',createdAt:'t',specVersion:'1',
    nodes:Object.fromEntries(nodes.map(n=>[n.id,n])),nodeOrder:nodes.map(n=>n.id)};
};
const read=(run:RunFacts)=>retryPreview({runs:{r:run},approvals:[]},run,'calculate',false);
it('previews the real reducer without touching current facts or an unrelated branch',()=>{
 const run=fixture(); const initial=JSON.stringify(run); const p=read(run);
 expect(p.allowed).toBe(true);expect(p.nodes.map(n=>n.effect)).toEqual(['retry','invalidate','wait','preserve']);
 expect(JSON.stringify(run)).toBe(initial);expect(read(run).token).toBe(p.token);
 run.nodes.review!.finishedAt='different';expect(read(run).token).not.toBe(p.token);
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
