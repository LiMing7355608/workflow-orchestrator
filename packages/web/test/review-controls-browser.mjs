// Browser replay, signed source plus local mock review controls only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir,mkdtemp,readFile,realpath,rm,writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const dist=await realpath(process.argv[2]),out=path.resolve(process.argv[3]);await mkdir(out,{recursive:true});
const input=process.argv[4]?JSON.parse(await readFile(process.argv[4],'utf8')):null;
const sha='a'.repeat(40),at='2026-12-20T10:00:00Z';
const fallbackNode={id:'merge',title:'合并交付',type:'route',action:'merge',status:'completed',finishedAt:at,integrationCommit:sha,description:'',agent:'host',files:[],dependsOn:[],attempts:1,delivery:{revision:'revision-one',fileCount:0,files:[],removed:[]}};
const run=input?.run||{id:'fixture-iteration',title:'离线书目分析工作台',summary:'',goal:'分析书目',updatedAt:at,stage:'execute',status:'completed',progress:100,nodeCount:1,specVersion:'1',supervisorEnabled:true,edges:[],nodes:[fallbackNode],nodeConversations:{},conversation:[],events:[]};
const id=run.id,node=run.nodes.find(n=>n.action==='merge');
const baseline={runId:id,commit:node.integrationCommit,deliveryRevision:node.delivery.revision,generation:run.iteration?.generation||1};
const stored=input?.reviewer||{id:'independent',agentId:'opencode',label:'审查 R1',model:'fixture/independent-reviewer',reasoningEffort:'high'};
const oldRoute={...stored,id:createHash('sha256').update('old:'+stored.model).digest('hex')};
const route={id:createHash('sha256').update('review-api').digest('hex'),agentId:'review-api',model:'fixture/grok-4.7',label:'独立审查 API（演练）',reasoningEffort:'high',transport:'http-model'};
const fixtureProfile=(id,label,transport,model)=>({id,label,transport,defaultModel:model,logo:'',vendor:'fixture',enabled:true,availability:'ready',
 launch:{bin:'fixture',args:[],stdin:true,parser:'plain',modelArgs:['--model','{model}']},capabilities:{streaming:true,structured:true,resume:true,tools:true},permissionArgs:{},session:{derive:'none'},timeoutMs:2000,
 ...(id==='opencode'?{cliModelCatalog:'opencode'}:{})});
const agents=[fixtureProfile('opencode','OpenCode CLI','cli','fixture/pm-next'), fixtureProfile('codex','Codex CLI','codex-app-server','fixture/implement-new'),
 fixtureProfile('review-api',route.label,'http-model',route.model),fixtureProfile('dsh-acp','DeepSeek Harness','acp','fixture/review-next')];
