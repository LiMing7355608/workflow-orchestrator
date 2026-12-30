/** Actual compiled meeting UI + actual REST and SSE handlers with a controlled native event stream (zero paid CLI calls). */
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,realpath,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';import {setTimeout as sleep} from 'node:timers/promises';import {fileURLToPath} from 'node:url';
import Fastify from 'fastify';import staticFiles from '@fastify/static';
import {DEFAULT_AGENT_PROFILES} from '@orchestrator/core';
import {Meetings} from '../src/meetings.ts';import {registerMeetingRoutes} from '../src/meeting-routes.ts';

const root=await realpath(await mkdtemp(join(tmpdir(),'chair-entry-'))),out=resolve(process.env.CHAIR_CHAT_PROOF||join(root,'proof'));
const web=fileURLToPath(new URL('../../web/dist/',import.meta.url));await mkdir(out,{recursive:true});
const profile={...DEFAULT_AGENT_PROFILES.find(p=>p.id==='opencode'),enabled:true,availability:'ready'};
const model='fixture/kimi',native='ses_chair_local_fixture',replyText='先在断网状态打开同一条馆藏记录，再核对借阅状态。';
const calls=[];let release;const gate=new Promise(r=>{release=r});const runner={async run(r,emit){calls.push(r);await gate;
  emit(JSON.stringify({type:'step_start',sessionID:native})+'\n'+JSON.stringify({type:'reasoning',part:{type:'reasoning',text:'PRIVATE_SENTINEL'}})+'\n'+JSON.stringify({type:'text',part:{type:'text',text:replyText}})+'\n');return {ok:true,exitCode:0,output:'RAW_CONSOLE_SENTINEL'};}};
const clients=new Set();let events=0;const broadcast=runId=>{events++;for(const c of clients)c.write('data: '+JSON.stringify({runId,type:'meeting.updated',at:new Date().toISOString()})+'\n\n');};
const seed=new Meetings(join(root,'state'),runner,()=>[profile],()=>{});await seed.load();
const room=await seed.create({title:'智慧图书馆 · 离线验收',agenda:'断网时如何确认馆藏可用？',mode:'manual',workspaceRoot:root,host:{agentId:'opencode',model},roles:[{agentId:'opencode',model,name:'馆藏工程师',responsibility:'馆藏检索',prompt:''}]});
await seed.close();const id=room.id;const file=join(root,'.workflow-orchestrator','meetings',id,'meeting.json');
const stamp=n=>new Date(Date.UTC(2026,11,27,5,0,n)).toISOString();
const turn=(id,title,t)=>({id,runId:room.id,runTitle:room.title,speakerKind:'host',lane:'主持人',role:'meeting',agentId:'opencode',model,round:1,title,description:'',status:'completed',startedAt:stamp(t),finishedAt:stamp(t+1),sessionId:native});
room.status='paused';room.round=1;room.messages=[{id:'member',at:stamp(3),kind:'agent',author:'馆藏工程师',round:1,agentId:'opencode',model,text:'可以用离线快照核对馆藏条目。'},
 {id:'closed',at:stamp(13),kind:'host',author:'主持人',model,round:1,text:'主持人已汇集本轮回执，计划书列出了尚未确认的条件。未决部分不作已批准处理。'}];room.turns=[turn('turn-triage','归并关键争议',4),turn('turn-plan','修订完整开发计划',8)];
room.focused={number:1,revision:0,phase:'issues',evidence:[],reviewers:['馆藏工程师'],reviews:[],investigated:[],investigations:[],verified:[],checks:[],warnings:[],
 issues:[{id:'I-1',title:'断网后是否能恢复馆藏快照',question:'断网后是否能恢复馆藏快照？',impact:'material',kind:'design',sources:[]}],
 plan:{summary:'这一版先交付本地馆藏检索，不把在线同步列为已完成。',scope:['馆藏'],exclusions:[],userFlows:['打开馆藏'],architecture:['本地快照'],rollout:['核对'],tasks:[]}};
