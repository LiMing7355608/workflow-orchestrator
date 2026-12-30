// Actual compiled application, isolated synthetic meetings and existing meter.
// No real user record, provider invocation, or write request is used.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';

const dist=await realpath(process.argv[2]),out=path.resolve(process.argv[3]),baseline=process.argv.includes('--baseline');
await mkdir(out,{recursive:true});
const a='usage-meeting-a',b='usage-meeting-b',c='usage-meeting-c';
const browser=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
assert(browser);
const temp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(temp,'meeting-usage-'));
const stamp=i=>new Date(Date.UTC(2026,11,27,11,0)+i*1000).toISOString();
const roles=[{name:'离线系统架构师',agentId:'codex',model:'gpt-6.3-astra',responsibility:'核对交付',prompt:'测试'},
 {name:'产品与体验负责人',agentId:'opencode',model:'opencode-go/minimax-m4',responsibility:'完善界面',prompt:'测试'},
 {name:'独立审查负责人',agentId:'workbuddy',model:'deepseek-v4.1-flash',responsibility:'验证结果',prompt:'测试'}];
const profiles=roles.map(r=>({id:r.agentId,label:({codex:'Codex CLI',opencode:'OpenCode',workbuddy:'CodeBuddy CLI'})[r.agentId],enabled:true,availability:'ready',defaultModel:r.model,launch:{bin:'fixture',args:[],stdin:true,parser:'plain'}}));
const names={[a]:'离线图书馆会议 · 第一场',[b]:'历史会议 · 缺少用量回执',[c]:'新会议 · 已确认零用量'};
const rooms=[a,b,c].map((id,index)=>({
  id,title:names[id],agenda:'确认离线图书馆的借阅、归还和验收，不发生真实调用。',mode:'manual',status:index===0?'running':'complete',
  host:{agentId:'codex',model:'gpt-6.3-astra'},roles,workspaceRoot:'D:/fixture',revision:1,round:1,updatedAt:stamp(120),
  turns:roles.map((r,i)=>({id:id+'-turn-'+i,runId:id,runTitle:names[id],lane:r.name,speakerKind:'member',role:'meeting',
    title:'独立评审 · '+r.name,description:'只读样例调用',agentId:r.agentId,model:r.model,startedAt:stamp(i+1),
    ...(id===a&&i===0?{status:'running',progress:'读取公开样例'}:{status:'completed',finishedAt:stamp(20+i)})})),
  messages:Array.from({length:32},(_,i)=>({id:id+'-message-'+i,kind:i%4===0?'host':'agent',author:i%4===0?'主持人':roles[i%3].name,at:stamp(30+i),round:1,agentId:roles[i%3].agentId,model:roles[i%3].model,
    text:'第 '+(i+1)+' 条：核对借还流程、可读的交付回执、错误状态和离线数据一致性。\n\n'+('保留原有审批和回滚证据，工作人员可以独立完成任务。'.repeat(5))}))
}));
const row=(id,step,token,status='completed')=>({id:id+'-usage-'+step,agentId:roles[step%roles.length].agentId,title:'真实计量样例 '+step,requestedModel:roles[step%roles.length].model,
  startedAt:stamp(step),...(status==='pending'?{}:{finishedAt:stamp(step+4)}),status,...(token===undefined?{}:{tokens:token})});
