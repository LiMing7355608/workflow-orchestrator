// Real signed V1 projection, simulated V2 run/release; all routes read-only.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const dist=await realpath(process.argv[2]),out=path.resolve(process.argv[3]);await mkdir(out,{recursive:true});
const {run:original}=JSON.parse(await readFile(process.argv[4],'utf8'));
const v1={...original,generation:1},id1=v1.id,id2='fixture-run-v2';
const merged=v1.nodes.find(n=>n.action==='merge'),commit1=merged.integrationCommit,revision1=merged.delivery.revision;
const commit2='b'.repeat(40),revision2='fixture-delivery-v2';
const sourceNode=v1.nodes.find(n=>n.type==='implement'&&n.delivery&&n.publishedCommit);
assert(sourceNode);
const node2={...sourceNode,id:'fixture-v2-implementation',title:'V2 演练 · 改进离线数据恢复',status:'pending',dependsOn:[],agent:'',publishedCommit:undefined,delivery:undefined,files:[],handoff:undefined,finishedAt:undefined,attempts:0};
const v2={...v1,id:id2,title:'Smart Library OS · 演练 · 离线恢复',generation:2,parentRunId:id1,parentRunTitle:v1.title,iteration:{generation:2,parentRunId:id1,baseCommit:commit1},
 nodes:[node2],edges:[],events:[],conversation:[],nodeConversations:{},graphVersion:1,progress:0,nodeCount:1,status:'waiting_for_boss',stage:'execute',
 updatedAt:'2026-12-29T14:20:00Z'};