await writeFile(file,JSON.stringify(room),'utf8');const ms=new Meetings(join(root,'state'),runner,()=>[profile],broadcast);await ms.load();
const app=Fastify({logger:false});registerMeetingRoutes(app,ms,()=> '我',()=>undefined,()=>({}),()=>[]);
app.get('/api/agents',()=>[profile]);app.get('/api/identity',()=>({actor:'我'}));app.get('/api/runs',()=>[]);app.get('/api/specs',()=>[]);app.get('/api/deliveries',()=>({items:[],total:0}));
app.get('/events',(request,response)=>{response.hijack();const s=response.raw;s.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});s.write('data: {"runId":"","checkpoint":true}\n\n');clients.add(s);request.raw.on('close',()=>clients.delete(s));});
await app.register(staticFiles,{root:web,wildcard:false});app.setNotFoundHandler((req,res)=>req.url.startsWith('/api/')?res.code(404).send({}):res.sendFile('index.html'));
const origin=await app.listen({host:'127.0.0.1',port:0}), data=join(root,'private-edge');await mkdir(data);
const exe=process.env.BROWSER_PATH||join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe');
const br=spawn(exe,['--headless=new','--no-first-run','--disable-gpu','--disable-background-networking','--disable-sync','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+data,'about:blank'],{stdio:'ignore',windowsHide:true});
const exit=new Promise(ok=>br.once('exit',ok));let ws;const sleepFor=async(fn,label)=>{let err;for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch(e){err=e;}await sleep(80);}throw Error('等待失败: '+label+' '+(err?.message||''));};
try{
 const port=(await sleepFor(()=>readFile(join(data,'DevToolsActivePort'),'utf8'),'单独无头浏览器')).split(/\s+/)[0];
 const tab=await sleepFor(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'tab');ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,no)=>{ws.onopen=ok;ws.onerror=no});
 const pending=new Map(),errors=[];let ix=0;ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(!m.id)return;const x=pending.get(m.id);if(x){clearTimeout(x.timer);pending.delete(m.id);m.error?x.no(Error(m.error.message)):x.ok(m.result)}};
 const cdp=(method,params={})=>new Promise((ok,no)=>{const k=++ix,timer=setTimeout(()=>{pending.delete(k);no(Error(method+' timed out'))},10000);pending.set(k,{ok,no,timer});ws.send(JSON.stringify({id:k,method,params}))});
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const wait=expr=>sleepFor(()=>ev(expr),expr);const go=async tab=>{await cdp('Page.navigate',{url:origin+'/meetings/'+id+'?tab='+tab});await wait('document.readyState==="complete"')};
 const shoot=async name=>{const {data}=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(out,name+'.png'),Buffer.from(data,'base64'))};
 await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await go('discussion');await wait('document.querySelectorAll(".meeting-line").length===4');
 const ids=()=>ev('[...document.querySelectorAll(".meeting-line")].map(n=>n.dataset.messageId)');assert.deepEqual(await ids(),['member','chair:turn-triage','chair:turn-plan','closed']);assert.equal(calls.length,0);await shoot('01-history');
 await ev('document.querySelector(".meeting-composer textarea").focus()');await cdp('Input.insertText',{text:'请问下一步先核对哪项？'});await wait('document.querySelector("[data-meeting-send=chair]")?.disabled===false');await ev('document.querySelector("[data-meeting-send=chair]").click()');
 await wait('document.querySelector(".meeting-chat-feed").innerText.includes("主持人正在答复")');assert.equal(calls.length,1);assert.equal(calls[0].sessionId,native);assert.equal(calls[0].requireSameSession,true);await shoot('02-live-receipt');
 const releaseAtEvents=events;release();await wait('document.querySelector(".meeting-chat-feed").innerText.includes('+JSON.stringify(replyText)+')');
 const done=await ids();assert.equal(done.length,6);assert.equal(new Set(done).size,6);assert.ok(events>releaseAtEvents);
 await shoot('03-live-reply');await go('flow');await wait('!!document.querySelector(".meeting-galaxy")');await go('discussion');await wait('document.querySelectorAll(".meeting-line").length===6');
 const reopened=await ids();assert.deepEqual(reopened,done);await cdp('Page.reload');await wait('document.querySelectorAll(".meeting-line").length===6');assert.deepEqual(await ids(),done);
 const view=await ev('document.querySelector(".meeting-chat-feed").innerText');assert.ok(!/PRIVATE_SENTINEL|RAW_CONSOLE_SENTINEL|ses_chair_local_fixture/.test(view));assert.equal(calls.length,1);assert.deepEqual(errors,[]);
 const report={entry:'/meetings/:id?tab=discussion',source:'isolated fixture; actual compiled product & meeting routes',historyEntries:4,liveReceipt:true,liveReply:true,turnsAfterReload:done.length,identicalAfterSwitch:true,identicalAfterReload:true,providerInvocations:0,fixtureAdmissions:calls.length,preservedNativeSession:true,rendererErrors:errors,publicRefreshEvents:events};await writeFile(join(out,'browser-proof.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{release();ws?.close();br.kill();await Promise.race([exit,sleep(2500)]);for(const s of clients)s.end();await ms.close();await app.close();if(out!==root&&!out.startsWith(root+'/')&&!out.startsWith(root+'\\'))await rm(root,{recursive:true,force:true,maxRetries:3});}
