import { describe, expect, it, vi } from 'vitest';
import { projectPlanEditions, planAdoptionState } from '../src/components/meetings/ProjectPlanEditions';
import { readMeetingIterationPlans, type MeetingPlanEdition } from '../src/lib/iteration-review';
const baseline={runId:'actual-run',commit:'a'.repeat(40),deliveryRevision:'e5af47b0-7159-45ef-bc8a-f44c7723931c',generation:1};
const edition:MeetingPlanEdition={sourceRunId:'actual-run',baseline,reviewId:'5d05b902-691d-46d5-89de-1b8f0b08259e',mode:'real',
 plan:{sha256:'b'.repeat(64),revision:2,title:'第二版计划',summary:'已落盘方案',updatedAt:'2026-12-29T14:00:00Z',sections:[],artifactReady:true},markdown:'# 计划',
 adoptions:[]};
describe('同一项目计划书的版本窗口',()=>{
 it('只接收已关联的 meeting scope 与精确有效的来源基线，按最新计划时间排序',()=>{
  const older={...edition,reviewId:'6d05b902-691d-46d5-89de-1b8f0b08259e',plan:{...edition.plan,updatedAt:'2026-12-29T13:00:00Z'}};
  const wrong={...edition,baseline:{...baseline,runId:'other'}};
  const data={meetingId:'m1',editions:[older,wrong,edition]};
  expect(projectPlanEditions(data,'m1')).toEqual([edition,older]);expect(projectPlanEditions(data,'m2')).toEqual([]);
 });
 it('只认当前版本哈希的真实导入记录，不能把过去版本的签收当作新版完成',()=>{
  const current={runId:'run-next',generation:2,planRevision:2,planSha256:edition.plan.sha256,runStatus:'draft'};
  const old={...current,runId:'old-run',planRevision:1,runStatus:'completed'};
  const wrong={...current,runId:'wrong-run',planSha256:'c'.repeat(64),runStatus:'completed'};
  expect(planAdoptionState({...edition,adoptions:[old,wrong,current]})).toEqual([current]);
 });
 it('浏览原记录版本接口只 GET，不派发模型或创建运行',async()=>{
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(JSON.stringify({meetingId:'m1',editions:[edition]})));
  try{await readMeetingIterationPlans('m1');expect(fetch.mock.calls[0]?.[0]).toBe('/api/meetings/m1/iteration-plans');
   expect(fetch.mock.calls[0]?.[1]?.method).toBe('GET');expect(fetch.mock.calls[0]?.[1]?.body).toBeUndefined();}
  finally{fetch.mockRestore();}
 });
});
