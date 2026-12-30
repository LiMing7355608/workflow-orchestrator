import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES, type AgentRunner } from '@orchestrator/core';
import { decisionFor, deliveryMarkdown, deliveryPlan, type FocusedReview } from '../src/meeting-delivery.js';
import { makeHumanBrief, validChairDraft } from '../src/meeting-human-brief.js';
import { customerWorkMap, receiptNote, readingVisual, selectedSteps } from '../src/meeting-reading-visual.js';
import { registerMeetingRoutes } from '../src/meeting-routes.js';
import { Meetings } from '../src/meetings.js';

const steps = ['输入书名','点开一本书','看到书放在哪层架子'];
const source = deliveryPlan.parse({
  summary:'在图书馆找到想借的书。',scope:['按书名找书','显示书架位置'],exclusions:['网上预约'],
  userFlows:[steps.join(' → ')],architecture:['在本机保存图书目录'],rollout:['先试用再开放'],
  tasks:[{id:'book',title:'查书架位置',stage:'到馆找书',owner:'馆员',objective:'通过书名找到架位',
    steps:['从目录显示架号'],dependsOn:[],artifacts:['desk.txt','查书页面'],acceptance:[{procedure:'搜索书名后点开书',expected:'看到馆藏楼层和架号'}],issueIds:[],state:'ready'}],
});
const chair = {goal:'来馆前先查哪里有这本书。',scope:['按书名找书'],excluded:['网上预约'],journey:steps,
  milestones:[{label:'找书',outcome:'能查到书架位置。',taskIds:['book']}],delivery:['能在电脑打开的查书页面'],
  flow:{source:1,steps},examples:[{taskId:'book',artifact:2,check:1}]};
const review: FocusedReview = {number:1,revision:0,phase:'delivered',reviewers:['馆员'],reviews:[{author:'馆员',approach:'先让读者能找到书。',findings:[]}],
  evidence:[],plan:source,issues:[],openIssueIds:[],investigated:[],investigations:[],verified:[],checks:[],warnings:[],outcome:'converged'};
const baseNote={suggestion:'先让读者能找到书。',reason:'读者不必一排排找。'};

it('图表从完整流程、实际范围和验收条目取值；没有百分比、日期、截图或捏造的资产',()=>{
  const draft = validChairDraft(chair,source)!;
  const b=makeHumanBrief('meeting-x','图书馆',review,deliveryMarkdown('图书馆','找书',review),draft)!;
  expect(b.visual).toMatchObject({origin:'chair',overview:chair.goal,flow:{kind:'sequence',items:steps.map(title=>({title}))},
    examples:[{title:'查书页面',action:'搜索书名后点开书',result:'看到馆藏楼层和架号'}],deliverables:['查书页面']});
  expect(b.visual!.decisions.find(d=>d.detail==='网上预约')!.status).toBe('excluded');
  expect(b.markdown).toContain('| 事项 | 内容 | 当前说法 |');
  expect(b.markdown).toContain(steps.join(' → '));expect(b.markdown).toContain('不是实机截图');
  expect(b.markdown).not.toContain('desk.txt');
  expect(validChairDraft({...chair,goal:'承诺3天完成，达成99.9%。'},source)).toBeUndefined();
  expect(validChairDraft({...chair,flow:{source:1,steps:['跳到未付费功能','已完成上线']},examples:[{taskId:'lost',artifact:1,check:1}]},source))
    .toMatchObject({goal:chair.goal,examples:[]});
  const malformed = validChairDraft({...chair,flow:'<svg/>',examples:Array(20).fill({})},source)!;
  expect(malformed.flow).toBeUndefined();expect(malformed.examples).toBeUndefined();
  expect(readingVisual(review,malformed).examples).toEqual([]); // two source artifacts, no chair pairing or named check
});

