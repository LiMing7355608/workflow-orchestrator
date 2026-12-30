// Headless interaction test. Local fixture transport only; never contacts a real model or PM.
// Usage: node test/iteration-review-browser.mjs <web-dist> <evidence-dir> [read-only baseline JSON]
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
const host=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1').pathname;
  const send=(d,status=200)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(d));
  if(u===reviewPath && req.method==='GET'){reviewReads++;return send(view());}
  if(u===reviewPath && req.method==='POST'){
    let body='';for await(const chunk of req)body+=chunk;const b=JSON.parse(body);reviewPosts++;wireIds.push(b.requestId);
    assert.equal(b.agentId,route.agentId);assert.equal(b.model,route.model);assert.equal(b.reasoningEffort,'high');assert(!b.reviewerId);assert.equal(b.authorized,true);assert.equal(b.expectedCommit,baseline.commit);assert.equal(b.deliveryRevision,baseline.deliveryRevision);assert.match(b.requestId,/^[a-f0-9-]{36}$/i);
    let rec=records.find(r=>r.id===b.requestId); if(!rec){
      modelSimulations++;rec={id:b.requestId,mode:'mock',status:'running',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),baseline,reviewer:route,focus:b.focus,scope:{filesRead:4,bytesRead:5600,filesAvailable:8},suggestions:[]};records.unshift(rec);const failure=mode==='failed';
      setTimeout(()=>{rec.status=failure?'failed':'completed';if(!failure){rec.plan=makePlan(1);rec.dialogue={sessionId:rec.id,mode:'app-managed',status:'ready',requests:[],turns:[{id:'initial',role:'assistant',text:'已核对签收资料，生成完整第二版项目方案。欢迎补充改进意见。',at:new Date().toISOString()}]};}rec.error=failure?'模拟：额度用尽，未取得可采用的建议。':undefined;rec.suggestions=failure?[]:fixtureSuggestions;},300);
    }
    if(drop){drop=false;res.destroy();return;}return send(view(),202);
  }
  if(u===reviewPath+'/dialogue'&&req.method==='POST'){
    let raw='';for await(const c of req)raw+=c;const b=JSON.parse(raw),rec=records.find(r=>r.id===b.reviewId);assert(rec?.dialogue);assert.equal(b.authorized,true);assert.match(b.requestId,/^[a-f0-9-]{36}$/i);
    feedbackWire.push(b);const prev=rec.dialogue.requests.find(v=>v.requestId===b.requestId);
    if(prev)return send(view(),202);
    assert.equal(b.expectedPlanRevision,rec.plan.revision);assert.equal(b.expectedPlanSha256,rec.plan.sha256);assert(b.message.trim());
    feedbackInvocations++;const request={requestId:b.requestId,status:'running',baseRevision:rec.plan.revision,baseSha256:rec.plan.sha256};
    rec.dialogue.requests.push(request);rec.dialogue.status='running';rec.dialogue.turns.push({id:b.requestId,role:'user',text:b.message,at:new Date().toISOString(),requestId:b.requestId});
    setTimeout(()=>{rec.plan=makePlan(rec.plan.revision+1);rec.dialogue.status='ready';request.status='completed';rec.dialogue.turns.push({id:b.requestId+'-answer',role:'assistant',text:'已根据你的反馈修订目标、实施范围与验收条件。',at:new Date().toISOString(),requestId:b.requestId,planRevision:rec.plan.revision});},550);
    if(feedbackDrop){feedbackDrop=false;return send({message:'模拟：反馈回执丢失'},503);}return send(view(),202);
  }
  if(u==='/api/runs'&&req.method==='POST'){
    let raw='';for await(const c of req)raw+=c;const b=JSON.parse(raw);assert.match(b.iterationRequestId,/^[a-f0-9-]{36}$/i);draftWire.push(b);assert.equal(b.iterationReconfigure,true);assert.equal(b.iterationDeliveryRevision,baseline.deliveryRevision);
    assert(b.plannerAgentId);assert(b.roleModels.plan);assert(b.modelGrants.implement.length);assert(b.modelGrants.review.length);
    assert.equal(b.workspaceRoot,undefined);assert.equal(b.artifactGate,'nonempty-files-v1');assert.equal(b.requireApplication,true);
    if(draftResponse==='stale-plan'){draftResponse='normal';const rec=records.find(r=>r.id===b.iterationReview?.reviewId);assert(rec);rec.plan=makePlan(rec.plan.revision+1);return send({error:'iteration_review_selection',message:'模拟：采纳的计划已变化，未创建新草案。'},409);}
    if(b.iterationReview?.planSha256){const rec=records.find(r=>r.id===b.iterationReview.reviewId);assert(rec);assert.equal(b.iterationReview.planRevision,rec.plan.revision);assert.equal(b.iterationReview.planSha256,rec.plan.sha256);}
    if(draftResponse==='invalid'){draftResponse='normal';return send({message:'模拟：参数未通过，未创建草案。'},400);}
    const prior=drafts.findIndex(d=>d.iterationRequestId===b.iterationRequestId);if(prior>=0){assert.deepEqual(drafts[prior],b);return send({id:'dry-draft-'+(prior+1),status:'draft'});}
    drafts.push(b);
    if(draftResponse==='lost'){draftResponse='normal';return send({message:'模拟：草案请求回执丢失。'},503);}
    return send({id:'dry-draft-'+drafts.length,status:'draft'},201);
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
const tmp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(tmp,'workflow-iteration-ui-'));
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
 const type=async s=>{await ev('('+dialog+'.querySelector(".ir-manual textarea")||'+dialog+'.querySelector("[data-review-focus]")).focus()');await cmd('Input.insertText',{text:s});};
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
 const advance=async()=>{await click('[data-next-iteration-step]');await wait('!!'+dialog+'.querySelector("[data-iteration-team]")','team step');await wait('!'+dialog+'.querySelector("[data-create-iteration]").disabled','prior team ready');};
 const stepBack=async()=>{assert(await buttonText('.ir-foot','上一步'));await wait('!!'+dialog+'.querySelector(".ir-manual textarea, [data-review-focus], [data-review-workspace]")','back to review');};
 const changeTeam=async()=>{
   const pm='.ir-team-section:first-of-type';
   await choose('select[aria-label="编排器"]','opencode');await chooseModel(pm,'fixture/pm-next','high','编排器模型');
   for(const [role,label,agent,model] of [['implement','实现','codex','fixture/implement-new'],['review','审查','dsh-acp','fixture/review-next']]){
     const section='[data-grant-role="'+role+'"]';
     await click(section+' [data-grant-edit]');await choose(section+' select[aria-label="'+label+' CLI"]',agent);
     await chooseModel(section,model,'high',label+'候选模型');await wait('Array.from('+dialog+'.querySelectorAll('+JSON.stringify(section+' button')+')).some(b=>b.textContent.trim()==='+JSON.stringify('保存'+label+'模型')+'&&!b.disabled)','grant ready');
     assert(await buttonText(section,'保存'+label+'模型'));
   }
   assert(await buttonText('[aria-label="并行上限"]','4'));
 };
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);await go();await open();
 await wait('!!'+dialog+'.querySelector("[data-generate-review]")','route list loaded');
 assert.equal(reviewPosts,0);assert.equal(drafts.length,0);assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'));
 assert.equal(await ev(dialog+'.querySelector("select[aria-label^=独立审查]").value'),'');
 const layoutDesktop=await geom();await snap('01-review-entry','已签收基线 · 接口演练');
 await click('.ir-baseline summary');assert((await ev(dialog+'.innerText')).includes(baseline.commit));await click('.ir-baseline summary');
 const manual='保留既有检索，在结果表增加导出。';await chooseReview();await type(manual);
 assert.equal(reviewPosts,0);await snap('02-independent-route','模拟路由 · 不消耗额度');
 await click('[data-generate-review]');await click('[data-generate-review]');await wait('!!'+dialog+'.querySelector("[data-adopt-plan]")','complete plan');
 assert.equal(reviewPosts,1);assert.equal(modelSimulations,1);assert.equal(drafts.length,0);
 assert.equal(await ev(dialog+'.querySelectorAll("input:checked").length'),0);
 assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'),'a returned plan requires explicit adoption');
 await click('[data-adopt-plan]');assert(!await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'));
 const firstReceipt=records[0].id;
 const chatText=async s=>{await ev(dialog+'.querySelector(".ip-feedback textarea").focus()');await cmd('Input.insertText',{text:s});};
 await chatText('增补离线数据恢复，保留图表');await click('[data-send-feedback]');await click('[data-send-feedback]');
 await until(()=>feedbackInvocations===1,'one explicit feedback');assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'));
 await wait(dialog+'.innerText.includes("修订 2")','first revision returned');assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'));
 await click('[data-adopt-plan]');
 await chatText('补全导出统计口径与Windows离线启动的验收');feedbackDrop=true;await click('[data-send-feedback]');
 await wait(dialog+'.innerText.includes("修订 3")','latest revision after lost feedback ACK');
 assert.equal(records[0].id,firstReceipt);assert.equal(records[0].dialogue.sessionId,firstReceipt);assert.equal(feedbackInvocations,2);
 assert.equal(await ev(dialog+'.querySelectorAll("[data-review-turn=user]").length'),2);
 assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'),'revision 3 not silently adopted');
 await click('[data-adopt-plan]');await click('.ip-advice summary');
 await click('[data-suggestion=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa] input[type=checkbox]');
 await click('[data-suggestion=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa] .ir-disclose');
 assert((await ev(dialog+'.innerText')).includes('fixture/startup.py:22'));await click('[data-suggestion=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa] .ir-disclose');
 await click('.ip-advice summary');await ev(dialog+'.querySelector(".ir-body").scrollTop=45');await snap('03-iterated-plan','真实签收基线 · 模拟反馈与方案');
 await advance();assert.equal(drafts.length,0);await changeTeam();await ev(dialog+'.querySelector(".ir-body").scrollTop=0');await sleep(160);await snap('04-team-reconfigured','新团队为演练配置');
 await stepBack();assert.equal(await ev(dialog+'.querySelector("[data-review-focus]").value'),manual);await advance();
 assert.equal(await ev(dialog+'.querySelector("select[aria-label=编排器]").value'),'opencode');
 await key('Escape');await go();await open();await wait('!!'+dialog+'.querySelector("[data-iteration-team]")','reload second step');await wait('!'+dialog+'.querySelector("[data-create-iteration]").disabled','restored live catalog and plan');
 assert.equal(await ev(dialog+'.querySelector("select[aria-label=编排器]").value'),'opencode');
 await size(390,844);await sleep(150);const layoutNarrow=await geom();assert.equal(layoutNarrow.overflow,0);assert.equal(layoutNarrow.bodyOverflow,0);assert(layoutNarrow.footerVisible);await snap('05-team-mobile','演练');
 draftResponse='stale-plan';await click('[data-create-iteration]');await wait('!!'+dialog+'.querySelector("[data-adopt-plan]")','stale plan returns to review');
 assert.equal(drafts.length,0);const staleKey=draftWire.at(-1).iterationRequestId;await wait(dialog+'.innerText.includes("修订 4")','refresh newer plan');
 assert(await ev(dialog+'.querySelector("[data-next-iteration-step]").disabled'));await click('[data-adopt-plan]');await advance();
 await click('[data-create-iteration]');await wait("location.pathname.endsWith('/dry-draft-1')",'separate route');assert.notEqual(drafts[0].iterationRequestId,staleKey);
 const created=drafts[0];assert.equal(created.requireApplication,true);assert.equal(created.artifactGate,'nonempty-files-v1');assert.equal(created.goal,'按已采纳的迭代方案规划下一版');assert.equal(records[0].focus,manual);assert.equal(created.plannerAgentId,'opencode');assert.equal(created.roleModels.plan,'fixture/pm-next');
 assert.equal(created.roleReasoning.plan,'high');assert.equal(created.modelGrants.implement[0].agentId,'codex');assert.equal(created.modelGrants.review[0].agentId,'dsh-acp');assert.equal(created.concurrency,4);
 assert.deepEqual(created.iterationReview,{reviewId:firstReceipt,suggestionIds:['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],planRevision:4,planSha256:makePlan(4).sha256});
 unavailable=true;await go();await open();await wait(dialog+'.innerText.includes("没有可安全使用的审查人")','unavailable');await click('[data-direct-iteration]');await type('只手写需求');await advance();await click('[data-create-iteration]');
 await wait("location.pathname.endsWith('/dry-draft-2')",'manual navigation');assert(!drafts[1].iterationReview);assert.equal(drafts[1].goal,'只手写需求');assert.equal(reviewPosts,1);
 unavailable=false;mode='failed';await size(1440,900);await go();await open();await chooseReview();await click('[data-generate-review]');await wait(dialog+'.innerText.includes("额度用尽")','honest quota failure');assert.equal(reviewPosts,2);
 mode='success';await chooseReview();drop=true;await click('[data-generate-review]');await wait('!!'+dialog+'.querySelector("[data-adopt-plan]")','lost review ACK');assert.equal(modelSimulations,3);
 assert.equal(new Set(wireIds).size,3);const wire=reviewPosts;await sleep(350);assert.equal(reviewPosts,wire);
 await click('[data-adopt-plan]');await advance();draftResponse='lost';await click('[data-create-iteration]');
 await wait('!!'+dialog+'.querySelector("[data-draft-recovery]")','unconfirmed frozen team');const wireBefore=draftWire.length;
 assert(await ev(dialog+'.querySelector(".ir-team-fieldset").disabled'));await key('Escape');await go();await open();await wait('!!'+dialog+'.querySelector("[data-draft-recovery]")','reload frozen request');
 assert.equal(draftWire.length,wireBefore);assert(await ev(dialog+'.querySelector(".ir-team-fieldset").disabled'));await click('[data-create-iteration]');
 await wait("location.pathname.endsWith('/dry-draft-3')",'replay exact prior draft');assert.equal(drafts.length,3);assert.deepEqual(draftWire.at(-1),drafts[2]);assert.equal(drafts[2].goal,'按已采纳的迭代方案规划下一版');assert.deepEqual(drafts[2].iterationReview.suggestionIds,[]);
 await go();await open();await click('[data-direct-iteration]');await type('被拒绝的需求');await advance();draftResponse='invalid';await click('[data-create-iteration]');
 await wait(dialog+'.innerText.includes("参数未通过")','definite validation failure');const invalidKey=draftWire.at(-1).iterationRequestId;
 await stepBack();await ev(dialog+'.querySelector(".ir-manual textarea").select()');await type('修订后的需求');await advance();await click('[data-create-iteration]');
 await wait("location.pathname.endsWith('/dry-draft-4')",'new intent');assert.equal(drafts.length,4);assert.equal(drafts[3].goal,'修订后的需求');assert.notEqual(drafts[3].iterationRequestId,invalidKey);
 assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);assert.equal(run.status,'completed');
 const result={pass:true,baseline,source:input?'Signed run projection; synthetic local review and draft responses.':'Synthetic fixtures only.',route,desktop:layoutDesktop,mobile:layoutNarrow,reviewReads,reviewPostCount:reviewPosts,modelSimulations,actualModelCalls:0,actualPMCalls:0,actualDrafts:0,fixtureDrafts:drafts.length,feedbackInvocations,feedbackWireCount:feedbackWire.length,draftWireCount:draftWire.length,foreignRequests:foreign,errors,checks:['no model call on fresh dialog open','complete plan returned with public transcript and source','two explicit feedback rounds in same logical conversation','version 1 and 2 adoption invalidated by revisions; only latest exact plan imported','feedback ACK loss reconciled from same persisted request identity','plan-only adoption supported','server rejects stale selected plan; explicit reread/adopt latest and new create UUID','independent CLI/API route selected from actual shared model directory','next step uses shared planner and grant editors','changing all roles, depth & parallel succeeds before any new draft','previous-step navigation and reload retain both steps','initial focus retained and not silently used as PM requirement','exact model after explicit click','double click one receipt','delayed GET polling','no default picks, even P0','evidence disclosure and unverified distinction','preserve selection and text on reload','mobile no overflow and sticky footer','selected only or manual-only draft','quota failure then explicit retry new id','dropped ack recovers without rerun','draft ack failure + reload freezes exact body and UUID; explicit replay returns same draft','definitive 400 permits corrected intent with different UUID']};
 console.log(JSON.stringify(result));await writeFile(path.join(out,'browser-result.json'),JSON.stringify(result,null,2));
}finally{
 if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();
 for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-iteration-ui-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});
}

