import { afterEach, describe, expect, it, vi } from 'vitest';
import { startRunIteration } from '../src/lib/api';
import { checkedSuggestions, freezeDraftIntent, generateIterationReview, iterationGoal, iterationTeam, planSelection, sendIterationFeedback, readComposer, readIterationReview, sameBase, storeComposer, visibleReceipts, type IterationReceipt, type IterationReviewView } from '../src/lib/iteration-review';

const requestId='22222222-3333-4444-8555-666666666666';
const baseline = {runId:'run-a',commit:'a'.repeat(40),deliveryRevision:'v1',generation:1};
const route = {id:'r1',agentId:'opencode',model:'example/independent',label:'审查人',reasoningEffort:'high'};
const receipt:IterationReceipt={id:'review-a',status:'completed',baseline,createdAt:'2026-12-29',updatedAt:'2026-12-29',reviewer:route,
  suggestions:['s1','s2'].map((id,i)=>({id,title:'改善'+i,priority:i?'P2':'P0',category:'易用性',problem:'问题',rationale:'理由',acceptance:'验收',evidence:[]}))};
const view:IterationReviewView={eligible:true,baseline,reviewers:[route],review:receipt};
const fetchFixture=()=>vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify(view)));
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('下一版独立审查',()=>{
  it('读取选项只 GET；只有显式生成操作才付诸一次 POST，锁定已授权审查人、提交、修订与幂等键',async()=>{
    const fetch=fetchFixture(), input={requestId:'a-uuid',expectedCommit:baseline.commit,deliveryRevision:'v1',reviewerId:route.id};
    await readIterationReview('run/a');await generateIterationReview('run/a',input);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/runs/run%2Fa/iteration-review');
    expect(fetch.mock.calls.map(c=>c[1]?.method)).toEqual(['GET','POST']);
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({...input,authorized:true});
  });
  it('旧收据只接受同运行、提交和交付修订，历史去重而不重排',()=>{
    const tooOld={...receipt,id:'old',baseline:{...baseline,commit:'b'.repeat(40)}};
    expect(visibleReceipts({...view,reviews:[receipt,tooOld]},baseline.runId,baseline.commit,'v1')).toEqual([receipt]);
    expect(sameBase(baseline,'wrong-run',baseline.commit,'v1')).toBe(false);
    expect(sameBase(baseline,baseline.runId,baseline.commit,'different')).toBe(false);
    expect(visibleReceipts(view,baseline.runId,undefined,'v1')).toEqual([]);
  });
  it('不默认采用任何建议；丢弃重复、无效、未完成的选择，手写需求永不被建议覆盖',()=>{
    expect(checkedSuggestions(receipt,[])).toEqual([]);
    expect(checkedSuggestions(receipt,['s2','s2','HACK'])).toEqual(['s2']);
    for(const status of ['running','interrupted','failed'] as const)expect(checkedSuggestions({...receipt,status},['s1'])).toEqual([]);
    expect(iterationGoal(' 手写需求 ',1)).toBe('手写需求');expect(iterationGoal('',1)).toBe('按独立审查建议优化下一版');expect(iterationGoal('',0)).toBe('');
  });
  it('纯手写保持原协议；含建议只传服务端收据和用户选择，不夹带可伪造的证据或建议正文',async()=>{
    const fetch=fetchFixture();
    await startRunIteration('parent','手写',baseline.commit,undefined,requestId);await startRunIteration('parent','',baseline.commit,{reviewId:receipt.id,suggestionIds:['s1']},requestId);
    const bodies=fetch.mock.calls.map(c=>JSON.parse(String(c[1]?.body)));
    expect(bodies[0]).toEqual({iterateFrom:'parent',title:'手写',goal:'手写',expectedIterationCommit:baseline.commit,supervisorEnabled:true,iterationRequestId:requestId});
    expect(bodies[1].iterationRequestId).toBe(requestId);expect(bodies[1].iterationReview).toEqual({reviewId:'review-a',suggestionIds:['s1']});expect(bodies[1].suggestions).toBeUndefined();
  });
  it('为独立审查明确选择新端口及完整角色配置，整组配置绑定同一草案幂等意图',async()=>{
    const fetch=fetchFixture();
    await generateIterationReview('parent',{requestId,expectedCommit:baseline.commit,deliveryRevision:'revision',agentId:'custom-provider',model:'exact-new-model',reasoningEffort:'high'});
    const team=iterationTeam({plannerAgentId:'new-plan',planModel:'pm-model',planReasoning:'high',modelGrants:{implement:[{agentId:'code',model:'dev',reasoning:'medium'}],review:[{agentId:'review',model:'check'}]},concurrency:4});
    const intent=freezeDraftIntent(requestId,'建议优化',undefined,team);
    team.modelGrants.implement[0]!.model='later-edit';expect(intent.configuration?.modelGrants.implement[0]?.model).toBe('dev');
    await startRunIteration('parent',intent.goal,baseline.commit,intent.selection,intent.requestId,intent.configuration,'revision');
    const [review,create]=fetch.mock.calls.map(c=>JSON.parse(String(c[1]?.body)));
    expect(review).toEqual({requestId,expectedCommit:baseline.commit,deliveryRevision:'revision',agentId:'custom-provider',model:'exact-new-model',reasoningEffort:'high',authorized:true});
    expect(create).toMatchObject({iterationRequestId:requestId,iterationReconfigure:true,iterationDeliveryRevision:'revision',plannerAgentId:'new-plan',concurrency:4,roleModels:{plan:'pm-model'},roleReasoning:{plan:'high'},modelGrants:{implement:[{agentId:'code',model:'dev',reasoning:'medium'}],review:[{agentId:'review',model:'check'}]}});
    expect(create.workspaceRoot).toBeUndefined();expect(create.artifactGate).toBeUndefined();
  });
  it('仅采用最新版已落盘方案；修订中、旧哈希、失效文件都不能通过选择',()=>{
    const plan={revision:2,sha256:'d'.repeat(64),title:'迭代方案',summary:'完整方案摘要',sections:[{id:'goals',title:'目标',body:'保留旧版'}],updatedAt:'2026-12-29',artifactReady:true};
    const latest={...receipt,plan,dialogue:{sessionId:receipt.id,status:'ready' as const,turns:[]}};
    const pick={reviewId:receipt.id,planRevision:2,planSha256:plan.sha256};
    expect(planSelection(latest,pick,[])).toEqual({...pick,suggestionIds:[]});
    expect(planSelection(latest,{...pick,planRevision:1},['s1'])).toBeUndefined();
    expect(planSelection(latest,{...pick,planSha256:'e'.repeat(64)},['s1'])).toBeUndefined();
    expect(planSelection({...latest,dialogue:{...latest.dialogue,status:'running'}},pick,[])).toBeUndefined();
    expect(planSelection({...latest,plan:{...plan,artifactReady:false}},pick,[])).toBeUndefined();
    expect(freezeDraftIntent(requestId,'',planSelection(latest,pick,[])).selection).toEqual({...pick,suggestionIds:[]});
  });
  it('修订反馈只走显式同会话 POST 并准确绑定所看到的版本和哈希',async()=>{
    const fetch=fetchFixture();
    const request={reviewId:receipt.id,requestId,expectedPlanRevision:2,expectedPlanSha256:'d'.repeat(64),message:'请补充验收'};
    await sendIterationFeedback('parent',request);
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/runs/parent/iteration-review/dialogue');
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({...request,authorized:true});
    const m=new Map<string,string>();vi.stubGlobal('localStorage',{getItem:(k:string)=>m.get(k),setItem:(k:string,v:string)=>m.set(k,v)});
    const plan={reviewId:receipt.id,planRevision:3,planSha256:'e'.repeat(64)};
    const draft={text:'',reviewerId:'',receiptId:receipt.id,picks:{},acceptedPlan:plan,feedbackPending:request,creating:freezeDraftIntent(requestId,'',{...plan,suggestionIds:[]})};
    expect(storeComposer('parent',baseline.commit,'v1',draft)).toBe(true);
    expect(readComposer('parent',baseline.commit,'v1').feedbackPending).toEqual(request);
    expect(readComposer('parent',baseline.commit,'v1').creating?.selection).toEqual({...plan,suggestionIds:[]});
  });
  it('关闭、刷新、换另一份交付不串草稿；只保存手写文本/勾选身份，不缓存模型输出',()=>{
    const m=new Map<string,string>();vi.stubGlobal('localStorage',{getItem:(k:string)=>m.get(k),setItem:(k:string,v:string)=>m.set(k,v),removeItem:(k:string)=>m.delete(k)});
    const created=freezeDraftIntent(requestId,' 已提交，待回执 ',{reviewId:receipt.id,suggestionIds:['s1']});
    const draft={creating:created,text:'未提交的想法',receiptId:receipt.id,reviewerId:route.id,picks:{[receipt.id]:['s1','s1']},pending:{requestId:'a',reviewerId:'r1'}};
    expect(storeComposer('parent',baseline.commit,'v1',draft)).toBe(true);
    expect(readComposer('parent',baseline.commit,'v1')).toEqual({...draft,step:2,picks:{[receipt.id]:['s1']}});
    expect(readComposer('parent',baseline.commit,'v1').creating).toEqual({requestId,goal:'已提交，待回执',selection:{reviewId:receipt.id,suggestionIds:['s1']}});
    expect(readComposer('parent',baseline.commit,'v2').text).toBe('');expect(readComposer('else',baseline.commit,'v1').text).toBe('');
    storeComposer('parent',baseline.commit,'v1',null);expect(m.size).toBe(0);
    vi.stubGlobal('localStorage',{setItem:()=>{throw Error('storage blocked')}});expect(storeComposer('parent',baseline.commit,'v1',draft)).toBe(false);
  });
});
