import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AGENT_PROFILES, type AgentRunner } from '@orchestrator/core';
import { deliveryMarkdown, deliveryPlan, type FocusedReview } from '../src/meeting-delivery.js';
import { makeHumanBrief, reportDigest } from '../src/meeting-human-brief.js';
import { Meetings, createMeetingSchema, updateMeetingSchema } from '../src/meetings.js';

const id = 'meeting-abc';
const task = (name: string, dependsOn: string[] = []) => ({ id: name, title: '制作入口', stage: '试读', owner: '编辑',
  objective: '先在手机打开目录。', steps: ['核对内部索引注释 PRIVATE-NOTE'], dependsOn, artifacts: ['目录页'],
  acceptance: [{ procedure: '从首页点入', expected: '出现目录' }], issueIds: [], state: 'ready' as const });
const plan = deliveryPlan.parse({ summary: '不联网也能在手机上找到书。', scope: ['书架和目录'], exclusions: ['远程借阅'],
  userFlows: ['点开书架，选一本书。'], architecture: ['使用本地数据'], rollout: ['分段发布'],
  tasks: [{ ...task('A'), state: 'conditional' }, task('B',['A'])] });
const review: FocusedReview = { revision: 4, number: 3, phase: 'delivered', reviewers: ['编辑','设计'],
  reviews: [{ author: '编辑', approach: '私人发言不能当作项目正文。', findings: [] }], evidence: [],
  plan, issues: [{ id: 'I-a', title: '数据授权', question: '是否使用公开书目？', kind: 'human', impact: 'blocking', sources: [] }],
  openIssueIds: ['I-a'], investigations: [], investigated: [], verified: [], checks: [], warnings: [], outcome: 'unresolved' };