let version='partial',fail=false;
function usage(id){
 if(id===b)return {tracked:0,reported:0,totalsReported:0,rows:[],historyIncomplete:true,measurementIncomplete:false};
 if(id===c)return {tracked:1,reported:1,totalsReported:1,total:0,rows:[row(c,0,{input:0,output:0,total:0})],historyIncomplete:false,measurementIncomplete:false};
 if(version==='historical')return {tracked:2,reported:2,totalsReported:2,total:400000,rows:[row(a,0,{input:180000,total:250000}),row(a,1,{input:130000,total:150000})],historyIncomplete:true,measurementIncomplete:false};
 return {tracked:5,reported:3,totalsReported:3,total:299311,rows:[row(a,0,{input:180000,output:25000,total:205000}),row(a,1,{input:60000,output:20000,total:80000}),row(a,2,{input:10000,output:4311,total:14311}),row(a,3,undefined,'failed'),row(a,4,undefined,'pending')],historyIncomplete:false,measurementIncomplete:true};
}
const writes=[],requests=[],errors=[],streams=new Set();
const announce=id=>{for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type:'meeting.updated'}})+'\n\n');};
const mime={'.html':'text/html;charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const p=new URL(req.url,'http://127.0.0.1').pathname;
 const json=(value,status=200)=>res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(value));
 if(req.method!=='GET'){writes.push({method:req.method,path:p});return json({},405);}
 if(p==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(':fixture\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
 if(p.startsWith('/api/'))requests.push(p);
 if(p==='/api/meetings')return json(rooms.map(({id,title,status,round,updatedAt})=>({id,title,status,round,updatedAt})));
 const match=/^\/api\/meetings\/([^/]+)(\/token-usage)?$/.exec(p);
 if(match){const room=rooms.find(r=>r.id===match[1]);if(!room)return json({},404);if(match[2])return fail&&room.id===a?json({},503):json(usage(room.id));return json(room);}
 if(p==='/api/agents')return json(profiles);
 if(p==='/api/identity')return json({actor:'测试'});
 if(p==='/api/runtime')return json({runner:'real',workspace:'git',canPickDirectory:false});
 if(['/api/specs','/api/runs','/api/deliveries'].includes(p))return json(p==='/api/deliveries'?{items:[],total:0}:[]);
 if(p.startsWith('/api/'))return json({},404);
 const f=path.extname(p)?path.resolve(dist,'.'+p):path.join(dist,'index.html'),relative=path.relative(dist,f);
 if(relative.startsWith('..')||path.isAbsolute(relative))return json({},404);
 try{res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'}).end(await readFile(f));}catch{return json({},404);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const cp=spawn(browser,['--headless=new','--disable-gpu','--disable-sync','--disable-background-networking','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--no-first-run','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const ended=new Promise(r=>{cp.once('exit',r);cp.once('error',r);});
let ws,cmd;const metrics=[];
async function until(fn,label){const end=Date.now()+15000;let failure;do{try{const r=await fn();if(r)return r;}catch(e){failure=e;}await sleep(75);}while(Date.now()<end);throw Error(label+': '+(failure?.message||'timed out'));}
try{
 const port=Number((await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'DevTools')).split(/\s+/)[0]);
 const tab=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'test tab');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((yes,no)=>{ws.addEventListener('open',yes,{once:true});ws.addEventListener('error',no,{once:true});});
 const pending=new Map();let seq=0;
 ws.addEventListener('message',event=>{
  const message=JSON.parse(event.data);
  if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.exception?.description||message.params.exceptionDetails.text);
  if(pending.has(message.id)){const [yes,no]=pending.get(message.id);pending.delete(message.id);message.error?no(Error(message.error.message)):yes(message.result);}
 });
 cmd=(method,params={})=>new Promise((yes,no)=>{const next=++seq;pending.set(next,[yes,no]);ws.send(JSON.stringify({id:next,method,params}));});
 const ev=async(expression)=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=async (expression,label=expression)=>{try{return await until(()=>ev(expression),label);}catch(e){console.error(await ev('({url:location.href,body:document.body.innerText.slice(0,400),meter:document.querySelector(".run-usage-meter")?.outerHTML.slice(0,320),draft:document.querySelector(".meeting-composer textarea")?.value,view:document.querySelector(".meeting-workspace")?.dataset.view,focused:document.activeElement?.outerHTML.slice(0,200)})'));throw e;}};
 const shot=async name=>{await ev('document.fonts.ready.then(()=>true)');await sleep(100);await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));};
 const click=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await ev('document.querySelector('+JSON.stringify(selector)+').click()');};
 const key=async (key,code,vk)=>{for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk,...(type==='keyDown'&&key==='Enter'?{text:'\r'}:{})});};
 const activate=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await ev('document.querySelector('+JSON.stringify(selector)+').focus()');await key('Enter','Enter',13);};
 const showTab=async label=>{const expression='[...document.querySelectorAll(".studio-tabs [role=tab]")].find(t=>t.innerText.trim()==='+JSON.stringify(label)+')';await wait('!!('+expression+')');await ev('('+expression+').click()');};
 const meter=async(n,state)=>{await wait('document.querySelector(".run-usage-meter")?.dataset.usageState==='+JSON.stringify(state)+'&&document.querySelector(".run-usage-amount")?.innerText==='+JSON.stringify(n),'isolated meeting meter '+n);};
 const breadcrumb=async()=>{await activate('.studio-breadcrumb-back');await wait('location.pathname==="/meetings"&&!!document.querySelector("[aria-label=会议记录]")','back to actual meeting list');assert.equal(await ev('document.querySelectorAll(".run-usage-meter").length'),0);};
 const reopen=async id=>{await click('[aria-label="会议记录"] a[href="/meetings/'+id+'"]');await wait('location.pathname==='+JSON.stringify('/meetings/'+id)+'&&!!document.querySelector(".meeting-room-page .studio-heading h1")');};
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Page.addScriptToEvaluateOnNewDocument',{source:'window.orchestratorDesktop={isDesktop:true,windowChrome:"windows-overlay"};'});
 for(const [width,height] of [[1920,1080],[1280,800],[900,850],[390,844]]){
   version='partial';fail=false;await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
   await cmd('Page.navigate',{url:origin+'/meetings/'+a+'?tab=flow'});
   await wait('document.querySelector(".meeting-room-page .studio-heading h1")?.innerText==='+JSON.stringify(names[a]));
   if(baseline){assert(await ev('!!document.querySelector(".meeting-room-page .studio-heading .studio-eyebrow a[href=\\\"/meetings\\\"]")'));await shot('before-'+width);continue;}
   await meter('299,311','partial');
   const measure=await ev('('+(()=>{
     const crumb=document.querySelector('.studio-breadcrumb-back'),meter=document.querySelector('.run-usage-meter-trigger'),box=meter.getBoundingClientRect();
     return {overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth),
       crumbVisible:crumb.getBoundingClientRect().width>0,crumbHref:crumb.getAttribute('href'),crumbText:crumb.innerText,
       meters:document.querySelectorAll('.run-usage-meter').length,duplicate:!!document.querySelector('.meeting-room-page .studio-heading .studio-eyebrow'),
       meterScope:meter.closest('.run-usage-meter').dataset.usageScope,width:box.width,height:box.height,inside:box.left>=0&&box.right<=innerWidth,coverage:meter.dataset.usageCoverage};
   }).toString()+')()');
   assert.equal(measure.overflow,0);assert(measure.crumbVisible&&measure.crumbHref==='/meetings'&&measure.crumbText==='工作流程');
   assert.equal(measure.meters,1);assert.equal(measure.duplicate,false);assert.equal(measure.meterScope,'meeting');assert(measure.height<=30&&measure.width<=190&&measure.inside);
   assert.equal(measure.coverage,'0.6');await shot('after-'+width);
   await activate('.run-usage-meter-trigger');await wait('!!document.querySelector(".run-usage-popover")');
   const details=await ev('(()=>{const e=document.querySelector(".run-usage-popover"),r=e.getBoundingClientRect();return {text:e.innerText,inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight+1}})()');
   assert(details.inside&&details.text.includes('299,311')&&details.text.includes('180,000')&&details.text.includes('3 / 5 次调用')&&details.text.includes('不包含关联运行')&&details.text.includes('没有价格数据'));
   if(width===1280)await shot('meter-detail-1280');
   await key('Escape','Escape',27);await wait('!document.querySelector(".run-usage-popover")&&document.activeElement.classList.contains("run-usage-meter-trigger")');
   // Same SPA route transitions, no page reload: the drafts and historical scroll anchor survive.
   await showTab('会议讨论');await wait('document.querySelector(".meeting-workspace")?.dataset.view==="discussion"&&document.querySelectorAll(".meeting-line").length>=27&&!document.querySelector(".meeting-composer textarea")?.closest("[hidden]")');
   await ev('document.querySelector(".meeting-composer textarea").focus()');await wait('document.activeElement===document.querySelector(".meeting-composer textarea")');await cmd('Input.insertText',{text:'第一场专属未发送草稿 '+width});
   await wait('document.querySelector(".meeting-composer textarea")?.value==='+JSON.stringify('第一场专属未发送草稿 '+width),'original draft typed');
   await ev('document.querySelector(".meeting-chat-feed").scrollTop=30');await wait('!!document.querySelector(".meeting-follow-bar")');
   const anchor=await ev('document.querySelector(".meeting-chat-feed").scrollTop');
   await breadcrumb();await reopen(b);await meter('—','unreported');
   assert(await ev('document.querySelector(".run-usage-coverage-label")?.innerText==="历史未报"'));
   await wait('!!document.querySelector(".meeting-composer textarea")');assert.equal(await ev('document.querySelector(".meeting-composer textarea").value'),'');
   await breadcrumb();await reopen(c);await meter('0','complete');
   await breadcrumb();await reopen(a);await meter('299,311','partial');
   await wait('document.querySelector(".meeting-composer textarea")?.value==='+JSON.stringify('第一场专属未发送草稿 '+width));
   await wait('!!document.querySelector(".meeting-follow-bar")');await wait('Math.abs(document.querySelector(".meeting-chat-feed").scrollTop-'+anchor+')<6','restore historical scroll');
   if(width===1280){
     version='historical';announce(a);await meter('400,000','partial');
     assert.equal(await ev('document.querySelector(".run-usage-meter-trigger").dataset.usageCoverage'),'unknown');
     await click('.run-usage-meter-trigger');await wait('document.querySelector(".run-usage-popover")?.innerText.includes("已记录范围")');
     assert(await ev('document.querySelector(".run-usage-popover").innerText.includes("2 / 2 次调用")'));await key('Escape','Escape',27);
     fail=true;announce(a);await meter('—','unavailable');fail=false;announce(a);await meter('400,000','partial');
   }
   metrics.push({viewportWidth:width,viewportHeight:height,...measure,draftRestored:true,scrollRestored:true,legacyUnknown:true,realZero:true});
 }
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 assert(!requests.some(p=>/^\/api\/runs\/[^/]+\/token-usage/.test(p)),'meeting cannot read a run ledger');
 await writeFile(path.join(out,'measurements.json'),JSON.stringify(metrics,null,2));console.log(JSON.stringify({metrics,usageReads:requests.filter(p=>p.endsWith('/token-usage')).length,writes,errors}));
}finally{
 if(ws?.readyState===1&&cmd)await cmd('Browser.close').catch(()=>{});ws?.close();
 await Promise.race([ended,sleep(1200)]);if(cp.exitCode===null&&cp.signalCode===null)cp.kill();
 server.closeAllConnections();server.close();
 const made=await realpath(profile).catch(()=>null);if(made&&path.dirname(made)===temp&&path.basename(made).startsWith('meeting-usage-'))await rm(made,{recursive:true,force:true,maxRetries:4,retryDelay:180});
}
