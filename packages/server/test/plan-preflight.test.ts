import { expect,it } from 'vitest';
import { preflightPlan } from '../src/plan-preflight';
import type { Dag } from '@orchestrator/planner';
const node=(id:string,files:string[],dependsOn:string[]=[],path=files[0])=>({
 id,type:'implement' as const,title:id,description:'fixture',dependsOn,files,agentId:'codex',maxAttempts:3,
 deliverables:path?[{path}]:[],acceptance:['fixture'],
});
const dag=(nodes:Dag['nodes']):Dag=>({title:'Fixture',summary:'Fixture',nodes} as Dag);
const check=(nodes:Dag['nodes'],concurrency?:number)=>preflightPlan(dag(nodes),{concurrency}).issues;
it('uses the scheduler rule for case-insensitive overlaps, but not transitively dependent or serial tasks',()=>{
 const a=node('a',['src/core/**'],[],'src/core/a.ts'),b=node('b',['SRC/core/B.ts']),c=node('c',['src/unrelated.ts']);
 expect(check([a,b,c]).filter(i=>i.code==='write_overlap')).toEqual([expect.objectContaining({nodeIds:['a','b'],severity:'warning'})]);
 expect(check([a,b,c],1).filter(i=>i.code==='write_overlap')).toHaveLength(0);
 expect(check([a,{...c,dependsOn:['a']},{...b,dependsOn:['c']}]).filter(i=>i.code==='write_overlap')).toHaveLength(0);
 expect(check([node('unknown',[]),c]).map(i=>i.code)).toContain('no_write_scope');
});
it('blocks strict missing deliverables and missing or ambiguous frozen-case owners',()=>{
 const fixed={scenario:'计算结果',path:'result.json',field:'result',equals:220,blocking:true};
 const rule={requireDeliverables:true,acceptanceCases:[fixed]};
 const missing=preflightPlan(dag([node('a',[])]),rule).issues;
 expect(missing).toEqual(expect.arrayContaining([
   expect.objectContaining({code:'missing_delivery',severity:'block',nodeIds:['a']}),
   expect.objectContaining({code:'missing_case_owner',severity:'block',nodeIds:[]}),
 ]));
 const duplicate=preflightPlan(dag([node('a',['result.json']),node('b',['RESULT.json'])]),rule).issues;
 expect(duplicate).toContainEqual(expect.objectContaining({code:'duplicate_case_owner',severity:'block',nodeIds:['a','b']}));
 expect(preflightPlan(dag([node('a',['result.json'])]),rule).issues).toEqual([]);
});
it('previews only independent roots, accounts for write reservations and recomputes after editing', () => {
  const a = node('a',['src/a']), b = node('b',['src/a']), c = node('c',['ui']), d = node('d',['db'],['a']);
  expect(preflightPlan(dag([a,b,c,d]),{concurrency:2}).firstDispatch).toEqual({
    limit:2,occupied:[],eligible:['a','c'],waiting:[{id:'b',reason:'write',blocker:'a',scope:'src/a'}],
  });
  const changed = preflightPlan(dag([a,{...b,dependsOn:['a']},c,d]),{concurrency:1});
  expect(changed.firstDispatch).toEqual({
    limit:1,occupied:[],eligible:['a'],waiting:[{id:'c',reason:'capacity'}],
  });
});
