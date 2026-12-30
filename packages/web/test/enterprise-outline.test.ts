import {describe,it,expect} from 'vitest';
import {enterpriseModules,validOutlineModule,type EnterpriseModule} from '../../core/src/enterprise-outline';
import type {EnterpriseReading} from '../../core/src/enterprise-reading';
import type {PlanWorkMap,WorkPackage} from '../../core/src/plan-work-map';
const task=(id:string,title:string,owner:string,outputs:string[]=[]):WorkPackage=>({id,title,owner,stage:'规划',dependsOn:[],gate:'none',outputs,checks:1});
const work=(tasks:WorkPackage[]):PlanWorkMap=>({tasks,approach:[],rollout:[]});
const reading=(tasks:WorkPackage[],extra:Partial<EnterpriseReading>={}):EnterpriseReading=>({context:'项目背景',scope:[],excluded:[],scenarios:[],architecture:[],experience:[],rollout:[],taskDetails:tasks.map(t=>({id:t.id,objective:'完成已约定目标',activities:[],acceptance:[],omittedActivities:0,omittedChecks:0})),issues:[],omitted:0,...extra});
describe('enterprise project hierarchy',()=>{
 it('only recognized evidence becomes frontend/backend; all actual tasks survive exactly once',()=>{
  const ts=[task('T1','设计读者检索页面','交互设计师',['检索页面']),task('T2','实现业务规则','业务开发工程师'),task('T3','整理数据库','数据工程师')];
  const r=reading(ts,{scope:['读者权限：只查看可借状态'],architecture:['前端读者检索页面：显示书架位置','后端业务规则：拒绝重复登记','数据层：本机存储'],experience:['找不到时清晰提示']});
  const w=work(ts),groups=enterpriseModules(r,w);
  expect(groups.map(g=>g.kind)).toEqual(['user','frontend','backend','data']);
  expect(groups.flatMap(g=>g.modules.flatMap(m=>m.taskIds)).sort()).toEqual(['T1','T2','T3']);
  expect(groups[0]?.modules[0]).toMatchObject({title:'读者',refs:[{field:'scope',index:0}]});
 });
 it('non-software work cannot acquire fabricated roles or web layers; domain fallback keeps original project names',()=>{
  const ts=[task('A','修剪果树','农艺师'),task('B','规划田间道路','景观设计师'),task('C','准备宣传海报','美术负责人')],w=work(ts),r=reading(ts,{architecture:['灌溉主管：沿道路安排供水']});
  const groups=enterpriseModules(r,w);
  expect(groups.map(g=>g.kind)).toEqual(['domain']);expect(groups.flatMap(g=>g.modules.flatMap(m=>m.taskIds))).toEqual(['A','B','C']);
 });
 it('rejects unsupported titles, invalid source positions and false categories; duplicate hints cannot duplicate tasks',()=>{
  const ts=[task('T1','设计页面','交互设计师')],w=work(ts),r=reading(ts,{architecture:['前端页面：显示结果']});
  const m:EnterpriseModule={kind:'frontend',title:'前端页面',refs:[{field:'architecture',index:0}],taskIds:['T1']};
  expect(validOutlineModule(r,w,m)).toBe(true);expect(validOutlineModule(r,w,{...m,title:'支付页面'})).toBe(false);
  expect(validOutlineModule(r,w,{...m,kind:'backend'})).toBe(false);expect(validOutlineModule(r,w,{...m,refs:[{field:'architecture',index:7}]})).toBe(false);
  expect(validOutlineModule(r,w,{...m,refs:[...m.refs,...m.refs]})).toBe(false);
  expect(validOutlineModule(r,w,{...m,taskIds:['T1','T1']})).toBe(false);
  const groups=enterpriseModules({...r,outline:[m,m,{...m,title:'不存在的业务'}]},w);
  expect(groups.flatMap(g=>g.modules.flatMap(m=>m.taskIds))).toEqual(['T1']);
 });
});