const copy = { goal: '让读者在地铁上也能找到下一本书。', scope: ['离线书架'], excluded: [], journey: ['读者打开目录，看到自己的书。'],
  experience: ['书架先显示最近阅读。'], milestones: [{ label: '拿到第一版', outcome: '可以无网翻看。', taskIds: ['B'] }], delivery: ['可试用的离线目录'] };
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root,{ recursive:true,force:true }); });
it('切换非回放客户端后独立求解的新轮不继承旧演示状态，但裁决复用仍保留来源；文件冲突不阻断执行规格', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'workflow-reader-runner-switch-')));
  roots.push(root);
  const data = join(root,'data');
  const profile = { ...DEFAULT_AGENT_PROFILES.find((a) => a.id === 'opencode')!,
    enabled:true, availability:'ready' as const };
  let requireChoice = true;
  let independent = 0;
  const fake: AgentRunner = { async run(request,onChunk) {
    const source = request.stdin ?? request.prompt ?? '';
    const input = JSON.parse(source.split('\n').at(-1)!);
    let value: unknown;
    switch (source.split('\n')[0]) {
      case 'WORKFLOW_MEETING_INDEPENDENT_JSON':
        independent += 1;
        value = { approach:'使用公开书目制作离线书架。', findings: requireChoice && input.role.name === '编辑' ?
          [{ title:'书目来源',question:'公开书目可否使用？',impact:'blocking',kind:'human',criterion:'由用户确认书目来源。',evidenceIds:['agenda'] }] : [] };
        break;
      case 'WORKFLOW_MEETING_TRIAGE_JSON': value={groups:[{sourceIds:['R1-1'],title:'书目来源',question:'公开书目可否使用？'}]};break;
      case 'WORKFLOW_MEETING_INVESTIGATE_JSON':
        value={findings:input.issues.map(({id:issueId}:{id:string})=>({issueId,analysis:'用户已确认书目。',revision:'仅离线使用公开书目。',evidenceIds:['agenda']}))};break;
      case 'WORKFLOW_MEETING_VERIFY_JSON':
        value={checks:input.issues.map(({id:issueId}:{id:string})=>({issueId,verdict:'addressed',taskIds:['A'],explanation:'验收步骤已涵盖。'}))};break;
      case 'WORKFLOW_MEETING_DELIVERY_JSON':
        value={...plan,tasks:[{...task('A'),issueIds:input.issues.map((i:{id:string})=>i.id),
          state:input.issues.some((issue:{input?:string})=>!issue.input)?'conditional':'ready'}],
          reader:{...copy,milestones:[{...copy.milestones[0]!,taskIds:['A']}]}};
        break;
      default: throw new Error('unexpected protocol');
    }
    const output=JSON.stringify(value);
    onChunk(output);
    return {ok:true,exitCode:0,output};
  }};
  const service = (replay:boolean) => new Meetings(data,fake,()=>[profile],()=>{},undefined,replay);
  const settings = {title:'离线书架',agenda:'设计离线书架。',mode:'manual',host:{agentId:'opencode'},
    roles:['编辑','设计'].map(name=>({agentId:'opencode',name,responsibility:'确认体验与合法素材',prompt:''}))};
  const complete = async (svc:Meetings,id:string) => {
    await svc.start(id,'discuss');
    await vi.waitFor(()=>expect(svc.get(id).status).toBe('complete'),{timeout:5000});
    await svc.close();
    return svc.get(id);
  };
  const replay = service(true);
  await replay.load();
  const made=await replay.create(createMeetingSchema.parse({...settings,workspaceRoot:root}));
  const mid=made.id;
  const first=await complete(replay,mid);
  const firstBrief=first.humanBrief!;
  expect(firstBrief.fileState).toBe('sealed');
  expect(firstBrief.markdown).toContain('示例回放');
  expect(first.runHandoff).toBe('trial');
  const archive1=await replay.archive(mid);expect(archive1.status).toBe('conditional');expect(archive1.publication?.round).toBe(1);
  expect(independent).toBe(2);
  const live=service(false);
  await live.load();
  const ballot=live.get(mid).adjudications![0]!;
  await live.adjudicate(mid,'用户',{batchId:ballot.id,answers:ballot.questions.map(({id:questionId})=>({questionId,text:'只使用公开书目。'}))});
  const second=await complete(live,mid);
  expect(second.humanBrief!.markdown).toContain('示例回放');
  expect(second.runHandoff).toBe('confirmed');
  const archive2=await live.archive(mid);expect(archive2.status).toBe('ready');expect(archive2.directory).toBe(archive1.directory);expect(archive2.publication?.round).toBe(2);
  expect(independent).toBe(2);
  await live.configure(mid,updateMeetingSchema.parse({...settings,revision:second.revision}));
  const protectedArchive=await live.archive(mid);expect(protectedArchive.status).toBe('protected');expect(protectedArchive.publication).toEqual(archive2.publication);
  requireChoice=false;
  const folder=join(root,'.workflow-orchestrator','meetings',mid);
  const conflict=join(folder,'project-plan-v1-r3.md');
  await writeFile(conflict,'我的独立笔记，切勿覆盖。');
  const third=await complete(live,mid);
  expect(independent).toBe(4);
  expect(third.humanBrief).toMatchObject({round:3,revision:1,fileState:'embedded'});
  expect(third.humanBrief!.markdown).not.toContain('示例回放');
  expect(third.runHandoff).toBe('confirmed');
  const archive3=await live.archive(mid);expect(archive3.status).toBe('ready');expect(archive3.directory).toBe(archive2.directory);expect(archive3.publication?.round).toBe(3);
  expect(await readFile(conflict,'utf8')).toBe('我的独立笔记，切勿覆盖。');
  expect(await readFile(join(folder,'project-plan-v0-r1.md'),'utf8')).toBe(firstBrief.markdown);
  expect(await readFile(join(folder,'project-plan-v0-r2.md'),'utf8')).toBe(second.humanBrief!.markdown);
  const recovered=service(false);
  await recovered.load();
  expect(recovered.readableBrief(mid)).toEqual(third.humanBrief);
  expect((await recovered.archive(mid)).publication).toEqual(archive3.publication);
});

