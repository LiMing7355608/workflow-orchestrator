import Fastify from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {registerIterationReviews,type IterationBaseline,type IterationReviewer} from '../src/iteration-review.js';
import {PLAN_SECTIONS,frozenIterationSource,meetingIterationSource,importedIterationSource,sha256Text} from '../src/iteration-plan.js';

const baseline:IterationBaseline={runId:'signed-project',commit:'1'.repeat(40),deliveryRevision:'ceb52f33-02b6-4fdd-9835-897783b70d31',generation:1,archiveSha256:'2'.repeat(64)};
const reviewer:IterationReviewer={id:'3'.repeat(64),pin:'4'.repeat(64),agentId:'opencode',model:'fixture/new-reviewer',reasoningEffort:'high',label:'OpenCode',timeoutMs:30_000,transport:'opencode'};
const source=frozenIterationSource('原计划','真实已签收离线项目范围与验收。',{acceptance:['原版已有功能不能回退']});
const archive=new Map([['backend/service.py',Buffer.from('def active_reader_count(rows):\n    return len(rows)\n')],['docs/README.md',Buffer.from('原版运行说明\n需要保留离线能力\n')]]);
function fullReply(tag='初稿'){
  return JSON.stringify({assistantMessage:'独立公开答复：'+tag+'，仍须保留上一版验收门禁。',suggestions:[
    {title:'核对统计 '+tag,priority:'P1',category:'数据',problem:'需要验证重复读者',evidence:[{path:'backend/service.py',line:2,quote:'return len(rows)'}],
      acceptance:'逐个构造重复值样本并查验结果',rationale:'仅据文本节选提出建议'}],
    plan:{title:'智慧图书馆 V2 优化计划 '+tag,summary:'基于原版签收范围和本轮已明确反馈，制定下一版优化方案，保持所有原有功能和验收边界。',
      sections:PLAN_SECTIONS.map(id=>({id,title:'规划：'+id,body:'本节建议 '+tag+'；先冻结签收基线，按证据逐项改进，留存可复验的验收记录和回退条件。'}))}});
}
describe('versioned V2 plan and explicitly authorized human feedback',()=>{
 let dir:string,app:ReturnType<typeof Fastify>,ctx:any,invoke:ReturnType<typeof vi.fn>,service:ReturnType<typeof registerIterationReviews>;
 const baseUrl='/api/runs/'+baseline.runId+'/iteration-review',dialogueUrl=baseUrl+'/dialogue';
 function attach(){
   app=Fastify();service=registerIterationReviews(app,{get:()=>ctx,historyPath:async()=>join(dir,'history.json'),
     planArtifactPath:async(_id,reviewId)=>join(dir,reviewId+'.md'),mode:'mock',now:()=>new Date().toISOString(),invoke:(...args)=>invoke(...args)});
 }
 function request(method:'GET'|'POST',url=baseUrl,payload?:unknown){return app.inject({method,url,headers:{host:'127.0.0.1:3456'},payload:payload as any});}
 const reviewBody=(requestId=randomUUID())=>({requestId,expectedCommit:baseline.commit,deliveryRevision:baseline.deliveryRevision,agentId:reviewer.agentId,model:reviewer.model,reasoningEffort:reviewer.reasoningEffort,authorized:true});
 const fb=(review:any,message='请将统计验收改为真实数据去重对照。',requestId=randomUUID())=>({reviewId:review.id,requestId,expectedPlanRevision:review.plan.revision,expectedPlanSha256:review.plan.sha256,message,authorized:true});
 const wait=async(predicate:(x:any)=>boolean)=>{let x:any;await vi.waitFor(async()=>{x=(await request('GET')).json().review;expect(predicate(x)).toBe(true);},{timeout:5000});return x;};
 const begin=async()=>{expect((await request('POST',baseUrl,reviewBody())).statusCode).toBe(202);return wait(r=>r?.status==='completed'&&r.plan?.artifactReady);};
 beforeEach(async()=>{
   dir=await mkdtemp(join(tmpdir(),'iteration-dialogue-'));
   ctx={baseline,reviewers:[reviewer],reviewAgents:[{agentId:reviewer.agentId,label:'OpenCode',transport:'opencode'}],
     unavailableReviewers:[],facts:{title:'已签收项目'},readSnapshot:async()=>archive,readPlanSource:async()=>source,
     resolveReviewer:(choice:any)=>choice.agentId===reviewer.agentId&&choice.model===reviewer.model&&choice.reasoningEffort===reviewer.reasoningEffort?
       {reviewer}:{reason:'未配置审查模型'}};
   invoke=vi.fn(async()=>({ok:true,output:fullReply()}));attach();
 });
 afterEach(async()=>{await app.close();await rm(dir,{recursive:true,force:true,maxRetries:3});});

 it('creates a complete real-byte plan only after explicit review; source is bound, exact plan-only adoption works',async()=>{
   expect((await request('GET')).json().review).toBeUndefined();expect(invoke).not.toHaveBeenCalled();
   const r=await begin();expect(r.plan.revision).toBe(1);expect(r.plan.sections.map((x:any)=>x.id)).toEqual(PLAN_SECTIONS);
   expect(r.plan.source).toEqual(source.source);expect(r.dialogue).toMatchObject({sessionId:r.id,mode:'app-managed',status:'ready',requests:[]});
   expect(r.dialogue.turns[0]).toMatchObject({role:'assistant',requestId:r.id,planRevision:1});
   const md=await readFile(r.plan.artifactPath,'utf8');expect(sha256Text(md)).toBe(r.plan.sha256);expect(md).toContain('未批准、未执行');
   expect(await service.editions(baseline.runId)).toMatchObject([{sourceRunId:baseline.runId,reviewId:r.id,plan:{sha256:r.plan.sha256,artifactReady:true},markdown:md}]);
   expect(invoke).toHaveBeenCalledTimes(1);
   const imported=importedIterationSource(md,r.plan.sha256,'本版已导入计划',1);
   expect(imported.source).toMatchObject({kind:'iteration-plan',sha256:r.plan.sha256,verified:true});
   expect(()=>importedIterationSource(md+'changed',r.plan.sha256,'本版已导入计划',1)).toThrow();

   expect(invoke.mock.calls[0]?.[2]).toContain('originalPlanSource');
   await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[],planRevision:1,planSha256:'a'.repeat(64)})).rejects.toMatchObject({code:'iteration_review_plan_stale'});
   const selected=await service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[],planRevision:1,planSha256:r.plan.sha256});
   expect(selected.planImport?.markdown).toBe(md);expect(selected.text).toContain(md);expect(selected.provenance).toMatchObject({planRevision:1,planSha256:r.plan.sha256,planSourceSha256:source.source.sha256,suggestionIds:[]});
 });
 it('one feedback intent creates V2 revision, preserves context and original plan artifact path, replays exact UUID after restart',async()=>{
   const r=await begin();let release!:()=>void;const hold=new Promise<void>(res=>release=res);
   invoke.mockImplementationOnce(async(_ctx,agent,prompt,_,_signal)=>{
     expect(agent).toMatchObject({id:reviewer.id,model:reviewer.model,reasoningEffort:'high',pin:reviewer.pin});
     expect(prompt).toContain('请将统计验收改为真实数据去重对照。');
     expect(prompt).toContain('独立公开答复：初稿');expect(prompt).toContain(r.plan.sha256);
     expect(prompt).toContain('当前优化稿');
     await hold;return {ok:true,output:fullReply('按人类意见修订')};
   });
   const b=fb(r);expect((await request('POST',dialogueUrl,b)).statusCode).toBe(202);
   const running=(await request('GET')).json().review;expect(running.dialogue.status).toBe('running');expect(running.plan.sha256).toBe(r.plan.sha256);
   expect(running.dialogue.turns.at(-1)).toMatchObject({role:'user',requestId:b.requestId,text:b.message});
   expect((await request('POST',dialogueUrl,b)).statusCode).toBe(202);
   expect((await request('POST',dialogueUrl,{...b,message:'不同意见'})).statusCode).toBe(409);
   await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[],planRevision:1,planSha256:r.plan.sha256})).rejects.toThrow();
   release();const next=await wait(x=>x?.dialogue?.status==='ready'&&x.plan.revision===2&&x.plan.artifactReady);
   expect(next.id).toBe(r.id);expect(next.dialogue.sessionId).toBe(r.id);
   expect(next.dialogue.requests[0]).toMatchObject({requestId:b.requestId,status:'completed',baseRevision:1,baseSha256:r.plan.sha256,resultingRevision:2});
   expect(next.dialogue.turns.at(-1)).toMatchObject({role:'assistant',requestId:b.requestId,planRevision:2});expect(next.dialogue.versions.map((v:any)=>v.revision)).toEqual([1,2]);
   expect(next.plan.artifactPath).toBe(r.plan.artifactPath);expect(next.plan.sha256).not.toBe(r.plan.sha256);
   const md=await readFile(next.plan.artifactPath,'utf8');expect(sha256Text(md)).toBe(next.plan.sha256);expect(md).toContain('按人类意见修订');
   expect(invoke).toHaveBeenCalledTimes(2);
   expect((await request('POST',dialogueUrl,b)).statusCode).toBe(200);
   await app.close();attach();const reopened=(await request('GET')).json().review;expect(reopened).toEqual(next);
   expect((await request('POST',dialogueUrl,b)).statusCode).toBe(200);expect(invoke).toHaveBeenCalledTimes(2);
   const stale=await request('POST',dialogueUrl,fb(r,'其他意见'));expect(stale.statusCode).toBe(409);expect(stale.json().error).toBe('iteration_review_plan_stale');
   await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[],planRevision:1,planSha256:r.plan.sha256})).rejects.toThrow();
   const selected=await service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[next.suggestions[0].id],planRevision:2,planSha256:next.plan.sha256});
   expect(selected.text).toContain(md);expect(selected.provenance).toMatchObject({planRevision:2,planSha256:next.plan.sha256,planSourceSha256:source.source.sha256});
 });
 it('failed, malformed or changed-route feedback cannot replace prior plan; old valid plan is still explicitly adoptable',async()=>{
   const first=await begin();
   invoke.mockResolvedValueOnce({ok:false,error:'选定客户端额度不足，未重试。'});
   const b=fb(first);expect((await request('POST',dialogueUrl,b)).statusCode).toBe(202);
   const failed=await wait(r=>r?.dialogue.status==='failed');
   expect(failed.plan.sha256).toBe(first.plan.sha256);expect(failed.dialogue.turns.filter((t:any)=>t.role==='assistant')).toHaveLength(1);
   expect(failed.dialogue.requests[0]).toMatchObject({requestId:b.requestId,status:'failed'});expect((await request('POST',dialogueUrl,b)).statusCode).toBe(200);
   expect((await service.selection(baseline.runId,baseline.commit,{reviewId:first.id,suggestionIds:[],planRevision:1,planSha256:first.plan.sha256})).planImport?.sha256).toBe(first.plan.sha256);
   const original=ctx.resolveReviewer;ctx={...ctx,resolveReviewer:()=>({reviewer:{...reviewer,pin:'9'.repeat(64)}})};
   const blocked=await request('POST',dialogueUrl,fb(first,'请补充部署'));expect(blocked.statusCode).toBe(409);expect(blocked.json().error).toBe('iteration_review_model_changed');
   ctx={...ctx,resolveReviewer:original};invoke.mockResolvedValueOnce({ok:true,output:'{"suggestions":[]}'});
   expect((await request('POST',dialogueUrl,fb(first,'再核验验收'))).statusCode).toBe(202);
   const invalid=await wait(r=>r?.dialogue.requests.length===2&&r.dialogue.status==='failed');
   expect(invalid.plan.sha256).toBe(first.plan.sha256);expect(invoke).toHaveBeenCalledTimes(3);
 });
 it('interrupted feedback remains truthful after restart, no automatic resubmit or replaced prior plan',async()=>{
   const r=await begin();
   invoke.mockImplementationOnce(async(_c,_r,_p,_id,signal)=>{await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));return {ok:false,error:'cancelled'};});
   const b=fb(r);expect((await request('POST',dialogueUrl,b)).statusCode).toBe(202);
   await app.close();attach();
   const after=(await request('GET')).json().review;expect(after.dialogue).toMatchObject({sessionId:r.id,status:'interrupted',requests:[{requestId:b.requestId,status:'interrupted'}]});
   expect(after.plan.sha256).toBe(r.plan.sha256);expect((await request('POST',dialogueUrl,b)).statusCode).toBe(200);expect(invoke).toHaveBeenCalledTimes(2);
 });
 it('rejects missing source, partial initial plan and unknown user-modified artifact without overwriting',async()=>{
   const original=ctx.readPlanSource;ctx={...ctx,readPlanSource:async()=>{throw Error('tampered source');}};
   expect((await request('POST',baseUrl,reviewBody())).statusCode).toBe(409);expect(invoke).not.toHaveBeenCalled();
   ctx={...ctx,readPlanSource:original};invoke.mockResolvedValueOnce({ok:true,output:'{"suggestions":[]}'});
   expect((await request('POST',baseUrl,reviewBody())).statusCode).toBe(202);
   const failed=await wait(r=>r?.status==='failed');expect(failed.plan).toBeUndefined();
   const r=await begin();
   await writeFile(r.plan.artifactPath,'用户修改了真实文件');
   expect((await request('GET')).json().review.plan.artifactReady).toBe(false);
   expect((await request('POST',dialogueUrl,fb(r))).statusCode).toBe(409);expect(await readFile(r.plan.artifactPath,'utf8')).toBe('用户修改了真实文件');
   await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[],planRevision:1,planSha256:r.plan.sha256})).rejects.toMatchObject({code:'iteration_review_plan_artifact'});
 });
});

it('extracts only a journal-bound original meeting project plan, excludes unrelated private evidence and fails on byte drift',()=>{
 const raw=JSON.stringify({mode:'trial',meetings:[{meetingId:'m1',title:'原版立项',review:{evidence:'PRIVATE_CONVERSATION',plan:{summary:'上一版完整的计划',scope:['离线'],exclusions:['生产上线'],
   userFlows:['打开项目'],architecture:['SQLite'],rollout:['后续'],tasks:[{title:'实现离线',objective:'完成明确目标',acceptance:[{procedure:'操作',expected:'正确'}],private:'PRIVATE_TASK'}]}}}]});
 const result=meetingIterationSource(raw,sha256Text(raw),['m1'],'trial');expect(result.source).toMatchObject({kind:'meeting-plan',verified:true,sha256:sha256Text(raw),title:'原版立项'});
 expect(result.excerpt).toContain('上一版完整的计划');expect(result.excerpt).not.toContain('PRIVATE');
 expect(()=>meetingIterationSource(raw+' ',sha256Text(raw),['m1'],'trial')).toThrow();
 expect(()=>meetingIterationSource(raw,sha256Text(raw),['unlinked'],'trial')).toThrow();
});