const models={
 'opencode':['fixture/pm-next','fixture/implement-old','fixture/minimax-old'],
 'codex':['fixture/pm-old','fixture/implement-new'],
 'dsh-acp':['fixture/review-next'],
 'review-api':[route.model]
};
const previousTeam={plannerAgentId:'codex',planModel:'fixture/pm-old',planReasoning:'medium',modelGrants:{implement:[{agentId:'opencode',model:'fixture/implement-old',reasoning:'low'}],review:[{agentId:'opencode',model:'fixture/minimax-old',reasoning:'medium'}]},concurrency:2};
const fixtureSuggestions=[
  {id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',priority:'P1',category:'可靠性',title:'离线启动时区分数据目录不可写',problem:'目录不可写时，使用者需要知道如何恢复。',rationale:'给出可操作的路径提示，避免重复启动。',evidence:[{path:'fixture/startup.py',line:22,quote:'open(data_file)',verified:true}],acceptance:'用只读测试目录启动，界面解释原因且不修改已有数据。'},
  {id:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',priority:'P2',category:'体验',title:'保留上次使用的图表筛选',problem:'切换分析页面后可能需要重新选择筛选项。',rationale:'减少重复操作；建议先做一次交互复核。',evidence:[],acceptance:'切换页面再返回，所选筛选和结果保持一致。'},
  {id:'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',priority:'P0',category:'数据质量',title:'核对导出的统计口径',problem:'此项为测试假设，尚无文件证据。',rationale:'不应未经核实就改变统计结果。',evidence:[],acceptance:'抽取一组测试数据，对照分类、导出和明细总数。'}
];
let mode='success',unavailable=false,drop=false,reviewPosts=0,modelSimulations=0,reviewReads=0;const records=[],drafts=[],streams=new Set(),errors=[],wireIds=[],draftWire=[];let draftResponse='normal',feedbackDrop=false,feedbackInvocations=0;const feedbackWire=[];
const reviewPath='/api/runs/'+encodeURIComponent(id)+'/iteration-review';
const view=()=>({eligible:!unavailable,reason:unavailable?'模拟：没有可安全使用的审查人':undefined,baseline,reviewers:unavailable?[]:[route],
  defaultReviewerId:oldRoute.id,workspaceRoot:'D:/fixture-project',previousTeam,
 reviewAgents:[{agentId:'opencode',label:'OpenCode CLI',transport:'opencode'}, {agentId:'review-api',label:route.label,transport:'http-model'},
 {agentId:'codex',label:'Codex CLI',reason:'模拟：未提供只读适配'}].map(c=>unavailable?{...c,reason:'模拟：没有可安全使用的审查人'}:c),
 review:records[0],reviews:records});
const makePlan=(n)=>({revision:n,sha256:createHash('sha256').update('fixture-plan:'+n).digest('hex'),
 title:'Smart Library OS · 第二版项目优化方案（演练）',summary:n===1?'保留离线基线，改进检索体验、交付验证与可恢复性。':n===2?'补充离线数据恢复，并保留检索筛选。':'完善断网恢复、导出与统计口径的交付验收。',
 sections:[{id:'goals',title:'目标与范围',body:n===1?'优化本地检索与核心管理体验。':'保留原有图表及筛选，增加断网恢复。'},
 {id:'architecture',title:'架构与功能改造',body:'- 保留单进程运行及本地数据库。\n- 增加启动目录校验与明确的恢复提示。\n- 为借还及统计接口补充边界测试。'},
 {id:'acceptance',title:'交付与验收',body:n<3?'本机启动、数据回滚和前端交互均需通过复验。':'完成 Windows 离线启动、备份回滚、导出一致性与筛选持久化验收。'}],
 source:{kind:'meeting-plan',title:'Smart Library OS · 已签收立项（回放）',sha256:'f'.repeat(64),reference:'fixture/meeting-handoff.json',verified:true},
 artifactPath:'fixture/v2-plan.md',artifactReady:true,updatedAt:new Date().toISOString()});

const queueIds=[];let queueWire=0,queueInvocations=0,dropQueue=false,stopWire=0,removeWire=0,restartWire=0,pauseWire=0,resumeWire=0;
const now=()=>new Date().toISOString();
function pump(r){
 if(r.activeRequestId||r.queuePaused||!r.plan||r.status!=='completed')return;
 const q=r.feedbackQueue.find(i=>i.status==='queued');if(!q)return;
 q.status='running';r.activeRequestId=q.requestId;r.dialogue.status='running';queueInvocations++;
 r.dialogue.turns.push({id:q.requestId,role:'user',text:q.message,at:now(),requestId:q.requestId});
}
function finishInitial(r,failed=false){
 r.status=failed?'failed':'completed';r.activeRequestId=undefined;r.stopRequestedAt=undefined;
 if(failed){r.error='模拟：首次审查格式不完整';return;}
 r.plan=makePlan(1);r.suggestions=fixtureSuggestions;r.dialogue={sessionId:r.id,mode:'app-managed',status:'ready',requests:[],turns:[{id:r.id+'-initial',role:'assistant',text:'已生成完整 V2 方案（演练）',at:now()}]};pump(r);
}
function finishQueue(r,failed=false){
 const q=r.feedbackQueue.find(q=>q.requestId===r.activeRequestId);assert(q);
 q.status=failed?'failed':'completed';r.activeRequestId=undefined;r.dialogue.status=failed?'failed':'ready';
 if(failed){q.error='模拟额度用尽';r.queuePaused=true;return;}
 r.plan=makePlan(r.plan.revision+1);q.planRevision=r.plan.revision;r.dialogue.turns.push({id:q.requestId+'-A',role:'assistant',text:'同一审查已纳入追加要求（演练）',at:now(),requestId:q.requestId});pump(r);
}
const readBody=async req=>{let raw='';for await(const c of req)raw+=c;return JSON.parse(raw);};
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(d,status=200)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(d));
 if(u===reviewPath&&req.method==='GET')return send(view());
 if(u===reviewPath&&req.method==='POST'){
  const b=await readBody(req);reviewPosts++;assert.equal(b.agentId,route.agentId);assert.equal(b.model,route.model);assert.equal(b.reasoningEffort,'high');assert.equal(b.expectedCommit,baseline.commit);assert.equal(b.deliveryRevision,baseline.deliveryRevision);assert(b.authorized);
  const existing=records.find(x=>x.id===b.requestId);if(existing){assert.equal(existing.focus,b.focus);return send(view(),202);}
  records.unshift({id:b.requestId,status:'running',mode:'mock',baseline,reviewer:route,focus:b.focus,suggestions:[],feedbackQueue:[],restartRequests:[],activeRequestId:b.requestId,createdAt:now(),updatedAt:now(),monitor:[{requestId:b.requestId,events:[{kind:'accepted',at:now()},{kind:'dispatched',at:now()}]}]});modelSimulations++;return send(view(),202);
 }
 if(u.startsWith(reviewPath+'/')&&req.method==='POST'){
  const b=await readBody(req),r=records.find(v=>v.id===b.reviewId);assert(r);assert.equal(b.expectedCommit,baseline.commit);assert.equal(b.deliveryRevision,baseline.deliveryRevision);
  const action=u.slice(reviewPath.length);if(action!=='/feedback-queue/cancel')assert(b.authorized);
  if(action==='/feedback-queue'||action==='/feedback-queue/retry'){
   queueWire++;queueIds.push(b.requestId);const existing=r.feedbackQueue.find(x=>x.requestId===b.requestId);if(existing)return send(view(),202);
   const prior=action.endsWith('/retry')?r.feedbackQueue.find(q=>q.requestId===b.failedRequestId):undefined;
   const q={requestId:b.requestId,message:prior?.message||b.message,status:'queued',createdAt:now(),updatedAt:now()};assert(q.message.trim());r.feedbackQueue.push(q);if(prior)r.queuePaused=false;pump(r);
   if(dropQueue){dropQueue=false;res.destroy();return;}return send(view(),202);
  }
  if(action==='/feedback-queue/cancel'){const q=r.feedbackQueue.find(x=>x.requestId===b.requestId);if(q.status!=='queued')return send({message:'模拟：已派发，不能撤销'},409);q.status='cancelled';return send(view());}
  if(action==='/pause'){pauseWire++;r.queuePaused=true;return send(view());}
  if(action==='/resume'){resumeWire++;r.queuePaused=false;pump(r);return send(view());}
  if(action==='/stop'){stopWire++;assert.equal(b.expectedActiveRequestId,r.activeRequestId);r.stopRequestedAt=now();r.queuePaused=true;
   if(r.plan){const q=r.feedbackQueue.find(q=>q.status==='running');if(q)q.status='interrupted';r.dialogue.status='interrupted';}else r.status='cancelled';r.activeRequestId=undefined;return send(view());}
  if(action==='/restart'){restartWire++;assert(!r.plan);assert(['failed','interrupted','cancelled'].includes(r.status));r.status='running';r.activeRequestId=b.requestId;r.stopRequestedAt=undefined;r.restartRequests.push({requestId:b.requestId,status:'running',createdAt:now(),updatedAt:now()});modelSimulations++;return send(view(),202);}
  if(action==='/remove'){removeWire++;assert(!r.plan&&!r.activeRequestId&&!r.feedbackQueue.some(q=>['queued','running'].includes(q.status)));records.splice(records.indexOf(r),1);return send(view());}
  return send({message:'Fixture: unexpected action '+action},400);
 }
  if(req.method!=='GET')return send({},405);
  if(u==='/api/agents')return send(agents);
  if(u==='/api/runtime')return send({runner:'real',workspace:'git',concurrency:2,plannerAgentId:'codex',defaultWorkspaceRoot:'D:/fixture-something-else'});
  const modelRoute=u.match(/^\/api\/agents\/([^/]+)\/models$/);
  if(modelRoute){const list=models[modelRoute[1]]||[];return send({models:list.map(id=>({id,name:id,group:'演练模型',reasoning:{levels:[{id:'low',label:'低'},{id:'medium',label:'中'},{id:'high',label:'高'}]}})),defaultModel:list[0],source:'fixture',checkedAt:at});}
  if(u==='/api/runs/'+id)return send(run);
  if(/^\/api\/runs\/dry-draft-\d+$/.test(u))return send({...run,id:u.split('/').at(-1),title:'隔离草案',nodes:[],events:[],progress:0,nodeCount:0,status:'draft',stage:'spec'});
  if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:7,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
  if(u==='/api/runs')return send([run]);
  if(u==='/api/agents/activity')return send({mode:'fixture',active:0,intervals:[]});if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
  if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
  if(u.startsWith('/api/'))return send({},404);
  const name=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),relative=path.relative(dist,name);
  if(relative.startsWith('..')||path.isAbsolute(relative))return send({},404);
  try{const bytes=await readFile(name);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2'})[path.extname(name)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(fn,label){let last;for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(75);}throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+host.address().port;
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);if(!exe)throw Error('Set CHROMIUM_PATH.');
const tmp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(tmp,'workflow-review-controls-'));
const cp=spawn(exe,['--headless=new','--disable-gpu','--disable-sync','--disable-extensions','--disable-background-networking','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(r=>{cp.once('exit',r);cp.once('error',r);});let sock;const foreign=[];
try{
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'devtools'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'page');
 sock=new WebSocket(page.webSocketDebuggerUrl);await new Promise((ok,no)=>{sock.addEventListener('open',ok,{once:true});sock.addEventListener('error',no,{once:true});});
 const pending=new Map();let seq=0;sock.addEventListener('message',e=>{const m=JSON.parse(e.data);
 if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
 if(m.method==='Network.requestWillBeSent' && /^https?:/.test(m.params.request.url) && !m.params.request.url.startsWith(base+'/'))foreign.push(m.params.request.url);
 if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{const n=++seq;pending.set(n,[ok,no]);sock.send(JSON.stringify({id:n,method,params}));});
 const ev=async expression=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=(q,s)=>until(()=>ev(q),s), dialog='document.querySelector("dialog.iteration-composer[open]")';
 const click=async s=>ev('(()=>{const e='+dialog+'?.querySelector('+JSON.stringify(s)+');if(!e||e.disabled)return false;e.click();return true})()');
 const key=async k=>{for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:k,code:k,windowsVirtualKeyCode:k==='Escape'?27:9});};
 const size=(width,height)=>cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 const go=async()=>{await cmd('Page.navigate',{url:base+'/runs/'+id});await wait('!!document.querySelector("[data-next-round]")','entry');};
 const open=async()=>{await ev('document.querySelector("[data-next-round]").click()');await wait('!!'+dialog,'composer');};
 const type=async s=>{await ev(dialog+'.querySelector(".ir-manual textarea").focus()');await cmd('Input.insertText',{text:s});};
 async function snap(name,label){
   const box=await ev('(()=>{const d='+dialog+';let a=d.querySelector(".ir-head");const flag=document.createElement("small");flag.setAttribute("data-test-stamp","");flag.textContent='+JSON.stringify(label)+';flag.style.cssText="font-size:10px;color:#45627e;align-self:flex-end;margin-left:auto;";a.insertBefore(flag,a.lastElementChild);let b=d.getBoundingClientRect();return {x:Math.max(0,Math.floor(b.x)-5),y:Math.max(0,Math.floor(b.y)-5),width:Math.ceil(b.width)+10,height:Math.ceil(b.height)+10,scale:1};})()');
   await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',clip:box,captureBeyondViewport:false})).data,'base64'));await ev(dialog+'.querySelector("[data-test-stamp]").remove()');
 }
 const geom=async()=>ev('(()=>{let d='+dialog+',b=d.querySelector(".ir-body"),f=d.querySelector(".ir-foot"),r=d.getBoundingClientRect();return {x:r.x,w:r.width,h:r.height,overflow:d.scrollWidth-d.clientWidth,bodyOverflow:b.scrollWidth-b.clientWidth,footerVisible:f.getBoundingClientRect().bottom<=innerHeight,content:Math.round(b.scrollHeight),viewport:innerWidth}})()');
 const choose=async(sel,value)=>ev('(()=>{const e='+dialog+'.querySelector('+JSON.stringify(sel)+');if(!e||e.matches(":disabled"))throw Error("cannot change "+'+JSON.stringify(sel)+');e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("change",{bubbles:true}));return e.value})()');
 const buttonText=async(scope,txt)=>ev('(()=>{const e=[...'+dialog+'.querySelectorAll('+JSON.stringify(scope+' button')+')].find(e=>e.textContent.trim()=== '+JSON.stringify(txt)+');if(!e||e.matches(":disabled"))return false;e.click();return true})()');
 const chooseModel=async(scope,model,effort,depthLabel)=>{
   await wait('!!'+dialog+'.querySelector('+JSON.stringify(scope+' button[aria-labelledby][aria-expanded]')+')','model picker');
   await sleep(160);await click(scope+' button[aria-labelledby][aria-expanded]');await sleep(220);
   if(await ev('!!'+dialog+'.querySelector('+JSON.stringify(scope+' button[aria-labelledby][aria-expanded=false]')+')'))await click(scope+' button[aria-labelledby][aria-expanded]');
   const option=scope+' button[data-model-option][title="'+model+'"]';
   await wait('!!'+dialog+'.querySelector('+JSON.stringify(option)+')','catalog '+model);await click(option);
   if(effort){const depth=scope+' select[aria-label="'+depthLabel+'思考深度"]';await wait('!!'+dialog+'.querySelector('+JSON.stringify(depth)+')','effort list');await choose(depth,effort);}
 };
 const chooseReview=async()=>{
   if(await ev('!!'+dialog+'.querySelector(".ip-route-options:not([open])")'))await click('.ip-route-options summary');
   const select='select[aria-label="独立审查 Agent"]';await wait('!!'+dialog+'.querySelector('+JSON.stringify(select+' option[value="review-api"]')+')','review chooser');
   assert.equal(await ev('!'+dialog+'.querySelector('+JSON.stringify(select+' option[value="codex"]')+')'),true);
   if(!records.some(r=>r.plan))assert.equal(await ev('Array.from('+dialog+'.querySelectorAll(".ir-unavailable")).some(e=>e.textContent.includes("Codex CLI")&&e.textContent.includes("模拟：未提供只读适配"))'),true);
   await choose(select,route.agentId);await chooseModel('[data-iteration-review-route]',route.model,'high','独立审查模型');
   await wait('!'+dialog+'.querySelector("[data-generate-review]").disabled','explicit route ready');
 };

 const any=sel=>ev('!!'+dialog+'.querySelector('+JSON.stringify(sel)+')');
 const textIn=text=>wait(dialog+'.innerText.includes('+JSON.stringify(text)+')','dialog '+text);
 const value=sel=>ev(dialog+'.querySelector('+JSON.stringify(sel)+')?.value');
 const ready=sel=>wait('!!'+dialog+'.querySelector('+JSON.stringify(sel)+')&&!'+dialog+'.querySelector('+JSON.stringify(sel)+').disabled','ready '+sel);
 const setText=async(sel,text)=>{await ready(sel);await ev(dialog+'.querySelector('+JSON.stringify(sel)+').focus()');await ev(dialog+'.querySelector('+JSON.stringify(sel)+').select()');await cmd('Input.insertText',{text});};
 const hit=async sel=>{await ready(sel);assert(await click(sel));};
 const close=async()=>{await click('.ir-close');await wait('!'+dialog,'closed');};
 const composerKey='orchestrator.iteration-composer.v1:'+JSON.stringify([id,baseline.commit,baseline.deliveryRevision]);
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);await go();
 await ev('localStorage.setItem('+JSON.stringify(composerKey)+','+JSON.stringify(JSON.stringify({text:'旧草稿：参照苹果设计，优化前端',reviewerId:'',receiptId:'',picks:{}}))+')');
 await open();await ready('[data-review-focus]');assert.equal(reviewPosts,0);assert(!await any('.ir-manual textarea'));assert(!await ev(dialog+'.innerText.includes("可能有相似偏差")'));
 await chooseReview();assert.equal(await value('[data-review-focus]'),'');assert(await buttonText('.ir-review-focus','沿用此前需求草稿'));assert.equal(await value('[data-review-focus]'),'旧草稿：参照苹果设计，优化前端');assert.equal(reviewPosts,0);
 await snap('01-initial-focus','隔离审查演练');await hit('[data-generate-review]');await ready('[data-review-queue-input]');
 const r=records[0];assert.equal(r.focus,'旧草稿：参照苹果设计，优化前端');assert.equal(modelSimulations,1);assert(!await any('.ir-manual textarea'));
 assert.equal(await ev(dialog+'.querySelectorAll(".ip-model > [data-model-review-state]").length'),1);assert.equal(await ev(dialog+'.querySelector(".ip-model [data-review-state-label]").textContent'),'审查中');
 assert.equal(await ev(dialog+'.querySelectorAll(".ip-chat > .ip-pane-head, .ir-live").length'),0);
 assert.equal(await ev('getComputedStyle('+dialog+'.querySelector(".ip-model > [data-model-review-state] i")).animationName'),'review-model-pulse');
 await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});assert.equal(await ev('getComputedStyle('+dialog+'.querySelector(".ip-model > [data-model-review-state] i")).animationName'),'none');await cmd('Emulation.setEmulatedMedia',{features:[]});

 await hit('.ir-model-receipts');await ready('[data-review-receipts]');await textIn('已交给客户端');assert(!await any('[data-review-live-note]'));
 r.monitor[0].events.push({kind:'read',count:2,at:now()},{kind:'public_output',chars:145,at:now()},{kind:'public_note',note:'公开反馈：已看过签收界面，正在核对导出。',at:now()});
 await ready('[data-review-live-note]');await textIn('读取签收代码 · 2 次');assert.equal(modelSimulations,1);
 await snap('01b-live-receipts','离线演练：可复核的客户端与模型回执');await hit('.ir-model-receipts');assert(!await any('[data-review-receipts]'));
 await setText('[data-review-queue-input]','补充：核对动效与排版');dropQueue=true;await hit('[data-send-review-queue]');await textIn('已排队');assert.equal(r.feedbackQueue.length,1);assert.equal(queueInvocations,0);
 await hit('[data-pause-review]');await until(()=>r.queuePaused,'paused');await textIn('后续已暂停');
 await setText('[data-review-queue-input]','这一条准备撤销');await hit('[data-send-review-queue]');await until(()=>r.feedbackQueue.length===2,'second queue');
 await hit('[data-cancel-queued="'+r.feedbackQueue[1].requestId+'"]');await until(()=>r.feedbackQueue[1].status==='cancelled','cancel queued');assert.equal(queueInvocations,0);await snap('02-running-queue','隔离演练：当前调用未被抢占');
 await close();await open();await textIn('已排队');assert.equal(modelSimulations,1);assert.equal(new Set(queueIds).size,2);assert.equal(r.feedbackQueue.length,2);
 finishInitial(r);await textIn('修订 1');assert.equal(queueInvocations,0);assert(await ev(dialog+'.querySelector("[data-adopt-plan]").disabled'));
 await hit('[data-pause-review]');await until(()=>queueInvocations===1,'explicit resume');await textIn('处理中');
 await setText('[data-review-queue-input]','第二轮审查修订');await hit('[data-send-review-queue]');await until(()=>r.feedbackQueue.length===3,'queue during feedback');
 assert.equal(queueInvocations,1);await ready('[data-stop-review]');const activeId=r.activeRequestId;await hit('[data-stop-review]');assert.equal(stopWire,0);await hit('[data-confirm-review-control="stop"]');await until(()=>!r.activeRequestId,'stopped exact call');
 assert.equal(r.feedbackQueue[0].requestId,activeId);assert.equal(r.feedbackQueue[0].status,'interrupted');assert.equal(r.plan.revision,1);assert(r.queuePaused);
 await textIn('未纳入 · 中断');assert(await ev(dialog+'.querySelector("[data-adopt-plan]").disabled'));
 await hit('[data-pause-review]');await until(()=>queueInvocations===2,'resume queue');finishQueue(r,true);
 await textIn('未纳入 · 失败');const failedId=r.feedbackQueue[2].requestId;await hit('[data-retry-queued="'+failedId+'"]');await until(()=>queueInvocations===3,'explicit retry');
 const retry=r.feedbackQueue.at(-1);assert.notEqual(retry.requestId,failedId);assert.equal(retry.message,r.feedbackQueue[2].message);finishQueue(r);
 await textIn('修订 2');await ready('[data-adopt-plan]');assert.equal(r.reviewer.model,route.model);assert.equal(reviewPosts,1);await snap('03-settled-queue','同一审查会话演练');
 await chooseReview();await hit('[data-generate-review]');await until(()=>records.length===2,'new explicit review');
 const next=records[0],logicalId=next.id;await hit('[data-stop-review]');await hit('[data-confirm-review-control="stop"]');await until(()=>next.status==='cancelled','initial cancelled');
 await textIn('已终止');await hit('[data-restart-review]');await hit('[data-confirm-review-control="restart"]');await until(()=>restartWire===1&&next.status==='running','restart accepted');assert.equal(next.id,logicalId);assert.equal(next.reviewer.model,route.model);assert.equal(next.focus,r.focus);
 delete next.monitor;next.incomplete={partial:{assistantMessage:'历史公开反馈，仍未采纳。'}};finishInitial(next,true);next.restartRequests[0].status='failed';await textIn('模拟：首次审查格式不完整');await hit('.ir-meta .ir-model-receipts');await textIn('这条历史记录未保存过程回执');await textIn('历史公开反馈，仍未采纳。');await hit('.ir-meta .ir-model-receipts');await hit('[data-remove-review]');assert.equal(removeWire,0);
 await hit('[data-confirm-review-control="remove"]');await until(()=>records.length===1,'removed terminal failed');await textIn('修订 2');assert.equal(records[0].id,r.id);assert(!await any('[data-remove-review]'));
 await size(390,844);await sleep(160);const narrow=await geom();assert.equal(narrow.overflow,0);assert.equal(narrow.bodyOverflow,0);assert(narrow.footerVisible);
 await size(1440,900);await hit('[data-direct-iteration]');await ready('.ir-manual textarea');assert.equal(await value('.ir-manual textarea'),'旧草稿：参照苹果设计，优化前端');assert(!await any('[data-review-queue-input]'));
 assert.equal(drafts.length,0);assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 const result={pass:true,baseline,reviewPosts,modelSimulations,queueWire,queueInvocations,pauseWire,resumeWire,stopWire,restartWire,removeWire,narrow,actualModelCalls:0,actualPMCalls:0,actualDrafts:0,errors,foreign,checks:['explicit initial focus and legacy copy','no PM input in review mode','running queue explicit, single model-card status and reduced-motion pulse','live public receipts / queue guidance / historical failure evidence','lost ACK one request','pause keeps current call and queue','cancel unsent','reopen no new call','resume serializes queue','stop exact call preserves plan','retry failed requirement new UUID same text','adoption blocked during pending work','restart same logical review','soft-remove only failed no-plan after confirmation','390px no overflow','explicit direct path preserves old draft']};
 await writeFile(path.join(out,'review-controls-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{
 if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();
 for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-review-controls-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});
}