it('module hints use their exact original positions, not duplicate text or omitted references',()=>{
  const line='前端查书页面：显示可借状态';
  const plan={...source,architecture:['<img src=x>',line,line]};
  const module={kind:'frontend',title:'前端查书页面',refs:[{field:'architecture',index:3}],taskIds:[]};
  const d=validChairDraft({...chair,outline:[module]},plan)!;
  expect(readingVisual({...review,plan},d).enterprise?.outline?.[0]?.refs).toEqual([{field:'architecture',index:1}]);
  const duplicate=validChairDraft({...chair,outline:[{...module,refs:[...module.refs,...module.refs]}]},plan)!;
  expect(readingVisual({...review,plan},duplicate).enterprise?.outline).toBeUndefined();
  const suppressed=validChairDraft({...chair,outline:[{...module,refs:[{field:'architecture',index:1}]}]},plan)!;
  expect(readingVisual({...review,plan},suppressed).enterprise?.outline).toBeUndefined();
});
it('旧版本只连接同一个明确的顺序，不给独立场景、并行或条件分支强行画箭头',()=>{
  const set=(userFlows:string[])=>({...source,userFlows});
  expect(selectedSteps(set(['先输入书名，然后查看位置，最后去书架拿书。']))).toEqual(['先输入书名','然后查看位置','最后去书架拿书。']);
  expect(selectedSteps(set(['按书名找书','馆员给图书上架']))).toBeUndefined();
  expect(selectedSteps(set(['查书 → 如果有货则预约 → 付款']))).toBeUndefined();
  expect(selectedSteps(source,{source:1,steps:['输入书名','看到书放在哪层架子']})).toBeUndefined();
  expect(readingVisual({...review,plan:set(['从书架首页开始。','另一种场景是按作者找书。'])}).flow.kind).toBe('scenarios');
});

it('真实回执保留原话和条件，短句截掉“不”或自造结果不对外展示；冲突不提升为已批准',()=>{
  const noNote='不要上线网上预约。';
  expect(receiptNote({suggestion:'上线网上预约。'},noNote,[])).toBeUndefined();
  expect(receiptNote({suggestion:'<b>上线</b>'},'<b>上线</b>',[])).toBeUndefined();
  expect(receiptNote(baseNote,baseNote.suggestion + baseNote.reason,[])).toEqual(baseNote);
  expect(receiptNote({...baseNote,question:'已实测了吗？'},baseNote.suggestion + baseNote.reason,[])).toEqual(baseNote);
  expect(receiptNote({...baseNote,reason:'x'.repeat(200)},baseNote.suggestion,[])).toBeUndefined();
  const issue={id:'I-1',title:'书目来源',question:'使用哪份书目？',kind:'human' as const,impact:'blocking' as const,sources:[],input:'只使用馆内书目'};
  const pending={...review,outcome:'unresolved' as const,issues:[issue,{...issue,id:'I-2',input:undefined}],
    checks:[{issueId:issue.id,by:'馆员',taskIds:['book'],verdict:'addressed' as const,explanation:'已写入计划'},
      {issueId:issue.id,by:'采购',taskIds:['book'],verdict:'open' as const,explanation:'授权范围不确定'}],
    plan:{...source,exclusions:[...source.exclusions,'按书名找书'],tasks:source.tasks.map(t=>({...t,issueIds:['I-1']}))}};
  const visual=readingVisual(pending,validChairDraft(chair,source));
  expect(visual.decisions).toContainEqual(expect.objectContaining({status:'verify',detail:expect.stringContaining('授权范围不确定')}));
  expect(visual.decisions).toContainEqual(expect.objectContaining({status:'pending',detail:'使用哪份书目？'}));
  expect(visual.decisions).toContainEqual({topic:'范围有冲突',detail:'按书名找书',status:'verify'});
  expect(visual.milestones[0]!.conditional).toBe(true);expect(visual.examples[0]!.conditional).toBe(true);
  expect(readingVisual({...review,issues:Array.from({length:25},(_,i)=>({...issue,id:'many-'+i,input:undefined}))}).moreDecisions).toBe(3);
  const ambiguous={...source,tasks:[{...source.tasks[0]!,artifacts:['找书页','馆员页面'],acceptance:[
    {procedure:'输入书名',expected:'显示结果'},{procedure:'保存',expected:'显示成功'}]}]};
  expect(readingVisual({...review,plan:ambiguous}).examples).toEqual([]);
  expect(readingVisual({...review,plan:ambiguous},validChairDraft({...chair,examples:[{taskId:'book',artifact:1,check:1}]},ambiguous)).examples)
    .toEqual([{title:'找书页',action:'输入书名',result:'显示结果'}]);
  const mixed={...source,exclusions:['Home delivery'],scope:['按书名找书','离线运行：不依赖 CDN，出故障后看 RTO。'],
    tasks:[{...source.tasks[0]!,artifacts:['Loan desk','server.log','Home delivery'],acceptance:[{procedure:'Open server.log',expected:'Log opens'}]}]};
  const candidate={...chair,delivery:['HOME  delivery']};
  expect(validChairDraft(candidate,mixed)).toBeUndefined();
  const oldVisual=readingVisual({...review,plan:mixed});
  expect(oldVisual.examples).toEqual([]);expect(oldVisual.deliverables).toEqual(['Loan desk']);
  expect(oldVisual.terms?.map(t=>t.abbr)).toEqual(['RTO','CDN']);
  const fakePair={...chair,delivery:['Cloud enabled Loan desk'],examples:[{taskId:'book',artifact:1,check:1}]};
  const sanitized=validChairDraft(fakePair,mixed)!;
  expect(sanitized.examples).toEqual([]);
  expect(readingVisual({...review,plan:mixed},sanitized).deliverables).toEqual(['Loan desk']);
  expect(readingVisual({...review,plan:{...source,scope:['原文写的是 APIC 和 JSONL，不是这两个缩写。']}}).terms).toBeUndefined();
  expect(readingVisual({...review,plan:{...source,scope:['展品的标签上写有 HA。']}}).terms).toBeUndefined();
  const odd={...source,scope:['优惠 | <img src=x>','100%'.repeat(500)]};
  const b=makeHumanBrief('meeting-x','图书馆',{...review,plan:odd},'规格')!;
  expect(b.markdown).not.toContain('<img');expect(b.markdown).toContain('优惠 \\| ‹img');
  expect(b.visual!.decisions[1]!.detail.length).toBeLessThanOrEqual(160);
});