let release2=false,mismatch='none';
const requests=[],foreign=[],errors=[],streams=new Set();
const rows=()=>[v1,{...v2,status:release2?'completed':v2.status,progress:release2?100:0}];
const deliveryItem={runId:id1,runTitle:v1.title,generation:1,nodeId:sourceNode.id,nodeTitle:sourceNode.title,commit:sourceNode.publishedCommit,revision:sourceNode.delivery.revision,at:v1.updatedAt,fileCount:sourceNode.delivery.fileCount??1,removedCount:0,evidence:'passed'};
function runtimeFor(id,generation,revision,commit){return {runId:id,generation,revision,commit,kind:'static',commands:['fixture: preview only'],requirements:['演练：不运行应用'],blockers:[],state:'idle',logs:[]};}
function actionsFor(id,generation,revision,commit){return {runId:id,generation,revision,commit,title:v1.title,directory:'D:/fixture/'+id,scripts:{currentPlatform:'win32',launcherMode:'static',hasScripts:false,canPreview:false},terminal:{state:'idle',logs:[]},packager:{supported:false,strategy:'unsupported',strategyLabel:'演练包',mode:'static',state:'idle',logs:[]}};}
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,s=200)=>res.writeHead(s,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,url:u});if(req.method!=='GET')return send({message:'Browser fixture is read-only'},405);
 if(u==='/api/runs')return send(rows());
 if(u==='/api/runs/'+id1)return send(v1);if(u==='/api/runs/'+id2)return send(rows()[1]);
 if(u==='/api/deliveries')return send({runner:'mock',items:[deliveryItem],total:1,unavailableCount:0,frozenCount:0});
 for(const [id,gen,rev,commit] of [[id1,1,revision1,commit1],[id2,2,revision2,commit2]]){
  if(u==='/api/runs/'+id+'/app-runtime'||u==='/api/runs/'+id+'/delivery-actions'){
   const runtime=u.endsWith('app-runtime');
   if(id===id2&&mismatch==='foreign')return send(runtime?runtimeFor(id1,1,revision1,commit1):actionsFor(id1,1,revision1,commit1));
   if(id===id2&&mismatch==='generation')return send(runtime?runtimeFor(id2,1,revision1,commit1):actionsFor(id2,1,revision1,commit1));
   if(id===id2&&!release2)return send({message:'尚无可核验的集成交付包，请先完成集成并生成带摘要的 ZIP。'},404);
   return send(runtime?runtimeFor(id,gen,rev,commit):actionsFor(id,gen,rev,commit));
  }
 }
 if(u==='/api/unavailable-runs'||u==='/api/agents'||u==='/api/meetings')return send([]);
 if(u==='/api/runtime')return send({runner:'mock',workspace:'git',concurrency:2});
 if(u==='/api/agents/activity')return send({mode:'fixture',active:0,intervals:[]});
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))return send({},404);
 const file=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),rel=path.relative(dist,file);
 if(rel.startsWith('..')||path.isAbsolute(rel))return send({},404);
 try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(fn,label){let last;for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(75);}throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+host.address().port;
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);assert(exe);
const tmp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(tmp,'workflow-run-edition-'));
const cp=spawn(exe,['--headless=new','--disable-gpu','--disable-sync','--disable-extensions','--disable-background-networking','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(r=>{cp.once('exit',r);cp.once('error',r);});let sock;
try {
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'devtools'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'page');
 sock=new WebSocket(page.webSocketDebuggerUrl);await new Promise((ok,no)=>{sock.addEventListener('open',ok,{once:true});sock.addEventListener('error',no,{once:true});});
 const pending=new Map();let seq=0;sock.addEventListener('message',e=>{const m=JSON.parse(e.data);
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
  if(m.method==='Network.requestWillBeSent'&&/^https?:/.test(m.params.request.url)&&!m.params.request.url.startsWith(origin+'/'))foreign.push(m.params.request.url);
  if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{let n=++seq;pending.set(n,[ok,no]);sock.send(JSON.stringify({id:n,method,params}));});
 const ev=async expression=>{const r=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=(q,s)=>until(()=>ev(q),s);const click=async sel=>{const e='document.querySelector('+JSON.stringify(sel)+')';await wait('!!'+e,sel);await ev(e+'.click()');};
 const go=async u=>cmd('Page.navigate',{url:origin+u});
 const size=(width,height)=>cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 const shot=async name=>{await ev('document.fonts.ready.then(()=>true)');await sleep(130);await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png'})).data,'base64'));};

 const row=(id)=>'[data-run-record="'+id+'"]';
 const version=(sel,v)=>'document.querySelector('+JSON.stringify(sel)+' )?.querySelector("[data-run-version="+'+JSON.stringify(v)+'+"]")!=null';
 const choose=async id=>{await wait('!!document.querySelector("[data-preview-run]")','preview select');await ev('(()=>{const s=document.querySelector("[data-preview-run]");s.value='+JSON.stringify(id)+';s.dispatchEvent(new Event("change",{bubbles:true}));})()');await wait('document.querySelector("[data-preview-selected]")?.dataset.previewSelected==='+JSON.stringify(id),'exact preview identity');};
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);await go('/runs');
 await wait(version(row(id1),'V1'),'V1 list record');await wait(version(row(id2),'V2'),'V2 list record');
 assert(await ev('document.querySelector('+JSON.stringify(row(id1))+').innerText.includes("已完成")'));
 assert(await ev('document.querySelector('+JSON.stringify(row(id2))+').innerText.includes("待")'));
 await shot('01-V1-and-V2-run-records');
 await click(row(id2));await wait(version('.run-header','V2'),'V2 detail header');
 await wait('document.querySelector(".run-header").innerText.includes("承接 V1")','parent link');
 assert.equal(await ev('document.querySelector(".run-header-context a").innerText.trim()'),'承接 V1 · '+v1.title);
 assert.equal(await ev('document.querySelector(".run-header-title").innerText'),v2.title);
 assert(await ev('(()=>{const e=document.querySelector(".run-header-context a span");return e.scrollWidth<=e.clientWidth+1})()'),'source title fits instead of ellipsis');
 await click('#run-tab-plan');await wait('document.body.innerText.includes('+JSON.stringify(node2.title)+')','V2 task plan');
 assert(!await ev('document.querySelector(".run-workspace").innerText.includes('+JSON.stringify(sourceNode.title)+')'));
 await click('#run-tab-monitor');await wait('document.body.innerText.includes('+JSON.stringify(node2.title)+')','V2 independent monitor');
 await shot('02-V2-independent-monitor');
 await click('.run-header-context a');await wait(version('.run-header','V1'),'V1 via explicit parent link');
 await click('#run-tab-plan');await wait('document.body.innerText.includes('+JSON.stringify(sourceNode.title)+')','V1 own tasks remain');
 assert(!await ev('document.querySelector(".run-workspace").innerText.includes('+JSON.stringify(node2.title)+')'));
 await go('/preview?runId='+id1);await wait(version('.app-preview-version','V1'),'V1 preview version');
 await wait('!!document.querySelector("[data-managed-runtime-card]")','V1 own runtime');
 await wait('!!document.querySelector("[data-delivery-actions-card]")','V1 own delivery');
 assert(await ev('document.querySelector("[data-managed-runtime-card]").innerText.includes("#'+commit1.slice(0,8)+'")'));
 await shot('03-V1-runtime-fixture');
 await choose(id2);await wait('document.body.innerText.includes("尚无可核验的集成交付包")','V2 pending delivery');
 assert(await ev('!document.querySelector("[data-managed-runtime-card]")&&!document.querySelector("[data-delivery-actions-card]")&&!document.querySelector("iframe")'));
 assert(await ev('document.body.innerText.includes("V2 仅显示本版交付")'));
 assert.equal(await ev('document.querySelector(".app-preview-version a").innerText.trim()'),'承接 V1 · '+v1.title);
 assert(await ev('(()=>{const e=document.querySelector(".app-preview-version a span");return e.scrollWidth<=e.clientWidth+1})()'),'preview source title visible');
 await shot('04-V2-pending-preview');
 await click('[data-preview-files]');await wait('document.querySelector("[data-delivery-state=empty]")!==null','V2 source index empty');
 assert(!await ev('document.body.innerText.includes('+JSON.stringify(sourceNode.title)+')'));
 await click('.app-preview-modes a:last-child');await wait('document.body.innerText.includes("尚无已发布的节点交付")','V2 visual empty');
 await choose(id1);await wait('!!document.querySelector("[data-managed-runtime-card]")','switch back V1');
 await click('[data-preview-files]');await wait('!!document.querySelector("[data-delivery-item]")','V1 published item');assert(await ev('document.querySelector("[data-delivery-item]").innerText.includes('+JSON.stringify(sourceNode.title)+')'));
 await choose(id2);await wait('document.body.innerText.includes("尚无可核验的集成交付包")','V2 never falls back');
 mismatch='foreign';await go('/preview?runId='+id2);await wait('document.body.innerText.includes("信息不完整")','foreign run runtime rejected');
 assert(!await ev('!!document.querySelector("[data-delivery-actions-card]")||!!document.querySelector("iframe")'));
 mismatch='generation';await go('/preview?runId='+id2);await wait('document.body.innerText.includes("信息不完整")','foreign generation runtime rejected');
 assert(!await ev('!!document.querySelector("[data-delivery-actions-card]")||!!document.querySelector("iframe")'));
 mismatch='none';release2=true;await go('/preview?runId='+id2);await wait('document.querySelector("[data-managed-runtime-card]")?.innerText.includes("#'+commit2.slice(0,8)+'")','V2 own published runtime');
 await wait('document.querySelector("[data-delivery-actions-card]")?.innerText.includes("#'+commit2.slice(0,8)+'")','V2 own published delivery');
 await shot('05-V2-own-runtime-fixture');
 await size(390,844);await sleep(180);const narrow=await ev('({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})');assert.equal(narrow.width,narrow.scroll);
 await size(1440,900);await choose(id1);await wait('document.querySelector("[data-managed-runtime-card]")?.innerText.includes("#'+commit1.slice(0,8)+'")','V1 original commit retained');
 assert.equal(requests.filter(r=>r.method!=='GET').length,0);assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 const result={pass:true,run1:id1,run2:id2,commit1,commit2,narrow,actualModelCalls:0,actualPMCalls:0,actualDrafts:0,foreign,errors,checks:['separate records with explicit V1/V2 and true statuses','V2 detail header and parent link','own V2 plan and monitor tasks','V1 own tasks unchanged','run-id selected V1 runtime and delivery commit','V2 pending integration has no V1 runtime/iframe','V2 published task and visual views empty','V1 own task delivery restored','foreign run-id preview rejected','foreign generation preview rejected','V2 own distinct release preview and packaging','narrow viewport and no POST, V1 unchanged']};
 await writeFile(path.join(out,'edition-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-run-edition-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});}
