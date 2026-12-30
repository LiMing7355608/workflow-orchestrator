// Optional production-build interaction smoke. Fixture HTTP + real Chromium;
// no provider calls or access to a user's project. Run after building web.
// PM_BROWSER_TOOLS = package.json of an isolated tooling install with puppeteer-core.
// CHROMIUM_PATH = Chromium executable, or install @sparticuz/chromium in that tooling environment.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
const require=createRequire(process.env.PM_BROWSER_TOOLS||import.meta.url);
const moduleOf=async name=>(await import(pathToFileURL(require.resolve(name)).href)).default;
const puppeteer=await moduleOf('puppeteer-core');
const chromium=process.env.CHROMIUM_PATH?null:await moduleOf('@sparticuz/chromium');
const dist=fileURLToPath(new URL('../dist/',import.meta.url));
const evidence=process.env.PM_EVIDENCE_DIR;
if(evidence)await fs.mkdir(evidence,{recursive:true});
const shot=async(page,name)=>{if(evidence)await page.screenshot({path:path.join(evidence,name+'.png')});};
const sha='a'.repeat(40);
const at=n=>new Date(Date.UTC(2026,11,21,12,0,n)).toISOString();
const node={id:'merge',title:'集成排序实现',type:'route',action:'merge',status:'completed',finishedAt:at(0),integrationCommit:sha,description:'核对交付基线',agent:'主程序',files:[],dependsOn:[],attempts:1,delivery:{revision:'sort-v1',fileCount:1,files:[{path:'sort.py',bytes:64}],removed:[]}};
const run={id:'run-parent',title:'排序工作流 · 第一轮（浏览器验证样例）',summary:'',goal:'实现排序算法',updatedAt:at(0),stage:'execute',status:'completed',progress:100,nodeCount:1,specVersion:'1',supervisorEnabled:true,edges:[],nodes:[node],nodeConversations:{},conversation:[],events:[]};
let n=0;
const chat=(role,text)=>run.conversation.push({id:'c'+n,role,text,at:at(n),journalOrder:n++});
const ev=(kind,message,extra={})=>{const e={id:'e'+n,at:at(n),type:'agent',kind,message,journalOrder:n++,...extra};run.events.push(e);return e;};
for(let t=0;t<8;t++){
 chat('user','第 '+(t+1)+' 次要求：核对选择排序');chat('orchestrator','未修改任务图：需要确认范围变更');chat('orchestrator','未修改任务图：需要确认范围变更');
 ev('text','公开输出 '+(t+1)+'：'+('完整文本分段。'.repeat(150)));
 ev('tool','PRIVATE_ARG',{toolName:'read',toolPhase:'tool_completed'});ev('tool','PRIVATE_ARG',{toolName:'grep',toolPhase:'tool_failed'});
 ev('thinking','PRIVATE_REASONING');
}
ev('status','当前展示的是服务端公开回执和工具记录，不含内部推理。');
const fixtureProfile={id:'fixture-cli',label:'审查演练 CLI',vendor:'fixture',logo:'',enabled:true,availability:'ready',transport:'cli',launch:{bin:'fixture',args:[],stdin:true,parser:'plain',modelArgs:['--model','{model}']},capabilities:{streaming:true,structured:true,resume:true,tools:true},permissionArgs:{},session:{derive:'none'},timeoutMs:2000};
const fixtureTeam={plannerAgentId:fixtureProfile.id,planModel:'fixture-pm',modelGrants:{implement:[{agentId:fixtureProfile.id,model:'fixture-implement'}],review:[{agentId:fixtureProfile.id,model:'fixture-review'}]},concurrency:2};
let child;
const requests=[],streams=new Set();
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(val,status=200)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify(val));};
 if(u==='/api/agents')return send([fixtureProfile]);
 if(u==='/api/runtime')return send({runner:'mock',workspace:'git'});
 if(u.endsWith('/iteration-review'))return send({eligible:false,reason:'演练：没有审查端口',reviewers:[],reviewAgents:[],baseline:{runId:run.id,commit:sha,deliveryRevision:node.delivery.revision,generation:1},workspaceRoot:'D:/fixture',previousTeam:fixtureTeam});
 if(u==='/api/runs/'+run.id)return send(run);
 if(child&&u==='/api/runs/'+child.id)return send(child);
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/api/runs'&&req.method==='POST'){
   let body='';for await(const c of req)body+=c;requests.push(JSON.parse(body));
   child={...run,id:'run-next',title:'下一轮草案（验证样例）',status:'draft',stage:'decompose',progress:0,nodes:[],events:[],nodeCount:0,conversation:[],iteration:{parentRunId:run.id,baseCommit:sha,generation:2}};
   return send(child,201);
 }
 if(u==='/api/runs')return send([run,...(child?[child]:[])]);
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': connected\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))return send({},404);
 const filename=u.startsWith('/assets/')?path.join(dist,'assets',path.basename(u)) :path.join(dist,'index.html');
 try{const bytes=await fs.readFile(filename);res.writeHead(200,{'content-type':filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':'text/html'});res.end(bytes);}catch(e){console.error(filename,e.message);res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||await chromium.executablePath(),args:chromium?.args||[],headless:true});
try{
 const page=await browser.newPage();await page.setViewport({width:1280,height:900});
 const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack);});
 await page.evaluateOnNewDocument(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.__clipboard=s;}}}));
 const base='http://127.0.0.1:'+server.address().port;
 await page.goto(base+'/runs/'+run.id,{waitUntil:'domcontentloaded'});
 const ps='[data-flow-dialogue]',log='[role=log][aria-label="编排器会话"]';
 const wait=sel=>page.waitForSelector(sel,{visible:true,timeout:8000}).catch(async e=>{console.error('UI:',(await page.$eval('body',b=>b.innerText)).slice(0,1000));throw e;});
 const click=async sel=>{await wait(sel);await page.click(sel);};
 async function press(text,scope=ps){
  const tag=await page.waitForFunction((t,s)=>[...document.querySelectorAll(s+' button')].find(n=>n.textContent.trim()===t&&!n.disabled&&n.getClientRects().length),{},text,scope);
  await tag.asElement().click();await tag.dispose();
 }
 const open=async()=>{await click('button[aria-label="PM 对话"]');await wait(ps+' [data-pm-record]');};
 const ids=()=>page.$$eval('[data-pm-record]',rs=>rs.map(r=>r.dataset.pmRecord));
 const count=()=>page.$$eval('[data-pm-record]',rs=>rs.length);
 const absentFolders=()=>page.$$eval('[data-pm-fold=turn],[data-pm-fold=repeat],[data-pm-fold=tools],[data-pm-fold=long],.pm-history-tools',a=>a.length);
 const broadcast=ev=>{for(const s of streams)s.write('data: '+JSON.stringify({runId:run.id,event:ev,raw:{type:'agent.output'}})+'\n\n');};
 const offset=()=>page.$eval(log,n=>Math.round(n.scrollHeight-n.clientHeight-n.scrollTop));
 await wait('.run-focus [data-next-round]');await shot(page,'01-completed-header');
 assert.match(await page.$eval('.run-focus',n=>n.innerText),/查看交付[\s\S]*开始下一轮/);
 await click('.run-focus [data-next-round]');await wait('dialog[open] textarea');
 assert((await page.$eval('dialog[open] .ir-baseline summary',d=>d.innerText)).includes(sha.slice(0,8)));await click('dialog[open] .ir-baseline summary');
 assert((await page.$eval('dialog[open] .ir-baseline',d=>d.innerText)).includes(sha));await page.keyboard.press('Escape');
 // A live conversation receives SSE before final confirmation, never after it.
 run.status='running';run.progress=80;
 await page.reload({waitUntil:'domcontentloaded'});await open();assert(!await page.$(ps+' [data-next-round]'));const before=await ids();assert.equal(await count(),49);assert.equal(before.length,49);
 assert.equal(await absentFolders(),0);assert.deepEqual(await ids(),before);
 assert.equal(await page.$$eval('ol.pm-message-stream > [data-pm-record]',a=>a.filter(d=>d.getClientRects().length).length),49);
 const visible=await page.$eval(ps,n=>n.innerText);
 assert(!/全部展开|全部折叠|回合 [0-9]+/.test(visible));
 assert.match(visible,/工具已完成：read/);assert.match(visible,/工具失败：grep/);
 assert(!visible.includes('PRIVATE_'));assert(!((await page.content()).includes('PRIVATE_')));
 await shot(page,'02-pm-continuous');const clips=await page.$$('[data-pm-row=orchestrator] button');assert(clips.length>=16);
 await clips[1].click();assert.equal(await page.evaluate(()=>window.__clipboard),'未修改任务图：需要确认范围变更');
 await page.$eval(log,el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
 await wait('.chat-follow');
 const anchored=await page.$eval(log,n=>n.scrollTop);
 broadcast(ev('text','用户正在回看历史时的新公开输出'));
 await page.waitForFunction(n=>document.querySelectorAll('[data-pm-record]').length===n,{},before.length+1);
 assert(Math.abs(await page.$eval(log,n=>n.scrollTop)-anchored)<8,'reading position held on new SSE');
 await click('.chat-follow');broadcast(ev('text','底部继续跟随新的公开输出'));
 await page.waitForFunction(n=>document.querySelectorAll('[data-pm-record]').length===n,{},before.length+2);
 await page.waitForFunction(s=>{const n=document.querySelector(s);return Math.abs(n.scrollHeight-n.scrollTop-n.clientHeight)<4;},{},log);assert((await offset())<4);
 await shot(page,'03-pm-latest');
 assert.equal(await absentFolders(),0);const updated=await ids();assert.equal(updated.length,51);
 await page.reload({waitUntil:'domcontentloaded'});await open();assert.deepEqual(await ids(),updated);assert.equal(await count(),51);
 run.status='completed';run.progress=100;
 await page.reload({waitUntil:'domcontentloaded'});await open();assert.deepEqual(await ids(),updated);
 await click(ps+' [data-next-round]');await wait('dialog[open] textarea');await page.type('dialog[open] textarea','保留上一版，增加排序稳定性检查。');
 const contrast=await page.$eval('dialog[open] button[type=submit]',b=>{
   const ctx=document.createElement('canvas').getContext('2d');
   const lum=c=>{ctx.fillStyle=c;ctx.fillRect(0,0,1,1);const rgb=Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722;};
   const a=lum(getComputedStyle(b).color),bg=lum(getComputedStyle(b).backgroundColor);return (Math.max(a,bg)+0.05)/(Math.min(a,bg)+0.05);
 });
 assert(contrast>=4.5,'CTA text contrast '+contrast);await shot(page,'04-round-baseline');await click('dialog[open] [data-next-iteration-step]');await press('创建下一轮草案','dialog[open]');
 await page.waitForFunction(()=>location.pathname.endsWith('/run-next'));assert.deepEqual(requests,[{iterateFrom:run.id,title:'保留上一版，增加排序稳定性检查。',goal:'保留上一版，增加排序稳定性检查。',expectedIterationCommit:sha,supervisorEnabled:true,iterationRequestId:requests[0].iterationRequestId,iterationReconfigure:true,iterationDeliveryRevision:node.delivery.revision,concurrency:2,plannerAgentId:fixtureProfile.id,modelGrants:fixtureTeam.modelGrants,roleModels:{plan:fixtureTeam.planModel},roleReasoning:{},reviewPlan:true,specSettings:{granularity:'medium',reviewRounds:2}}]);assert.match(requests[0].iterationRequestId,/^[a-f0-9-]{36}$/i);
 assert.equal(run.status,'completed');assert.deepEqual(errors,[]);
 console.log('PASS Chromium built run detail: both next-round entrances, true baseline POST -> distinct draft route; 49 -> 51 real projected fixture entries, repeats and tool phases preserved, single stream/copy, scroll retention + bottom follow under SSE, refresh replays 51; no private marker or page errors. Fixture transport, no model invocation.');
}finally{await browser.close();server.closeAllConnections();server.close();}