it('客户工作图投影保留完整分叉、汇合和受阻位置，不配对其他任务的产物或证据',()=>{
  const base=source.tasks[0]!;
  const node=(id:string,dependsOn:string[],conditional=false)=>({...base,id,title:'工作 '+id,dependsOn,state:conditional?'conditional' as const:'ready' as const,
      artifacts:['不在首期','查书页面','.env','C:/demo/input.csv'],acceptance:[{procedure:'执行 npm test',expected:'通过'},{procedure:'查询图书',expected:'显示位置'}]});
  const p={...source,architecture:['离线设备工作','api_key=dummy'],rollout:['在柜台试用','下载 https://invalid.example'],exclusions:['不在首期'],
    tasks:[node('D',['B','C']),node('B',['A'],true),node('C',['A']),node('A',[])]};
  const work=customerWorkMap({...review,plan:p})!;
  expect(work.tasks.map(t=>[t.id,t.dependsOn,t.gate])).toEqual([['D',['B','C'],'upstream'],['B',['A'],'direct'],['C',['A'],'none'],['A',[],'none']]);
  expect(work).toMatchObject({approach:['离线设备工作'],rollout:['在柜台试用'],tasks:p.tasks.map(()=>({outputs:['查书页面'],checks:2,acceptance:{action:'查询图书',expected:'显示位置'}}))});
  expect(JSON.stringify(work)).not.toMatch(/demo|\.env|api_key|不在首期|npm test/);
  expect(customerWorkMap({...review,plan:{...p,tasks:[node('A',['lost'])]}})).toBeUndefined();
  expect(customerWorkMap({...review,plan:{...p,tasks:[{...node('A',[]),title:'password=dummy'}]}})).toBeUndefined();
});

