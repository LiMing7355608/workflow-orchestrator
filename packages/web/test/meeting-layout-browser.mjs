/** Actual compiled application and navigation, with an isolated synthetic HTTP meeting. No model calls. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {access,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,extname,isAbsolute,join,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

import { checkRoleColorCards } from './meeting-role-cards-browser.mjs';
import { agendaSpinnerFixture, agendaSpinnerChecks } from './meeting-agenda-spinner-browser.mjs';
import { modelIdentityChecks } from './model-identity-browser.mjs';
import { reviewFixture, reviewWorkspaceChecks } from './meeting-review-workspace.mjs';
const reviewOnly=process.argv.includes('--review-workspace'), reviewState={mode:'pending',answers:undefined};
const root=fileURLToPath(new URL('../../../',import.meta.url));
const baseline=process.argv.includes('--baseline'),tag=baseline?'before':'after';
const out=resolve(root,process.env.MEETING_LAYOUT_OUT||'.tmp/meeting-layout-r2');
const dist=resolve(root,process.env.MEETING_LAYOUT_DIST||'packages/web/dist');
await access(join(dist,'index.html'));await mkdir(out,{recursive:true});
const modelOnly=process.argv.includes('--model-identity'), agendaSpinnerOnly=process.argv.includes('--agenda-spinner');
const identityModels=['opencode-go/gpt-6-luna','opencode-go/minimax-m4','opencode/muse-ember-1.1-free','opencode-go/deepseek-v4.1-flash','opencode-go/flash'];
const names=['离线部署架构师','可视化编排产品负责人','离线交付与运维工程师','离线安全与供应链合规专家','落地评审与质询官','数据迁移负责人','验收与培训负责人','系统兼容性测试负责人'];
const ids=['codex','opencode','codebuddy'],models=['deepseek-v4.1-flash-1214','opencode/deepseek-v4.1-flash-free','deepseek-v4.1-flash'];
const profiles=ids.map((id,i)=>({id,label:['Codex CLI','OpenCode','CodeBuddy CLI'][i],enabled:true,availability:'ready',launch:{bin:'fixture',args:[],stdin:true,parser:'plain'},defaultModel:models[i],logo:'/logos/'+id+'.svg'}));
const at=i=>new Date(Date.UTC(2026,11,26,13,0)+i*1000).toISOString(),id='layout-fixture',agenda='离线图书馆的借阅与归还流程',report='# 借阅工作台项目计划书\n\n## 交付目标\n\n工作人员可办理借阅与归还。';
let count=agendaSpinnerOnly?8:5,published=true,extra=false,failRead=false,legacy=false;
const notes=[];
const writes=[],calls=[];
const original=()=>{const roles=names.slice(0,count).map((name,i)=>({name,agentId:modelOnly?'opencode':ids[i%3],model:modelOnly?identityModels[i%identityModels.length]:models[i%3],responsibility:'提供可核验的方案与具体建议。',prompt:'核对相关工作。'}));
 const turns=roles.map((r,i)=>({id:'call'+i,runId:id,runTitle:agenda,role:'meeting',lane:r.name,speakerKind:'role',title:'独立评审 · '+r.name,description:'比较方案',round:1,agentId:r.agentId,agentLabel:modelOnly?'OpenCode':profiles[i%3].label,model:r.model,reasoning:{mode:'fixed',level:'high',label:'高'},startedAt:at(15+i),...(i===2?{status:'running',observedAt:at(35),progress:'整理复核反馈'}:{status:'completed',finishedAt:at(28+i)})}));
 const messages=Array.from({length:27},(_,i)=>{const role=roles[i%roles.length];return {id:'m'+i,kind:i%5===0?'host':i%5===4?'human':'agent',author:i%5===0?'主持人':i%5===4?'负责人':role.name,round:1,at:at(40+i),text:i%5===0?'**本轮结论**：先完成借还柜台的基本流程。\n\n- 登记书目，生成清晰的借阅回执。\n- 验证在断网时仍能查询借阅记录。':i%5===4?'请保留离线使用，优先完成柜台的借出、归还和查找。':'### 建议的验收方式\n\n先登记一本书，借给一位读者，再完成归还。忙碌时也应能一眼确认书号、借出人和到期日期。\n\n- 断网后仍可查找本地记录。\n- 归还后列表自动更新，不需要手动刷新。',...(i%5===4?{}:{model:role.model})};});
 const latestReview=messages.at(-1); latestReview.text='建议：柜台借出或归还时直接显示书名和结果。\n\n原因：工作人员不用再到记录页来回查找。';
 if(extra)messages.push({id:'latest',kind:'host',author:'主持人',text:'已收到新增回执，无需重复发送。',round:1,at:at(120)});
 return {id,title:'借阅服务 · 开发会议',agenda,round:1,updatedAt:at(120),status:'running',host:{agentId:'opencode',model:modelOnly?'opencode-go/gpt-6.2-astra':models[1]},mode:'auto',roles,revision:1,turns,messages,workspaceRoot:'D:/fixture/library',report:published?report:undefined,reportOutcome:published?'unresolved':undefined,reportStale:false,
 focused:{number:1,reviewers:roles.map(r=>r.name),warnings:[],investigations:[],phase:'independent',reviews:legacy?undefined:[{author:latestReview.author,approach:latestReview.text,note:{suggestion:'借出或归还时，直接显示书名和结果。',reason:'工作人员不用再到记录页来回查找。'}}],evidence:[{id:'brief',label:'离线柜台记录',excerpt:'旧台账的登记流程'}],checks:[],openIssueIds:[],issues:[]}};};
const fixture=()=>reviewOnly?reviewFixture(original(),reviewState):agendaSpinnerOnly?agendaSpinnerFixture(original()):original();
const mime={'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.html':'text/html;charset=utf-8'};
const server=createServer(async(req,res)=>{const p=new URL(req.url,'http://127.0.0.1').pathname;
 const json=(v,status=200)=>res.writeHead(status,{'content-type':'application/json;charset=utf-8','cache-control':'no-store'}).end(JSON.stringify(v));
 if(req.method!=='GET'){
   writes.push(p);
   if(reviewOnly&&p==='/api/meetings/'+id+'/adjudicate'&&req.method==='POST'){
     let body='';for await(const chunk of req)body+=chunk;const parsed=JSON.parse(body);
     if(reviewState.answers||parsed.batchId!=='q-batch'||parsed.answers?.length!==1||parsed.answers[0].questionId!=='q-scope'||!parsed.answers[0].text?.trim())return json({},409);
     reviewState.answers=parsed.answers;return json(fixture());
   }
   if(req.method==='POST' && p==='/api/meetings/'+id+'/note'){let body='';for await(const chunk of req)body+=chunk;notes.push(JSON.parse(body));return json(fixture());}
   return json({},405);
 }
 if(p==='/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('retry: 900\n:fixture\n\n');setTimeout(()=>res.end(),1400).unref();return;}
 if(p.startsWith('/api/'))calls.push(p);
 if(p==='/api/meetings/'+id)return failRead?json({},503):json(fixture());if(p==='/api/meetings/'+id+'/report')return res.writeHead(200,{'content-type':'text/markdown;charset=utf-8'}).end(report);
 if(reviewOnly&&p==='/api/meetings/'+id+'/handoff')return json({meetingId:id,review:fixture().focused,adjudications:fixture().adjudications});
 if(p==='/api/meetings')return json([fixture()]);if(p==='/api/agents')return json(profiles);
 if(p==='/api/runtime')return json({runner:'real',workspace:'git',canPickDirectory:false});
 if(p==='/api/identity')return json({actor:'验收'});if(['/api/specs','/api/runs','/api/deliveries'].includes(p))return json(p==='/api/deliveries'?{items:[],total:0}:[]);if(p.startsWith('/api/'))return json({},404);
 const dest=extname(p)?resolve(dist,'.'+decodeURIComponent(p)):join(dist,'index.html'),rel=relative(dist,dest);
 if(rel.startsWith('..')||isAbsolute(rel))return json({},404);
 try{res.writeHead(200,{'content-type':mime[extname(dest)]||'application/octet-stream'}).end(await readFile(dest));}catch{res.end();}
});
const origin=await new Promise(ok=>server.listen(0,'127.0.0.1',()=>ok('http://127.0.0.1:'+server.address().port)));
const temp=await realpath(tmpdir()),profile=await mkdtemp(join(temp,'meeting-layout-'));
const exe=process.env.BROWSER_PATH||(process.platform==='win32'?join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'):'chromium');
const browser=spawn(exe,['--headless=new','--no-first-run','--disable-gpu','--disable-background-networking','--disable-sync','--disable-extensions','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const exit=new Promise(ok=>browser.once('exit',ok));let ws,cdp;const errors=[],metrics={};
const until=async(fn,msg)=>{let e;for(let i=0;i<110;i++){try{const v=await fn();if(v)return v;}catch(x){e=x;}await sleep(95);}throw Error('Timeout: '+msg+' '+(e?.message||''));};
try{
 const port=Number((await until(()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),'Edge')).split(/\s+/)[0]);const tab=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'isolated tab');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,err)=>{ws.onopen=ok;ws.onerror=err;});const pending=new Map();let seq=0;
 ws.onmessage=e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
 if(!m.id)return;const item=pending.get(m.id);if(item){clearTimeout(item.timer);pending.delete(m.id);m.error?item.no(Error(m.error.message)):item.ok(m.result);}};
 cdp=(method,params={})=>new Promise((ok,no)=>{const n=++seq,timer=setTimeout(()=>{pending.delete(n);no(Error(method+' timeout'));},17000);pending.set(n,{timer,no,ok});ws.send(JSON.stringify({id:n,method,params}));});
 const ev=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=async expr=>{try{return await until(()=>ev(expr),expr);}catch(e){console.error(await ev('({url:location.href,active:document.activeElement?.outerHTML.slice(0,190),sheet:document.querySelector(".meeting-chat-drawer")?.open,text:document.body.innerText.slice(-280)})'),errors);throw e;}};
 const go=async tab=>{await cdp('Page.navigate',{url:origin+'/meetings/'+id+'?tab='+tab});await wait('document.readyState==="complete"');};
 const set=async(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 const shot=async label=>{if(process.env.MEETING_LAYOUT_SHOT && label!==process.env.MEETING_LAYOUT_SHOT)return;await ev('document.fonts.ready.then(()=>true)');await sleep(130);await writeFile(join(out,tag+'-'+label+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));};
 const measure=()=>ev(`(()=>{const box=s=>document.querySelector(s)?.getBoundingClientRect(),f=box('.meeting-chat-feed'),c=box('.meeting-composer'),l=box('.galaxy-stage')??box('.relay-wheel')??box('.monitor-agent-list'),nodes=[...document.querySelectorAll('.galaxy-member[data-member],.relay-worker,.monitor-agent-card')],role=nodes[0]?.getBoundingClientRect(),v=document.documentElement.clientWidth,top=document.querySelector('.studio-titlebar'),tabs=document.querySelector('.studio-tabs');return {width:v,height:innerHeight,tabCount:tabs?.querySelectorAll('[role=tab]').length,xOverflow:Math.max(0,document.documentElement.scrollWidth-v),agentHeight:role&&Math.round(role.height),visibleAgents:l&&nodes.filter(n=>{const r=n.getBoundingClientRect();return r.top>=l.top-1&&r.bottom<=Math.min(innerHeight,l.bottom)+1;}).length,roleCount:nodes.length,feedWidth:f&&Math.round(f.width),feedTop:f&&Math.round(f.top),feedHeight:f&&Math.round(f.height),composerTop:c&&Math.round(c.top),composerBottom:c&&Math.round(c.bottom),bottomGap:c?Math.round(innerHeight-c.bottom):null,mobileNav:Math.round(parseFloat(getComputedStyle(document.querySelector('.studio-shell-body')).paddingBottom))||0,windowChrome:!!top};})()`);
 await cdp('Runtime.enable');await cdp('Page.enable');await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'window.orchestratorDesktop={isDesktop:true,windowChrome:"windows-overlay"};'});await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
 if(agendaSpinnerOnly){
   await agendaSpinnerChecks({set,go,ev,wait,shot,cdp,baseline,errors,writes,metrics,refreshFailure:value=>{failRead=value;}});
 }else if(modelOnly){
   await modelIdentityChecks({set,go,ev,wait,shot,cdp,baseline,errors,writes,metrics});
 }else if(process.argv.includes('--role-cards')){
   await checkRoleColorCards({set,go,ev,wait,shot,cdp,baseline,errors,writes,metrics});
 }else if(reviewOnly){
   await reviewWorkspaceChecks({assert,ev,wait,go,set,shot,cdp,id,baseline,writes,errors,metrics,reviewState});
 }else{
 for(const [w,h,roles] of [[1920,1080,5],[1280,800,8],[900,850,5],[390,844,5]]){
   count=roles;extra=false;legacy=w===900;await set(w,h);await go('flow');await wait('document.querySelector(".meeting-galaxy")?document.querySelectorAll(".galaxy-member[data-member]").length===Math.min('+count+',6):document.querySelectorAll(".relay-worker,.monitor-agent-card").length==='+count);
   await shot('monitor-'+w);metrics['monitor'+w]=await measure();console.log(tag,'monitor',w,JSON.stringify(metrics['monitor'+w]));assert.equal(metrics['monitor'+w].xOverflow,0);if(!baseline){
     assert.equal(metrics['monitor'+w].tabCount,4);
     if(await ev('!!document.querySelector(".meeting-galaxy")')){
       const members=await ev('Array.from(document.querySelectorAll(".galaxy-member[data-member]"),e=>e.dataset.member)');
       assert.equal(members.length,Math.min(roles,6));assert.equal(new Set(members).size,members.length);
       assert(await ev('!!document.querySelector(".galaxy-hub")&&!!document.querySelector(".galaxy-history")&&!document.querySelector(".relay-board,.monitor-agent-list,.galaxy-inspector,.galaxy-follow,.galaxy-legend")'));
     }else{
       const contacts=await ev('Array.from(document.querySelectorAll(".relay-contact"),e=>e.dataset.seat)');
       assert.equal(new Set(contacts).size,contacts.length);
       assert.equal(contacts.length,Math.min(roles,((await ev('document.querySelector(".relay-board").getBoundingClientRect().width'))>=1120&&h>=730)?4:3));
       assert(await ev('!!document.querySelector(".relay-hub")&&!document.querySelector(".monitor-agent-list")'));
     }
   }
   await go('discussion');await wait('document.querySelectorAll(".meeting-line").length>=20');
   await shot('chat-'+w);metrics['chat'+w]=await measure();const m=metrics['chat'+w];console.log(tag,'chat',w,JSON.stringify(m));if(!baseline)assert.equal(m.xOverflow,0);
   if(!baseline){assert(m.feedHeight>=110,'readable chat '+JSON.stringify(m));assert(m.bottomGap>=m.mobileNav&&m.bottomGap<=m.mobileNav+42,'visible anchored composer '+JSON.stringify(m));}
   if(!baseline){
     // One full chat on every viewport; only the deliberate drawers may reveal side content.
     assert.equal(await ev('!!document.querySelector(".meeting-workspace > :is(.meeting-left,.meeting-right)")'),false);
     assert(await ev('document.querySelector(".meeting-chat-feed").clientWidth>=document.querySelector(".meeting-workspace").clientWidth*.94'));
     assert.equal(await ev('document.querySelector(".meeting-now ul").hidden'),true);
     await ev('document.querySelector(".meeting-activity-actions [aria-expanded]").click()');await wait('!document.querySelector(".meeting-now ul").hidden');
     await ev('document.querySelector(".meeting-activity-actions [aria-expanded]").click()');await wait('document.querySelector(".meeting-now ul").hidden');
     const key=async(k,code=k,vk=0,modifiers=0)=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:k,code,windowsVirtualKeyCode:vk,modifiers,...(type==='keyDown'&&k==='Enter'?{text:'\r'}:{})});};
     // Keyboard-only open, focus confinement, Escape, and restoration. A drawer doesn't replace the feed.
     await ev('document.querySelector("[data-chat-drawer=members]").focus()');await key('Enter','Enter',13);
     await wait('document.querySelector("dialog[open] button[aria-label]")===document.activeElement');
     await key('Tab','Tab',9);assert(await ev('!!document.activeElement.closest("dialog")'));
     if(w===1280){
       const scrollers=await ev('Array.from(document.querySelectorAll("dialog[open], dialog[open] *")).filter(e=>["scroll","auto"].includes(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight+1).map(e=>e.className)');
       assert.equal(scrollers.length,1,JSON.stringify(scrollers));assert(scrollers[0].includes('meeting-drawer-body'));
       await shot('members-'+w);
     }
     await key('Escape','Escape',27);await wait('!document.querySelector(".meeting-chat-drawer[open]") && document.activeElement.dataset.chatDrawer==="members"');
     await ev('document.querySelector("[data-chat-drawer=brief]").click()');await wait('!!document.querySelector("dialog[open] .meeting-decision-fold")');
     await ev('document.querySelector(".meeting-drawer-close").click()');await wait('!document.querySelector(".meeting-chat-drawer") && document.querySelector(".meeting-chat-feed").clientHeight>0');
     await ev('document.querySelector("[data-chat-drawer=members]").click()');await wait('!!document.querySelector("dialog[open] .meeting-seat-select")');
     await ev('document.querySelectorAll("dialog .meeting-seat-select")[2].click()');await wait('document.querySelector(".meeting-chat-heading h2").innerText.includes("会议记录") && !document.querySelector(".meeting-chat-drawer")');
     assert.equal(await ev('!!document.querySelector("[data-meeting-send=invite]")'),false);
     await ev('document.querySelector("[data-chat-clear]").click()');await wait('document.querySelector(".meeting-chat-heading h2").innerText==="会议群聊"');
   }
   if(!baseline&&w===1280){
     await ev('document.querySelector(".meeting-chat-feed").scrollTop=30');await wait('!!document.querySelector(".meeting-follow-bar")');
     const anchor=await ev('document.querySelector(".meeting-line").dataset.messageId'),top=await ev('document.querySelector(".meeting-chat-feed").scrollTop');
     await ev('document.querySelector(".meeting-composer textarea").focus();document.execCommand("insertText",false,"核对历史时保留输入")');
     await ev('document.querySelector("[data-chat-plan]").click()');await wait('location.pathname==="/documents"&&new URLSearchParams(location.search).get("meeting")==="'+id+'"');
     const back='[...document.querySelectorAll("a")].find(a=>a.textContent.includes("返回会议协作"))';await wait('!!('+back+')');
     extra=true;await ev(back+'.click()');await wait('!!document.querySelector(".meeting-follow-bar button") && document.querySelector(".meeting-follow-bar button").innerText.includes("1 条新发言")');
     assert.equal(await ev('document.querySelector(".meeting-line").dataset.messageId'),anchor);
     assert(Math.abs((await ev('document.querySelector(".meeting-chat-feed").scrollTop'))-top)<4,'restore the line being read');
     assert.equal(await ev('document.querySelector(".meeting-composer textarea").value'),'核对历史时保留输入');
     await shot('chat-history-'+w);
     await ev('document.querySelector(".meeting-follow-bar button").click()');await wait('!document.querySelector(".meeting-follow-bar") && document.querySelector(".meeting-chat-feed").innerText.includes("已收到新增回执")');
     // A lost connection must keep the draft, without presenting an enabled send or fabricating a reply.
     failRead=true;await ev('document.querySelector("[data-meeting-refresh]").click()');await wait('document.querySelector(".meeting-chat").dataset.stale==="true"');
     assert.equal(await ev('document.querySelector("[data-meeting-send=note]").disabled'),true);assert.equal(await ev('document.querySelector(".meeting-composer textarea").value'),'核对历史时保留输入');
     failRead=false;await ev('document.querySelector("[data-meeting-refresh]").click()');await wait('document.querySelector(".meeting-chat").dataset.stale==="false"');
     await ev('document.querySelector("[data-chat-drawer=members]").click()');await wait('!!document.querySelector("dialog[open]")');await ev('document.querySelectorAll("dialog .meeting-seat-select")[2].click()');
     await wait('document.querySelector(".meeting-chat-heading h2").innerText.includes("会议记录")');
     await ev('document.querySelector(".meeting-composer textarea").focus()');await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:2});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
     await wait('document.querySelector(".meeting-composer textarea").value===""');
     assert.deepEqual(notes,[{text:'核对历史时保留输入'}]); // only fixture, never any real model
   }
 }
 if(!baseline){await set(1280,800);published=true;
 const reader='[...document.querySelectorAll(".meeting-workspace a")].find(a=>a.pathname==="/documents"&&new URL(a.href).searchParams.get("meeting")==='+JSON.stringify(id)+')';
 await go('review');await wait('!!('+reader+')');await ev(reader+'.click()');
 await wait('location.pathname==="/documents"&&new URLSearchParams(location.search).get("meeting")==="'+id+'"');
 await go('plan');await wait('location.pathname==="/documents"&&new URLSearchParams(location.search).get("meeting")==="'+id+'"');published=false;await go('plan');await wait('new URLSearchParams(location.search).get("tab")==="review"');
 await wait('document.querySelector(".studio-tabs [aria-selected=true]")?.innerText.includes("复核与裁决")');assert.equal(await ev('!!document.querySelector(".plan-reader")'),false);}
 assert.deepEqual(errors,[]);assert.deepEqual(writes,baseline?[]:['/api/meetings/'+id+'/note']);}
 await writeFile(join(out,tag+'-metrics.json'),JSON.stringify(metrics,null,2));console.log(tag,JSON.stringify(metrics));
}finally{if(ws?.readyState===1&&cdp)await cdp('Browser.close').catch(()=>{});ws?.close();await Promise.race([exit,sleep(1250)]);if(browser.exitCode===null&&browser.signalCode===null)browser.kill();server.closeAllConnections();server.close();const made=await realpath(profile).catch(()=>null);if(made&&dirname(made)===temp&&basename(made).startsWith('meeting-layout-'))await rm(made,{recursive:true,maxRetries:5,retryDelay:200,force:true});}
