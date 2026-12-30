import {mkdtemp,realpath,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import Fastify from 'fastify';import {expect,it,vi} from 'vitest';
import {DEFAULT_AGENT_PROFILES,type AgentRunner,type AgentRunRequest} from '@orchestrator/core';
import {Meetings} from '../src/meetings.js';import {registerMeetingRoutes} from '../src/meeting-routes.js';
import {publicMeetingChat} from '../src/meeting-public-chat.js';import {readChairAnswer} from '../src/meeting-reply.js';

const span=(n:number)=>new Date(Date.UTC(2026,1,1,0,0,n)).toISOString();
const hostTitle='修订完整开发计划', answer='优先核验离线索引，断网后打开同一条记录。', agentId='opencode', model='fixture/host';
const hostTurn=(id:string,round:number,title:string,t:number)=>({id,runId:'fixture',runTitle:'会议',agentId,model,lane:'主持人',role:'meeting' as const,
  speakerKind:'host' as const,title,description:'',round,startedAt:span(t),finishedAt:span(t+1),status:'completed' as const,sessionId:'ses_host_fixture'});
const wait=(fn:()=>unknown)=>vi.waitFor(fn,{interval:15,timeout:5000});
async function harness(root:string,runner:AgentRunner,name=agentId){
  const profile={...DEFAULT_AGENT_PROFILES.find(p=>p.id===name)!,enabled:true,availability:'ready' as const};
  const ms=new Meetings(join(root,'state'),runner,()=>[profile],()=>{});
  await ms.load();const app=Fastify();registerMeetingRoutes(app,ms,()=> '用户',()=>undefined,()=>({}),()=>[]);
  return {ms,app,get:async(id:string)=>{const d=(await app.inject('/api/meetings/'+id)).json();
    return {...d,messages:[...new Map<string,any>([...d.messages,...d.chairFeed].map((m:any)=>[m.id,m])).values()].sort((a,b)=>a.at.localeCompare(b.at))};},post:(path:string,payload:object)=>app.inject({method:'POST',url:'/api/meetings'+path,payload}),close:async()=>{await ms.close();await app.close();}};
}
async function prepare(root:string,runner:AgentRunner,name=agentId,withSession=true) {
  const old=await harness(root,runner,name);
  const made=await old.post('',{title:'离线索引演示',agenda:'讨论如何断网验收',mode:'manual',workspaceRoot:root,host:{agentId:name,model},roles:[]});
  const id=made.json().id;expect(made.statusCode).toBe(201);await old.close();
  const path=join(root,'.workflow-orchestrator','meetings',id,'meeting.json'), room=JSON.parse(await readFile(path,'utf8'));
  room.round=1;room.status='paused';room.messages=[{id:'user-old',at:span(0),kind:'human',author:'旧用户',text:'旧留言，不能重发。'},{id:'receipt',at:span(7),kind:'host',author:'主持人',round:1,text:'主持人已汇集本轮回执，计划书列出了尚未确认的条件。未决部分不作已批准处理。'}];
  room.turns=[hostTurn('turn-triage',1,'归并关键争议',1),hostTurn('turn-plan',1,hostTitle,4)].map(t=>({...t,runId:id,agentId:name,...(!withSession&&{sessionId:undefined})}));
  room.focused={number:1,revision:0,phase:'plan',evidence:[],reviewers:[],reviews:[],investigated:[],investigations:[],verified:[],checks:[],warnings:[],issues:[{id:'I-1',title:'离线恢复'}],plan:{summary:'现有方案使用本地样例，不请求远端。'}};
  await writeFile(path,JSON.stringify(room),'utf8');return {id,path};
}
it('publishes only unambiguous public review outcomes, once and in order, without inventing a reply for reused historical rounds',()=>{
  const review={number:1,issues:[{id:'a',title:'离线恢复'}],warnings:[],plan:{summary:'主持人确认的方案摘要'}};
  const room={messages:[],focused:review,turns:[hostTurn('p',1,hostTitle,5),hostTurn('t',1,'归并关键争议',1)]};
  const timeline=publicMeetingChat(room as never);expect(timeline.map(m=>m.publicKind)).toEqual(['争议回执','方案答复']);expect(timeline[1]?.text).toBe(review.plan.summary);
  expect(publicMeetingChat({...room,focusedHistory:[review]} as never)).toHaveLength(0);
  expect(publicMeetingChat({...room,focused:{...review,number:2}} as never)).toHaveLength(0);
  expect(publicMeetingChat({...room,turns:[...room.turns,hostTurn('ambiguous',1,hostTitle,10)]} as never).map(x=>x.publicKind)).toEqual(['争议回执']);
});
it.each(['opencode','codex','dsh-acp','workbuddy'])('POST a question → receipt → one true public answer; reload and duplicate sends cost zero, original %s session/cwd only', async name=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'chair-chat-')));const requests:AgentRunRequest[]=[];
  let finish!:()=>void;const gate=new Promise<void>(r=>{finish=r});
  const runner:AgentRunner={async run(req,stream){requests.push(req);await gate;
    const rows=name==='opencode'?[{type:'step_start',sessionID:'ses_host_fixture'},{type:'reasoning',part:{type:'reasoning',text:'PRIVATE_SENTINEL'}},{type:'text',part:{type:'text',text:answer}}]:
    name==='codex'?[{type:'thread.started',thread_id:'ses_host_fixture'},{type:'item.completed',item:{type:'reasoning',text:'PRIVATE_SENTINEL'}},{type:'item.completed',item:{type:'agent_message',text:answer}}]:
    name==='dsh-acp'?[{type:'session',session_id:'ses_host_fixture'},{type:'thinking',text:'PRIVATE_SENTINEL'},{type:'text',text:answer}]:
    [{type:'system',session_id:'ses_host_fixture'},{type:'assistant',session_id:'ses_host_fixture',message:{content:[{type:'thinking',thinking:'PRIVATE_SENTINEL'},{type:'text',text:answer}]}}];
    stream(rows.map(v=>JSON.stringify(v)+'\n').join(''));return {ok:true,exitCode:0,output:'DIAGNOSTIC_RAW_SENTINEL'};}};
  const {id,path}=await prepare(root,runner,name);let h=await harness(root,runner,name);
  try{
    const initial=await h.get(id);expect(initial.messages.map((m:any)=>m.publicKind??'人工')).toEqual(['人工','争议回执','方案答复','本轮回执']);
    expect(JSON.stringify(initial)).not.toContain('ses_host_fixture');expect(requests).toHaveLength(0);
    const q={text:'应该先核对什么？',requestId:randomUUID()};
    const sent=await Promise.all([h.post('/'+id+'/chair-reply',q),h.post('/'+id+'/chair-reply',q)]);
    expect(sent.map(s=>s.statusCode)).toEqual([200,200]);await wait(()=>expect(requests).toHaveLength(1));
    const busy=await h.get(id);expect(busy.messages.find((m:any)=>m.id==='ask:'+q.requestId).delivery).toBe('主持人正在答复');
    expect((await h.post('/'+id+'/chair-reply',{...q,requestId:randomUUID()})).statusCode).toBe(409);
    for(let i=0;i<3;i++)await h.get(id);expect(requests).toHaveLength(1);finish();
    await wait(async()=>expect((await h.get(id)).messages.at(-1).text).toBe(answer));
    const done=await h.get(id);expect(done.messages.filter((m:any)=>m.publicKind==='主持人答复')).toHaveLength(1);
    expect(done.messages.at(-1).replyTo).toBe('ask:'+q.requestId);expect(done.messages.some((m:any)=>m.delivery==='主持人已答复')).toBe(true);
    expect(new Set(done.messages.map((m:any)=>m.id)).size).toBe(done.messages.length);
    expect(JSON.stringify(done)).not.toMatch(/PRIVATE_SENTINEL|DIAGNOSTIC_RAW_SENTINEL|ses_host_fixture|sessionRootTurn/);
    expect(requests[0]?.sessionId).toBe('ses_host_fixture');expect(requests[0]?.requireSameSession).toBe(true);
    expect(requests[0]?.cwd).toContain(name==='opencode'?'agents':'turn-plan');
    if(name==='opencode')expect(requests[0]?.argv[requests[0].argv.indexOf('--session')+1]).toBe('ses_host_fixture');
    expect(h.ms.get(id).messages).toHaveLength(2);expect(h.ms.get(id).turns).toHaveLength(2);expect(h.ms.get(id).updatedAt).toBe(initial.updatedAt);expect(h.ms.get(id).reportStale).toBeUndefined();
    await h.close();h=await harness(root,runner,name);expect((await h.get(id)).messages.map((m:any)=>m.id)).toEqual(done.messages.map((m:any)=>m.id));
    expect((await h.post('/'+id+'/chair-reply',q)).statusCode).toBe(200);expect(requests).toHaveLength(1);
    expect((await h.post('/'+id+'/chair-reply',{...q,text:'不同的提问'})).statusCode).toBe(409);
    expect((await h.post('/'+id+'/note',{text:'只保存约束，不调用模型'})).statusCode).toBe(200);expect(requests).toHaveLength(1);
    expect(JSON.parse(await readFile(path,'utf8')).chairExchanges).toHaveLength(1);
  }finally{finish();await h.close();await rm(root,{recursive:true,force:true});}
});
it('waits behind an in-flight member request and never sends the question in the member conversation',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'chair-queue-')));let release!:()=>void;
  const gate=new Promise<void>(ok=>{release=ok}),calls:AgentRunRequest[]=[];
  const runner:AgentRunner={async run(req,send){calls.push(req);const member=req.prompt?.startsWith('WORKFLOW_MEETING_CONTRIBUTION_JSON');
    if(member)await gate;const sid=member?'ses_member_fixture':'ses_host_fixture'; const value=member?JSON.stringify({text:'成员完成讨论。'}):answer;
    send([JSON.stringify({type:'step_start',sessionID:sid}),JSON.stringify({type:'text',part:{type:'text',text:value}})].join('\n')+'\n');
    return {ok:true,exitCode:0,output:''};}};
  const {id,path}=await prepare(root,runner);const disk=JSON.parse(await readFile(path,'utf8'));disk.roles=[{name:'成员',agentId,model,responsibility:'核对',prompt:''}];
  await writeFile(path,JSON.stringify(disk));const h=await harness(root,runner);
  try{expect((await h.post('/'+id+'/invite',{role:'成员',text:'请成员说明'})).statusCode).toBe(200);await wait(()=>expect(calls).toHaveLength(1));
    const q={requestId:randomUUID(),text:'等本轮结束后请主持人答复。'};expect((await h.post('/'+id+'/chair-reply',q)).statusCode).toBe(200);
    expect((await h.get(id)).messages.find((m:any)=>m.id==='ask:'+q.requestId).delivery).toContain('等待主持人');expect(calls).toHaveLength(1);
    release();await wait(async()=>expect((await h.get(id)).messages.at(-1).text).toBe(answer));
    expect(calls).toHaveLength(2);expect(calls[1]?.sessionId).toBe('ses_host_fixture');expect(calls[1]?.requireSameSession).toBe(true);
  }finally{release();await h.close();await rm(root,{recursive:true,force:true});}
});
it('fails closed before admission when original host identity is unconfirmed; restart of a queued question never reruns it',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'chair-refuse-')));const run=vi.fn();const {id,path}=await prepare(root,{run},agentId,false);
  const disk=JSON.parse(await readFile(path,'utf8'));disk.chairExchanges=[{id:randomUUID(),at:span(1),round:1,author:'用户',question:'重开时不能再发送',status:'queued'}];await writeFile(path,JSON.stringify(disk));
  const h=await harness(root,{run});try{
    const data=await h.get(id);expect(data.chairChat.available).toBe(false);expect(data.messages.find((m:any)=>m.delivery)?.delivery).toContain('答复中断');
    expect((await h.post('/'+id+'/chair-reply',{text:'新的提问',requestId:randomUUID()})).statusCode).toBe(409);expect(run).not.toHaveBeenCalled();
  }finally{await h.close();await rm(root,{recursive:true,force:true});}
});
it.each(['missing','switched','raw'])('rejects a %s session/answer signal without accepting private output, adding a retry, or losing the human question',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'chair-proof-')));let calls=0;
  const runner:AgentRunner={async run(req,send){calls++; if(mode!=='missing')send(JSON.stringify({type:'step_start',sessionID:mode==='switched'?'ses_unrelated':req.sessionId})+'\n');
    if(mode!=='raw')send(JSON.stringify({type:'text',part:{type:'text',text:'UNVERIFIED_REPLY'}})+'\n');return {ok:true,exitCode:0,output:'PRIVATE_STDOUT'};}};
  const {id}=await prepare(root,runner);const h=await harness(root,runner);
  try{const q={requestId:randomUUID(),text:'严格核对原会话。'};await h.post('/'+id+'/chair-reply',q);
    await wait(async()=>expect((await h.get(id)).messages.find((m:any)=>m.id==='ask:'+q.requestId).delivery).toContain('未能答复'));
    const data=await h.get(id);expect(data.messages.filter((m:any)=>m.publicKind==='主持人答复')).toHaveLength(0);expect(JSON.stringify(data.messages)).not.toMatch(/UNVERIFIED_REPLY|PRIVATE_STDOUT/);
    expect(calls).toBe(1);expect((await h.post('/'+id+'/chair-reply',q)).statusCode).toBe(200);expect(calls).toBe(1);
  }finally{await h.close();await rm(root,{recursive:true,force:true});}
});
it.each(['<think>INTERNAL</think>answer','{"reasoning":"INTERNAL"}','{"text":"<analysis>INTERNAL</analysis>"}'])('never turns tagged internals into chat: %s',s=>{expect(()=>readChairAnswer([s],'无公开答复')).toThrow();});
it('supports short real plaintext replies',()=>expect(readChairAnswer(['可以。'],'无公开答复')).toEqual({text:'可以。'}));