describe('主持人交付的用户计划与机器规格相互独立', () => {
  it('封存时使用真实回执、裁决和依赖，不把主持人正文/私下建议当作授权', () => {
    const raw = deliveryMarkdown('书架','读者找书',review);
    const b = makeHumanBrief(id,'书架',review,raw,copy)!;
    expect(b).toMatchObject({ version:1, meetingId:id, revision:4, round:3, mode:'chair', reportSha256:reportDigest(raw) });
    expect(b.markdown).toContain(copy.goal);
    expect(b.markdown).toContain(copy.experience[0]);
    expect(b.markdown).toContain('可以无网翻看。（有前置条件）');
    expect(b.markdown).toContain('是否使用公开书目？');
    expect(b.markdown).toContain('依据 1/2 份有效独立意见');
    expect(b.markdown).not.toMatch(/PRIVATE-NOTE|私人发言|上游：|已通过验收/);
    expect(raw).toContain('PRIVATE-NOTE');
    expect(raw).not.toContain(copy.goal);
  });
  it('无效主持文案降级为明确标记的原规格摘要；没有主持计划或尚未交付则不造文档', () => {
    for (const invalid of [undefined, { ...copy, goal: '\n' }, { ...copy, milestones:[{ ...copy.milestones[0]!,taskIds:['missing'] }] }]) {
      const b = makeHumanBrief(id,'书架',review,'实际规格',invalid)!;
      expect(b.mode).toBe('derived');
      expect(b.markdown).toContain('不是新的主持人发言');
      expect(b.markdown).not.toContain(copy.goal);
    }
    expect(makeHumanBrief(id,'书架',{...review,phase:'verification'},'实际规格',copy)).toBeUndefined();
    expect(makeHumanBrief(id,'书架',{...review,plan:undefined},'实际规格',copy)).toBeUndefined();
    expect(makeHumanBrief(id,'书架',review,'',copy)).toBeUndefined();
  });
  it('回复裁决和复验回执分别记录，不将用户裁决误标为实测', () => {
    const done: FocusedReview = {...review,issues:[{...review.issues![0]!,input:'只用公开书目。'}],
      checks:[{issueId:'I-a',by:'设计',verdict:'open',taskIds:['A'],explanation:'仍待查目录。'}]};
    const b=makeHumanBrief(id,'书架',done,'原规格',copy)!;
    expect(b.markdown).toContain('你已确认的选择');
    expect(b.markdown).toContain('只用公开书目。');
    expect(b.markdown).toContain('执行前提');
    expect(b.markdown).toContain('1 项争议有可追溯的复验回执。');
    expect(b.markdown).toContain('前置条件：仍待查目录。');
    expect(b.receipts).toMatchObject({to:'chair',members:[{role:'编辑',independent:'returned'},{role:'设计',independent:'missing',verifications:['I-a']}]});
    expect(b.markdown).not.toContain('## 需要你决定');
  });
  it('旧档只读摘要必须逐字对应已交付原件；旧档、被取消/失效记录不会被悄悄改写', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-reader-legacy-')));
    roots.push(root);
    const dir = join(root,'.workflow-orchestrator','meetings',id);
    const data = join(root,'data');
    await mkdir(join(data,'meetings'),{recursive:true});
    await mkdir(dir,{recursive:true});
    await writeFile(join(data,'meetings',id+'.json'),JSON.stringify({root}));
    const raw = deliveryMarkdown('书架','读者找书',review);
    await writeFile(join(dir,'solution.md'),raw);
    const filename = join(dir,'meeting.json');
    const old = {id,title:'书架',agenda:'读者找书',workspaceRoot:root,revision:4,round:3,status:'complete',
      report:raw.trimEnd(),reportOutcome:'unresolved',focused:review,roles:[],turns:[],messages:[],adjudications:[]};
    for (const [overrides,expected] of [
      [{},true], [{revision:5},false], [{report:'旧档中的不同正文'},false],
      [{status:'paused',reportStale:true},false], [{focused:undefined},false],
    ] as const) {
      const encoded = JSON.stringify({...old,...overrides});
      await writeFile(filename,encoded);
      const service = new Meetings(data,{run:async()=>{throw new Error('读档不应调用模型');}},()=>[],()=>{});
      await service.load();
      const b=service.readableBrief(id);
      expect(Boolean(b)).toBe(expected);
      if (b) { expect(b.mode).toBe('derived'); expect(b.markdown).toContain('历史规格的只读摘要'); }
      expect(await readFile(filename,'utf8')).toBe(encoded);
      expect(await readFile(join(dir,'solution.md'),'utf8')).toBe(raw);
      await expect(readFile(join(dir,'project-plan-v4-r3.md'))).rejects.toMatchObject({code:'ENOENT'});
    }
  });
});
