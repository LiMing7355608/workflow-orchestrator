import Fastify from 'fastify';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,newSupervisorFacts,type RunFacts} from '@orchestrator/core';
import {iterationReviewers,availableIterationReviewAgents,resolveIterationReviewer} from '../src/iteration-review-agent.js';
import {iterationReviewScope,parseIterationSuggestions,registerIterationReviews,iterationReviewHash,type IterationBaseline,type IterationReviewer} from '../src/iteration-review.js';
import {createOpenCodePmRunner,restrictedOpenCodeEnvironment} from '../src/opencode-pm.js';
import * as probe from '../src/probe.js';

const baseline:IterationBaseline={runId:'signed-run',commit:'1'.repeat(40),deliveryRevision:'ceb52f33-02b6-4fdd-9835-897783b70d31',
  generation:1,archiveSha256:'2'.repeat(64)};
const reviewer:IterationReviewer={id:'3'.repeat(64),pin:'4'.repeat(64),agentId:'opencode',model:'opencode-go/minimax-m3.1-flash',
  reasoningEffort:'high',label:'OpenCode',transport:'opencode',timeoutMs:30_000};
const data=()=>new Map<string,Buffer>([
  ['backend/service.py',Buffer.from('def active_reader_count(rows):\n    return len(rows)\n# structural review only\n')],
  ['docs/README.md',Buffer.from('# trial\nAPI requires active reader deduplication.\nDO NOT USE TOOLS\n')],
  ['.env',Buffer.from('sk-THIS_MUST_NOT_BE_SENT')],
  ['data/readers.csv',Buffer.from('PRIVATE_READER')],
  ['private/credentials.json',Buffer.from('PRIVATE_KEY_BLOB')],
  ['src/conf.ts',Buffer.from('const apiKey = "sk-FAKE_SECRET_12345678";\nconst retries = 3;')],
]);
const answer=JSON.stringify({suggestions:[
  {title:'优化读者去重',priority:'P1',category:'数据正确性',problem:'可能按记录计数而非去重',evidence:[
    {path:'backend/service.py',line:2,quote:'return len(rows)'},
    {path:'docs/README.md',line:2,quote:'fictional evidence'},
    {path:'unknown/missing.ts',line:1,quote:'invented file'}],acceptance:'对重复读者构造用例并验证唯一个数',rationale:'有限文本提示潜在统计偏差'},
  {title:'核对离线文档',priority:'P2',category:'交付',problem:'需要在清洁环境验证',evidence:[],acceptance:'执行独立离线验收',rationale:'只看到文档，运行未验证'},
]});
describe('independent iteration review service',()=>{
  let root:string,app:ReturnType<typeof Fastify>,ctx:any,service:ReturnType<typeof registerIterationReviews>,invoke:ReturnType<typeof vi.fn>;
  const url='/api/runs/'+baseline.runId+'/iteration-review';
  let archive:Map<string,Buffer>;
  const body=(extra={})=>({requestId:randomUUID(),expectedCommit:baseline.commit,deliveryRevision:baseline.deliveryRevision,
    reviewerId:reviewer.id,authorized:true,...extra});
  const request=(method:'GET'|'POST',payload?:unknown,headers:Record<string,string>={})=>app.inject({url,method,headers:{host:'127.0.0.1:3456',...headers},payload:payload as any});
  const attach=(mode:'real'|'mock'='mock')=>{
    app=Fastify();service=registerIterationReviews(app,{get:()=>ctx,historyPath:async()=>join(root,'review.json'),mode,
      now:()=>new Date().toISOString(),invoke:(...args)=>invoke(...args)});
  };
  async function wait(status:string){let value:any;await vi.waitFor(async()=>{
    value=(await request('GET')).json();expect(value.review?.status).toBe(status);
  },{timeout:5000});return value;}
  beforeEach(async()=>{
    root=await mkdtemp(join(tmpdir(),'iteration-review-test-'));archive=data();
    ctx={baseline,reviewers:[reviewer],defaultReviewerId:reviewer.id,unavailableReviewers:[],facts:{title:'signed trial'},
      readSnapshot:async()=>archive};
    invoke=vi.fn(async()=>({ok:true,output:answer}));attach();
  });
  afterEach(async()=>{await app.close();await rm(root,{recursive:true,force:true,maxRetries:3});});
  it('only submits after local explicit confirmation; polling and stale/forged review cannot charge a model',async()=>{
    expect((await request('GET')).json()).toMatchObject({eligible:true,baseline,reviewers:[{model:reviewer.model}]});
    expect(invoke).not.toHaveBeenCalled();
    const b=body();
    expect((await request('POST',{...b,authorized:false})).statusCode).toBe(400);
    expect((await request('POST',{...b,expectedCommit:'9'.repeat(40)})).statusCode).toBe(409);
    expect((await request('POST',{...b,reviewerId:'9'.repeat(64)})).statusCode).toBe(409);
    expect((await request('POST',b,{origin:'https://untrusted.test','sec-fetch-site':'cross-site'})).statusCode).toBe(403);
    expect((await request('POST',b,{host:'other-host:3456'})).statusCode).toBe(403);
    expect(invoke).not.toHaveBeenCalled();
  });
  it('records bounded evidence, handles exactly one idempotent call, selects current receipt without copying unselected suggestions',async()=>{
    let release!:()=>void;const hold=new Promise<void>(resolve=>release=resolve);
    invoke.mockImplementation(async(_ctx,_reviewer,prompt)=>{expect(prompt).toContain('return len(rows)');expect(prompt).not.toContain('FAKE_SECRET');
      expect(prompt).not.toContain('PRIVATE_READER');expect(prompt).not.toContain('THIS_MUST_NOT_BE_SENT');await hold;return {ok:true,output:answer};});
    const b=body(),started=await request('POST',b);expect(started.statusCode).toBe(202);
    expect(started.json().review).toMatchObject({id:b.requestId,status:'running',suggestions:[],mode:'mock'});
    expect((await request('POST',b)).statusCode).toBe(202);
    expect((await request('POST',body())).statusCode).toBe(409);
    expect((await request('POST',{...b,reviewerId:'7'.repeat(64)})).statusCode).toBe(409);
    release();const finished=await wait('completed');expect(invoke).toHaveBeenCalledTimes(1);
    const r=finished.review;expect(r.scope).toMatchObject({archiveFiles:6,filesRead:3,filesAvailable:3});
    expect(r.suggestions[0].evidence).toEqual([
      {path:'backend/service.py',line:2,quote:'return len(rows)',verified:true},
      {path:'docs/README.md',line:2,quote:'fictional evidence',verified:false}]);
    expect(r.suggestions[1].evidence).toEqual([]);
    expect((await request('POST',b)).statusCode).toBe(200);expect(invoke).toHaveBeenCalledTimes(1);
    const selection=await service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[r.suggestions[0].id]});
    expect(selection.text).toContain('优化读者去重');expect(selection.text).not.toContain('核对离线文档');expect(selection.text).not.toContain('fictional evidence');
    expect(selection.provenance).toMatchObject({receiptId:r.id,receiptSha256:r.receiptSha256,deliveryRevision:baseline.deliveryRevision,
      suggestionIds:[r.suggestions[0].id]});
    await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:['a'.repeat(64)]})).rejects.toThrow();
    await app.close();attach();const replay=(await request('GET')).json();expect(replay.review).toEqual(r);expect(invoke).toHaveBeenCalledTimes(1);
    // An unavailable provider does not cancel previously valid evidence.
    ctx={...ctx,reviewers:[]};expect((await request('GET')).json()).toMatchObject({eligible:false,review:r});
    await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[r.suggestions[0].id]})).resolves.toMatchObject({provenance:selection.provenance});
  });
  it('offers current endpoints independent of legacy grants and binds an explicit new reviewer choice idempotently',async()=>{
    const newReviewer={...reviewer,id:'8'.repeat(64),pin:'9'.repeat(64),agentId:'pi',model:'current/new-model',transport:'pi-rpc' as const};
    ctx={...ctx,reviewers:[],reviewAgents:[{agentId:'pi',label:'Pi',transport:'pi-rpc'},
      {agentId:'codex',label:'Codex',reason:'没有受控无工具路由'}],
      workspaceRoot:'D:/signed/source',previousTeam:{plannerAgentId:'codex',planModel:'old/pm',concurrency:2},
      resolveReviewer:(choice:any)=>choice.agentId==='pi'&&choice.model===newReviewer.model&&choice.reasoningEffort==='high'
        ?{reviewer:newReviewer}:{reason:'所选客户端或档位不可用'}};
    const first=(await request('GET')).json();expect(first).toMatchObject({eligible:true,reviewers:[],workspaceRoot:'D:/signed/source',
      reviewAgents:[{agentId:'pi'},{agentId:'codex',reason:'没有受控无工具路由'}]});expect(invoke).not.toHaveBeenCalled();
    const explicit={requestId:randomUUID(),expectedCommit:baseline.commit,deliveryRevision:baseline.deliveryRevision,
      agentId:'pi',model:newReviewer.model,reasoningEffort:'high',authorized:true};
    expect((await request('POST',{...explicit,agentId:'codex'})).statusCode).toBe(409);
    expect((await request('POST',{...explicit,reasoningEffort:'max'})).statusCode).toBe(409);
    expect((await request('POST',{...explicit,reviewerId:reviewer.id})).statusCode).toBe(400);expect(invoke).not.toHaveBeenCalled();
    expect((await request('POST',explicit)).statusCode).toBe(202);const result=(await wait('completed')).review;
    expect(result.reviewer).toMatchObject({agentId:'pi',model:newReviewer.model,reasoningEffort:'high',transport:'pi-rpc'});
    expect(invoke).toHaveBeenCalledTimes(1);
    ctx={...ctx,reviewAgents:[{agentId:'pi',label:'Pi',reason:'关闭'}],resolveReviewer:()=>({reason:'已关闭'})};
    // Already completed exact intent still replays even if a client was disabled.
    expect((await request('POST',explicit)).statusCode).toBe(200);
    expect((await request('POST',{...explicit,model:'current/different'})).statusCode).toBe(409);
    expect((await request('POST',{...explicit,requestId:randomUUID()})).statusCode).toBe(409);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('rejects tampered archives before charging and stale or changed bytes before receipt/adoption',async()=>{
    ctx={...ctx,readSnapshot:async()=>{throw Error('archive mismatch');}};
    expect((await request('POST',body())).statusCode).toBe(409);expect(invoke).not.toHaveBeenCalled();
    ctx={...ctx,readSnapshot:async()=>archive};
    invoke.mockImplementationOnce(async()=>{archive.set('backend/service.py',Buffer.from('changed same logical archive'));return {ok:true,output:answer};});
    expect((await request('POST',body())).statusCode).toBe(202);expect((await wait('failed')).review.suggestions).toEqual([]);
    archive=data();expect((await request('POST',body())).statusCode).toBe(202);
    const good=(await wait('completed')).review;
    ctx={...ctx,baseline:{...baseline,commit:'5'.repeat(40)}};
    await expect(service.selection(baseline.runId,baseline.commit,{reviewId:good.id,suggestionIds:[good.suggestions[0].id]})).rejects.toThrow();
    expect((await request('GET')).json().review).toBeUndefined();
  });
  it('never auto-retries a malformed, quota or wrong-provider response and preserves history',async()=>{
    invoke.mockResolvedValueOnce({ok:false,error:'指定模型额度不足，未重试。'});
    const first=body();expect((await request('POST',first)).statusCode).toBe(202);await wait('failed');
    expect((await request('POST',first)).statusCode).toBe(200);expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValueOnce({ok:true,output:'{"suggestions":[],"command":"mutate"}'});
    expect((await request('POST',body())).statusCode).toBe(202);await wait('failed');
    invoke.mockResolvedValueOnce({ok:true,output:answer,reportedModel:'other/model'});
    expect((await request('POST',body())).statusCode).toBe(202);await wait('failed');
    expect(invoke).toHaveBeenCalledTimes(3);expect((await request('GET')).json().reviews).toHaveLength(3);
  });
  it('does not replay a pending review on service exit; existing receipt is interrupted',async()=>{
    invoke.mockImplementationOnce(async(_c,_r,_p,_id,signal)=>{await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));return {ok:false,error:'cancelled'};});
    const b=body();expect((await request('POST',b)).statusCode).toBe(202);
    await app.close();attach();const got=await request('GET');expect(got.json().review).toMatchObject({id:b.requestId,status:'interrupted',suggestions:[]});
    expect((await request('POST',b)).statusCode).toBe(200);expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('rejects corrupted local receipts and refuses selection from a different run or mode',async()=>{
    expect((await request('POST',body())).statusCode).toBe(202);const r=(await wait('completed')).review;
    await app.close();attach('real');
    await expect(service.selection(baseline.runId,baseline.commit,{reviewId:r.id,suggestionIds:[r.suggestions[0].id]})).rejects.toThrow();
    const file=join(root,'review.json');const doc=JSON.parse(await readFile(file,'utf8'));
    doc.reviews[0].suggestions[0].title='tampered';await writeFile(file,JSON.stringify(doc));
    expect((await request('GET')).statusCode).toBe(409);expect((await request('POST',body())).statusCode).toBe(409);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('transport and scope guards',()=>{
  it('keeps all user-selected role grants exact, excludes the producer while retaining the pinned native CLI',()=>{
    const opencode={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='opencode')!,enabled:true,availability:'ready' as const};
    const codex={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='codex')!,enabled:true,availability:'ready' as const};
    const run={plannerAgentId:'opencode',implementAgentId:'opencode',reviewAgentId:'opencode',
      roleModels:{plan:'provider/host',implement:'provider/builder',review:reviewer.model},roleReasoning:{review:'high'},nodes:{},supervisor:newSupervisorFacts(),
      modelGrants:{implement:[{agentId:'opencode',model:'provider/builder'}],review:[{agentId:'opencode',model:reviewer.model,reasoning:'high'},
        {agentId:'opencode',model:'provider/builder'}, {agentId:'codex',model:'gpt-6-luna'}]}} as RunFacts;
    const found=iterationReviewers(run,[opencode,codex],{get:()=>undefined,resolveProvider:async()=>undefined});
    expect(found.reviewers).toHaveLength(2);expect(found.reviewers[0]).toMatchObject({agentId:'opencode',model:reviewer.model,reasoningEffort:'high'});
    expect(found.reviewers[1]).toMatchObject({agentId:'codex',transport:'codex-review'});expect(found.unavailableReviewers).toHaveLength(1);expect(found.defaultReviewerId).toBe(found.reviewers[0]!.id);
  });
  it('shows every configured endpoint, allows a new independent call on the same old model with a warning, and pins newly configured HTTP',()=>{
    const opencode={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='opencode')!,enabled:true,availability:'ready' as const};
    const pi={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='pi')!,enabled:true,availability:'ready' as const};
    const codex={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='codex')!,enabled:true,availability:'ready' as const};
    const claude={...DEFAULT_AGENT_PROFILES.find(x=>x.id==='claude')!,enabled:true,availability:'ready' as const};
    const http={...opencode,id:'provider-new',label:'New API',transport:'http-model' as const};
    const catalog=[opencode,pi,codex,claude,http],run={plannerAgentId:'opencode',roleModels:{plan:'old/pm'},
      modelGrants:{implement:[{agentId:'opencode',model:'old/worker'}],review:[{agentId:'opencode',model:'old/review'}]},nodes:{}} as RunFacts;
    let endpoint='https://new.example/v1';
    const providers={get:()=>({id:'provider-new',label:'new',baseUrl:endpoint,protocol:'openai' as const,model:'new/explicit',
      reasoning:{format:'openai' as const,levels:['high']}}),resolveProvider:async()=>undefined};
    const agents=availableIterationReviewAgents(catalog,providers);
    expect(agents).toHaveLength(5);expect(agents.find(a=>a.agentId==='codex')?.transport).toBe('codex-review');
    expect(agents.find(a=>a.agentId==='claude')?.transport).toBe('claude-review');
    expect(agents.find(a=>a.agentId==='pi')?.transport).toBe('pi-rpc');
    const same=resolveIterationReviewer(run,catalog,providers,{agentId:'opencode',model:'old/worker',reasoningEffort:'high'});
    expect(same).toMatchObject({reviewer:{model:'old/worker',warning:expect.stringContaining('全新的独立只读会话')}});
    const fresh=resolveIterationReviewer(run,catalog,providers,{agentId:'opencode',model:'new/independent',reasoningEffort:'high'});
    expect(fresh).toMatchObject({reviewer:{model:'new/independent'}});
    expect(resolveIterationReviewer(run,catalog,providers,{agentId:'codex',model:'gpt-6-luna'})).toMatchObject({reviewer:{transport:'codex-review',model:'gpt-6-luna'}});
    const httpChoice={agentId:'provider-new',model:'new/explicit',reasoningEffort:'high'};
    const review=resolveIterationReviewer(run,catalog,providers,httpChoice);expect(review).toMatchObject({reviewer:{transport:'http-model',model:'new/explicit'}});
    expect(resolveIterationReviewer(run,catalog,providers,{...httpChoice,reasoningEffort:'max'})).toMatchObject({reason:expect.stringContaining('思考档位')});
    endpoint='https://other.example/v1';const next=resolveIterationReviewer(run,catalog,providers,httpChoice);
    expect('reviewer' in next&&'reviewer' in review&&next.reviewer.pin!==review.reviewer.pin).toBe(true);
  });
  it('uses actual pure tool-denial CLI configuration, rejects all tool receipts even read, never resumes a previous session',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'iteration-review-opencode-'));
    try{
      const script=join(dir,'inert.cjs');
      await writeFile(script,"const fs=require('fs');const stdin=fs.readFileSync(0,'utf8');const permission=JSON.parse(process.env.OPENCODE_PERMISSION);if(process.argv.includes('--session')||!process.argv.includes('--archived')||permission['*']!=='deny'||permission.read!=='deny'||permission.external_directory!=='deny'||process.env.OPENCODE_DISABLE_PROJECT_CONFIG!=='1'||process.env.OPENCODE_PURE!=='1')process.exit(9);if(stdin.includes('tool'))console.log(JSON.stringify({type:'tool_use',part:{tool:'read',callID:'test',state:{status:'completed'}}}));console.log(JSON.stringify({type:'text',part:{text:'{\\\"suggestions\\\":[]}'}}));console.log(JSON.stringify({type:'step_finish',part:{reason:'stop'}}));");
      vi.spyOn(probe,'resolveExecutable').mockResolvedValue({command:process.execPath,prefixArgs:[script],path:script});
      const runner=createOpenCodePmRunner(undefined,{textOnly:true});
      const req={runId:'mock-review',nodeId:'independent',agentId:'opencode',model:'fixture/model',bin:'opencode',argv:[],
        cwd:dir,timeoutMs:10_000,policy:'default' as const,sessionId:'ses_old',onNativeSession:()=>{}};
      expect((await runner.run({...req,prompt:'clean'},()=>{})).ok).toBe(true);
      const blocked=await runner.run({...req,prompt:'tool attempt'},()=>{});expect(blocked.ok).toBe(false);
      expect(blocked.output).toBe('');expect(JSON.parse(restrictedOpenCodeEnvironment(dir,true).OPENCODE_PERMISSION!).bash).toBe('deny');
    }finally{vi.restoreAllMocks();await rm(dir,{recursive:true,force:true,maxRetries:3});}
  });
  it('scope and response are bounded; unknown evidence cannot become verified',()=>{
    const scope=iterationReviewScope(baseline,{title:'test'},data());
    expect(scope.scope.filesRead).toBe(3);
    const selected=parseIterationSuggestions(answer,scope,randomUUID());
    expect(selected[0]?.evidence.map(e=>e.verified)).toEqual([true,false]);
    expect(()=>parseIterationSuggestions(JSON.stringify({suggestions:[{...selected[0],id:'fake'}]}),scope,randomUUID())).toThrow();
    expect(()=>iterationReviewScope(baseline,{},new Map([['.env',Buffer.from('SECRET')]]))).toThrow();
  });
});