it('通过真实本机 HTTP 入口从成员回执到主持人交付；读档不重写、不额外调用模型、不改变运行和原规格',async()=>{
  // All data lives under this test-owned random directory; the desktop service and all vendor adapters are untouched.
  const root=await realpath(await mkdtemp(join(tmpdir(),'workflow-visual-http-')));
  const data=join(root,'state');
  const calls:string[]=[];
  let receivedNote:unknown;
  const runner:AgentRunner={async run(request,onChunk){
    const prompt=request.stdin ?? request.prompt ?? '';
    const tag=prompt.split('\n')[0]!;
    const c=JSON.parse(prompt.split('\n').at(-1)!);
    calls.push(tag);
    let body:unknown;
    if (tag==='WORKFLOW_MEETING_INDEPENDENT_JSON') body={approach:baseNote.suggestion+baseNote.reason,
      note:c.role.name==='馆员'?baseNote:{suggestion:'虚构回执'},findings:c.role.name==='馆员'?
        [{title:'使用范围',question:'支持网上预约吗？',impact:'blocking',kind:'human',criterion:'等用户选择',evidenceIds:['agenda']}]:[]};
    else if(tag==='WORKFLOW_MEETING_TRIAGE_JSON')body={groups:[{sourceIds:['R1-1'],title:'使用范围',question:'支持网上预约吗？'}]};
    else if(tag==='WORKFLOW_MEETING_DELIVERY_JSON'){
      receivedNote=c.independent[0].note ?? c.independent[1].note;
      body={...source,reader:chair,tasks:source.tasks.map(t=>({...t,issueIds:c.issues.map((i:{id:string})=>i.id),state:'conditional'}))};
    }else throw new Error('Unexpected model invocation: '+tag);
    const output=JSON.stringify(body);onChunk(output);return {ok:true,exitCode:0,output};
  }};
  const profile={...DEFAULT_AGENT_PROFILES.find(p=>p.id==='opencode')!,enabled:true,availability:'ready' as const};
  const svc=new Meetings(data,runner,()=>[profile],()=>{},undefined,true);
  const app=fastify({logger:false});
  try{
    await svc.load();
    const opened:string[]=[];
    registerMeetingRoutes(app,svc,()=> '测试用户',()=>undefined,()=>({}),()=>[],async path=>{opened.push(path);});
    const base=await app.listen({host:'127.0.0.1',port:0});
    const post=(url:string,data?:unknown)=>fetch(base+url,{method:'POST',...(data?{headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{})});
    const created=await post('/api/meetings',{title:'离线图书馆（模拟）',agenda:'让读者能查到书架位置。',workspaceRoot:root,mode:'manual',
      host:{agentId:'opencode'},roles:['馆员','设计'].map(name=>({agentId:'opencode',name,responsibility:'确认找书流程',prompt:''}))});
    expect(created.status).toBe(201);
    const id=(await created.json() as {id:string}).id;
    const url='/api/meetings/'+id;
    expect((await post(url+'/discuss')).ok).toBe(true);
    await vi.waitFor(()=>expect(svc.get(id).status).toBe('complete'),{timeout:8000});
    const read=await fetch(base+url);expect(read.status).toBe(200);
    const actual=await read.json() as ReturnType<Meetings['get']>;
    expect(actual.canHandoff).toBe(false);expect(actual.runHandoff).toBe('trial');
    expect(actual.humanBrief!.markdown).toContain('示例回放');
    expect(actual.humanBrief!.visual!.flow.kind).toBe('sequence');
    expect(actual.humanBrief!.receipts.members[0]!.note).toEqual(baseNote);
    expect(actual.humanBrief!.receipts.members[1]!.note).toBeUndefined();expect(receivedNote).toEqual(baseNote);
    expect(actual.focused!.reviews[0]!.note ?? actual.focused!.reviews[1]!.note).toEqual(baseNote);
    expect(svc.get(id).focused!.reviews.every((r) => !r.note)).toBe(true); // exact handoff is the one compared by run trace
    expect(actual.focused!.plan).not.toHaveProperty('reader');expect(decisionFor(actual.focused!).outcome).toBe('unresolved');
    const folder=join(root,'.workflow-orchestrator','meetings',id);
    const spec=await readFile(join(folder,'solution.md'),'utf8');
    const specFile=await fetch(base+url+'/report');expect(await specFile.text()).toBe(spec);
    const machine=await readFile(join(folder,'handoff.json'),'utf8');
    const wire=await (await fetch(base+url+'/handoff')).json();expect(wire).toEqual(JSON.parse(machine));
    expect(JSON.parse(machine).reviews[0]).not.toHaveProperty('note');
    expect(spec).not.toContain('使用流程：');expect(actual.humanBrief!.markdown).toContain('使用流程：');
    await vi.waitFor(async()=>expect((await svc.archive(id)).status).toBe('conditional'),{timeout:8000});
    const archive=(await (await fetch(base+url+'/archive')).json()) as Awaited<ReturnType<Meetings['archive']>>;
    expect(archive).toMatchObject({status:'conditional',directory:join(folder,'publication'),publication:{outcome:'conditional',revision:0,round:1}});
    expect(archive.files.map(f=>[f.kind,f.state])).toEqual([['plan','saved'],['spec','saved'],['review','saved'],['handoff','saved']]);
    expect(await readFile(join(archive.directory!,'solution.md'),'utf8')).toBe(spec);
    expect(await readFile(join(archive.directory!,'handoff.json'),'utf8')).toBe(machine);
    const planHtml=await readFile(join(archive.directory!,'project-plan.html'),'utf8');
    expect(planHtml).toContain(chair.goal);expect(planHtml).toContain('有条件交付');expect(planHtml).not.toContain('<script');
    expect(await readFile(join(archive.directory!,'review-report.html'),'utf8')).toContain('支持网上预约吗');
    const pin={reportSha256:archive.publication!.reportSha256,revision:0,round:1};
    expect((await post(url+'/archive/open-folder',{...pin,round:2})).status).toBe(409);
    expect((await post(url+'/archive/open-folder',{...pin,path:root})).status).toBe(400);
    expect((await fetch(base+url+'/archive',{headers:{Origin:'https://outside.example'}})).status).toBe(403);
    expect((await post(url+'/archive/open-folder',pin)).status).toBe(200);expect(opened).toEqual([archive.directory]);
    const sidecar=join(folder,'project-plan-v0-r1.md');const original=await readFile(sidecar,'utf8');
    expect(original).toBe(actual.humanBrief!.markdown);
    // Emulate a legitimate old, already sealed reading sidecar; GET may derive charts but must not migrate any original.
    const roomFile=join(folder,'meeting.json');
    const old=JSON.parse(await readFile(roomFile,'utf8'));delete old.humanBrief.visual;
    old.humanBrief.markdown='原本的主持人阅读稿，不许替换。';
    const oldBytes=JSON.stringify(old);await writeFile(roomFile,oldBytes);await writeFile(sidecar,old.humanBrief.markdown);
    const reload=new Meetings(data,runner,()=>[profile],()=>{},undefined,true);await reload.load();
    try{
      expect(reload.readableBrief(id)).toMatchObject({markdown:old.humanBrief.markdown,visual:{origin:'spec',flow:{kind:'sequence'}}});
      expect(await readFile(roomFile,'utf8')).toBe(oldBytes);expect(await readFile(sidecar,'utf8')).toBe(old.humanBrief.markdown);
      expect(await readFile(join(folder,'solution.md'),'utf8')).toBe(spec);expect(await readFile(join(folder,'handoff.json'),'utf8')).toBe(machine);
    }finally{await reload.close();}
    // Already published v1 charts: preserve the chair edition, and derive only a missing work map on a strict same-source match.
    const historicalVisual={...actual.humanBrief!.visual,overview:'已封存的原版摘要'};delete historicalVisual.work;delete historicalVisual.enterprise;
    old.humanBrief.visual=historicalVisual;
    for(const flavor of ['exact','reportStale','changedPlan'] as const){
      const sealed=structuredClone(old);
      if(flavor==='reportStale')sealed.reportStale=true;
      if(flavor==='changedPlan')sealed.focused.plan.tasks[0].title='不是原始任务名称';
      const bytes=JSON.stringify(sealed);await writeFile(roomFile,bytes);
      const lookup=new Meetings(data,runner,()=>[profile],()=>{},undefined,true);await lookup.load();
      try{
        const brief=lookup.readableBrief(id)!;
        expect(brief.markdown).toBe(old.humanBrief.markdown);
        const {work,enterprise,...rest}=brief.visual!;expect(rest).toEqual(historicalVisual);
        if(flavor==='exact'){expect(work?.tasks.map(t=>[t.id,t.gate])).toEqual([['book','direct']]);expect(enterprise?.taskDetails[0]?.id).toBe('book');}
        else {expect(work).toBeUndefined();expect(enterprise).toBeUndefined();}
        expect(await readFile(roomFile,'utf8')).toBe(bytes);
        expect(await readFile(sidecar,'utf8')).toBe(old.humanBrief.markdown);
        expect(await readFile(join(folder,'solution.md'),'utf8')).toBe(spec);
        expect(await readFile(join(folder,'handoff.json'),'utf8')).toBe(machine);
      }finally{await lookup.close();}
    }
    expect(calls.sort()).toEqual(['WORKFLOW_MEETING_DELIVERY_JSON','WORKFLOW_MEETING_INDEPENDENT_JSON','WORKFLOW_MEETING_INDEPENDENT_JSON','WORKFLOW_MEETING_TRIAGE_JSON']);
  }finally{await app.close();await svc.close();await rm(root,{recursive:true,force:true});}
},15000);
