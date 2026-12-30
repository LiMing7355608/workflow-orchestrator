import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import {isOpenCodeModelId} from '../src/opencode-model-id.js';
import {editionName,projectLineage} from '../src/run-lineage.js';
import {sourceEnabledByDefault} from '../../core/src/application-intent.js';
import {verifyPlan} from '../src/plan-review.js';
import {DEFAULT_AGENT_PROFILES} from '@orchestrator/core';

it('allows nested catalogue names as exact single argv tokens, rejects embedded paths/options and separates model and tier',()=>{
  for(const x of ['commandcode/minimax/minimax-m3.1-flash','vendor/fast','vendor/org/nested/model']) expect(isOpenCodeModelId(x)).toBe(true);
  expect(isOpenCodeModelId('vendor/org/model#high',true)).toBe(true);
  for(const x of ['x','--x/a','x/--arg','a/../c','a//x','a/x/','/a/x','a/b#max','a/b;c','a/b\nc','a/b \"--bad\"','a/./c','a/b#x#y','a/'+'x'.repeat(511)]) expect(isOpenCodeModelId(x)).toBe(false);
});
it('names adjacent editions from the signed parent, never rewrites records or conflates an unrelated V2',()=>{
  const v1={id:'base',workspaceRoot:'D:/lib',title:'Smart Library OS — 离线智慧图书馆 · 试运行'};
  const v2={id:'next',workspaceRoot:v1.workspaceRoot,title:'按已采纳的迭代方案规划下一版',iteration:{generation:2,parentRunId:v1.id,baseCommit:'a'}};
  const v3={id:'later',workspaceRoot:v1.workspaceRoot,title:'统计筛选与导出',iteration:{generation:3,parentRunId:v2.id,baseCommit:'b'}};
  const db={base:v1,next:v2,later:v3};
  const history=JSON.stringify(db);
  expect(projectLineage(v1,db)).toEqual({title:v1.title});
  expect(projectLineage(v2,db)).toEqual({title:'Smart Library OS · 迭代优化',parentRunTitle:v1.title});
  expect(projectLineage(v3,db)).toEqual({title:'Smart Library OS · 统计筛选与导出',parentRunTitle:'Smart Library OS · 迭代优化'});
  expect(editionName(projectLineage(v2,db).title,'Smart Library OS V3 性能复验计划（待确认）')).toBe('Smart Library OS · 性能复验计划');
  expect(projectLineage({...v2,workspaceRoot:'D:/other'},db)).toEqual({title:v2.title});
  expect(projectLineage({...v2,iteration:{...v2.iteration,generation:9}},db)).toEqual({title:v2.title});
  expect(projectLineage(v2,{})).toEqual({title:v2.title});
  expect(JSON.stringify(db)).toBe(history);
});
it('recovers the archived edition name only from the exact full signed plan, even when a goal mentions another title',()=>{
 const root={id:'base',workspaceRoot:'fixture',title:'Library — 本机试运行'};
 const markdown=['# Library V2 筛选与报表（待确认）','','## 范围','保留源代码。',''].join('\n');
 const hash=createHash('sha256').update(markdown).digest('hex');
 const source='e'.repeat(64);const old='按已采纳的迭代方案规划下一版';
 const goal='# 不得冒用的标题\n\n来源计划 SHA-256 '+source+'；本草案修订 1，文件 SHA-256 '+hash+'。\n以下是用户明确采纳的下一轮待实施规划内容，不能替代现有验收和用户实际执行授权。\n'+markdown+'\n## 应用交付 · 必须提交可运行的源代码';
 const child={id:'child',title:old,workspaceRoot:'fixture',goal,iteration:{parentRunId:'base',baseCommit:'a',generation:2,review:{receiptId:'r',receiptSha256:'b'.repeat(64),deliveryRevision:'d',suggestionIds:[],planFile:'iteration-plan.md' as const,planRevision:1,planSha256:hash,planSourceSha256:source}}};
 expect(projectLineage(child,{base:root}).title).toBe('Library · 筛选与报表');
 expect(projectLineage({...child,goal:goal.replace('保留源代码','私下改动')},{base:root}).title).toBe('Library · 迭代优化');
});

it('defaults ordinary first/next rounds to application source without reclassifying explicit document-only work',()=>{
  for(const text of ['', '优化交互','按已采纳的迭代方案规划下一版','先出设计稿，再实现完整系统','不仅是文档，还要写代码']) expect(sourceEnabledByDefault(text)).toBe(true);
  for(const text of ['仅输出文档','只交付一份报告','只写计划书','不要写代码','docs only','report-only']) expect(sourceEnabledByDefault(text)).toBe(false);
});
it('marks unresolvable findings partial, preserves required issues, and rejects a bad schema with no automatic second call',async()=>{
 const dag={title:'fixture',summary:'test',specVersion:'v1',nodes:[{id:'a',type:'implement' as const,title:'A',description:'写文件',files:['a.ts'],dependsOn:[],maxAttempts:1}]};
 const agent=DEFAULT_AGENT_PROFILES.find(a=>a.id==='opencode')!;
 let count=0;
 async function cross(payload:unknown) { return verifyPlan({runId:'test',goal:'test',agent,dag,workspace:{prepare:async()=>'.',release:async()=>{}},signal:new AbortController().signal,
   runner:{run:async()=>{count++;return {ok:true,exitCode:0,output:JSON.stringify(payload)};}}});}
 const a=await cross({summary:'提供意见',findings:[{severity:'required',text:'门禁需要检查',nodeIds:['missing']}]});
 expect(a.status).toBe('partial');expect(a.findings).toEqual([{severity:'required',text:'门禁需要检查',nodeIds:[]}]);
 const b=await cross({summary:'自动批准',findings:[{severity:'approved',text:'错误',nodeIds:['a']}]});
 expect(b.status).toBe('unavailable');expect(count).toBe(2);
});
