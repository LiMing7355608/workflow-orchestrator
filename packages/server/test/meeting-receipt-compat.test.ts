import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {expect,it,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,type AgentProfile,type AgentRunner,type AgentRunRequest} from '@orchestrator/core';
import {independentReview,groupIssues,decisionFor,type FocusedReview} from '../src/meeting-delivery.js';
import {readTurnJson} from '../src/text-turn.js';
import {Meetings} from '../src/meetings.js';
import {registerMeetingRoutes} from '../src/meeting-routes.js';
import {matchesOpenCodeSession} from '../src/runners/opencode-existing-session.js';

const row={title:'验收离线索引',kind:'design',impact:'material',criterion:'断网后用固定索引打开详情，校验两次导出的行数。',evidenceIds:[]};
const gap={...row,title:'决定样本规模',kind:'human',question:'样本规模由谁确认？'};
const raw=(n:number)=>({approach:'独立核验设计，不宣称已通过。',findings:Array.from({length:n},(_,i)=>
  i===0?{...row,question:'离线安装是否包含依赖？',impact:'blocking'}:i===2?gap:{...row,title:'复验项 '+i,criterion:row.criterion+' 项 '+i})});
it.each([7,6])('accepts the real GLM receipt shape (%i entries) and retains every source gate',n=>{
  const input=raw(n), output=readTurnJson(['```json\n'+JSON.stringify(input)+'\n```'],independentReview,'格式无效');
  expect(output.findings).toHaveLength(n);
  for(let i=0;i<n;i++){
    const r=output.findings[i]!,s=input.findings[i]!;
    expect(r.question).toBe('question' in s?s.question:s.criterion);
    expect(r.questionSource).toBe('question' in s?undefined:'criterion');
    expect(r.evidenceIds).toEqual([]);expect(r.impact).toBe(s.impact);
  }
  const issues=groupIssues(output.findings.map((f,i)=>({...f,id:'R1-'+i,author:'甲'})),[],new Map());
  expect(issues).toHaveLength(n);
  const check=decisionFor({issues,checks:[],warnings:[],reviewers:['甲'],reviews:[{author:'甲',...output}],plan:{tasks:[]}} as unknown as FocusedReview);
  expect(check.outcome).toBe('unresolved'); expect(check.openIssueIds).toHaveLength(n);
});
it.each([ {...row,kind:'fact'}, {...row,kind:'human'}, {...row,question:[]}, {...row,question:1},
  {...row,question:{text:'伪字段'}},{...row,criterion:''},{...row,evidenceIds:'agenda'},{...row,impact:'approved'},
])('never invents a question, impact, criterion or evidence for an invalid entry',bad=>{
  expect(independentReview.safeParse({approach:'方案',findings:[row,bad]}).success).toBe(false);
});
it('bounds receipt size without silently truncating',()=>{
  expect(independentReview.safeParse(raw(8)).success).toBe(true);
  expect(independentReview.safeParse(raw(9)).success).toBe(false);
});
const registry=DEFAULT_AGENT_PROFILES;
const prof=(id:string):AgentProfile=>({...registry.find(p=>p.id===id)!,enabled:true,availability:'ready'});
function frame(name:string,id:string,data:object){
  const text=JSON.stringify(data);
  const rows=name==='opencode'?[{type:'step_start',sessionID:id},{type:'text',part:{type:'text',text}}]:
    name==='codex'?[{type:'thread.started',thread_id:id},{type:'item.completed',item:{type:'agent_message',text}}]:
    name==='dsh-acp'?[{type:'session',session_id:id},{type:'text',text}]:
    [{type:'system',session_id:id},{type:'assistant',session_id:id,message:{content:[{type:'text',text}]}}];
  return rows.map(x=>JSON.stringify(x)+'\n').join('');
}
const wait=(f:()=>void|Promise<void>)=>vi.waitFor(f,{timeout:6000,interval:15});
async function start(root:string,runner:AgentRunner,profile:AgentProfile) {
  const ms=new Meetings(join(root,'state'),runner,()=>[profile],()=>{});
  await ms.load();const app=Fastify();registerMeetingRoutes(app,ms,()=> 'tester',()=>undefined,()=>({}),()=>[]);
  const post=(p:string,v?:object)=>app.inject({method:'POST',url:'/api/meetings'+p,payload:v});
  return {app,ms,post,close:async()=>{await ms.close();await app.close();}};
}
it.each(['opencode','codex','dsh-acp','workbuddy'])('repairs, reopens, and retries only the failed member in the original %s thread',async name=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'receipt-thread-')));
  const requests:AgentRunRequest[]=[]; const culprit='fixture/failed';
  let rounds=0,otherCalls=0;const ids=new Map<string,string>();
  const runner:AgentRunner={async run(req,send){
    requests.push(req);
    const prompt=req.prompt!;
    const id=ids.get(req.nodeId)??('ses_'+req.nodeId);
    ids.set(req.nodeId,id);let value:object;
    if(prompt.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')){
      if(req.model===culprit){ rounds++; value=rounds<3?{approach:'方案',findings:[{...row,kind:'human'}]}:{approach:'成功回执',findings:[]}; }
      else {otherCalls++;value={approach:'已返回',findings:[]};}
    } else value={summary:'可离线试用',scope:['登记'],exclusions:[],architecture:['页面'],userFlows:['打开'],rollout:['验收'],tasks:[{
      id:'T1',title:'登记',stage:'交付',owner:'甲',objective:'验收',steps:['登记'],dependsOn:[],artifacts:['index.html'],acceptance:[{procedure:'打开',expected:'成功'}]}]};
    send(frame(name,id,value));return {ok:true,exitCode:0,output:JSON.stringify(value)};
  }};
  const actor=(model:string)=>({agentId:name,model});
  let h=await start(root,runner,prof(name));try {
    const m=await h.post('',{title:'测试',agenda:'离线验收',mode:'manual',workspaceRoot:root,host:actor('fixture/host'),
      roles:Array.from({length:6},(_,i)=>({...actor(i?('fixture/ok'+i):culprit),name:'角色'+i,responsibility:'验证',prompt:''}))});
    expect(m.statusCode,m.body).toBe(201);const room=m.json().id as string; const get=()=>h.ms.get(room);
    await h.post('/'+room+'/discuss');await wait(()=>{expect(rounds).toBe(2);expect(get().focused?.reviews).toHaveLength(5);expect(get().turns.some(t=>t.canRetry)).toBe(true);});
    const turn=get().turns.find(t=>t.canRetry)!;expect(turn.sessionId).toBe(ids.get(turn.id));
    const file=join(root,'.workflow-orchestrator','meetings',room,'turns',turn.id,'public-reply-2.json');
    expect(JSON.parse(await readFile(file,'utf8')).text).toContain('验收离线索引');
    await h.close();h=await start(root,runner,prof(name));expect(rounds).toBe(2);
    await h.post('/'+room+'/discuss');await wait(()=>expect(get().turns.find(t=>t.id===turn.id)?.canRetry).toBe(true));
    expect((await h.post('/'+room+'/turns/'+turn.id+'/decision',{decision:'retry'})).statusCode).toBe(200);
    await wait(()=>expect(get().status).toBe('complete'));
    expect(otherCalls).toBe(5);expect(rounds).toBe(3);expect(get().turns.filter(t=>t.lane==='角色0')).toHaveLength(1);
    const mine=requests.filter(r=>r.model===culprit);
    expect(mine.map(r=>r.sessionId)).toEqual([undefined,turn.sessionId,turn.sessionId]); expect(new Set(mine.map(r=>r.cwd)).size).toBe(1);
    for(const req of mine.slice(1)){expect(req.requireSameSession).toBe(true); if(name==='opencode'||name==='workbuddy'){
      const flag=name==='opencode'?'--session':'--resume';expect(req.argv[req.argv.indexOf(flag)+1]).toBe(turn.sessionId);
      expect(req.argv).not.toContain('--fork');expect(req.argv).not.toContain('--continue');
    }}
  } finally {await h.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
},15000);
it('does not dispatch a second request if no usable native session ID was captured', async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'missing-thread-')));let count=0;
  const runner:AgentRunner={async run(){count++;return {ok:true,exitCode:0,output:'{"unexpected":true}'}}};
  const h=await start(root,runner,prof('opencode'));try{
    const a={agentId:'opencode',model:'fixture/x'};let room=(await h.post('',{title:'验证',agenda:'验收',mode:'manual',workspaceRoot:root,host:a,roles:[{...a,name:'甲',responsibility:'核对',prompt:''}]})).json().id;
    await h.post('/'+room+'/invite',{role:'甲',text:'请验收'});await wait(()=>expect(h.ms.get(room).turns[0]?.canRetry).toBe(true));
    const t=h.ms.get(room).turns[0]!;expect(t.error).toContain('未另开会话');
    await h.post('/'+room+'/turns/'+t.id+'/decision',{decision:'retry'});
    await wait(()=>expect(h.ms.get(room).turns[0]?.error).toContain('未新建会话'));
    expect(count).toBe(1);
  }finally{await h.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
});
it('requires exact OpenCode ID, physical role directory, model and an unarchived session',async()=>{
  const cwd=process.cwd(), id='ses_exact';const base={id,location:{directory:cwd},time:{},model:{providerID:'qa',id:'glm'}};
  const valid=(v:unknown)=>matchesOpenCodeSession(JSON.stringify({data:v}),{id,cwd,model:'qa/glm'});
  expect(await valid(base)).toBe(true);
  for(const value of [undefined,{}, {...base,id:'ses_other'},{...base,location:{directory:tmpdir()}},
    {...base,model:{providerID:'alt',id:'glm'}},{...base,time:{archived:1}}]) expect(await valid(value)).toBe(false);
});
