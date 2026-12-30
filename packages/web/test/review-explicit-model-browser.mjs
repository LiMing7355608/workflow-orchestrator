// Headless interaction test. Local fixture transport only; never contacts a real model or PM.
// Usage: node test/review-explicit-model-browser.mjs <web-dist> <evidence-dir> [read-only baseline JSON]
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
const input=null;
const sha='a'.repeat(40),at='2026-12-20T10:00:00Z';
const fallbackNode={id:'merge',title:'合并交付',type:'route',action:'merge',status:'completed',finishedAt:at,integrationCommit:sha,description:'',agent:'host',files:[],dependsOn:[],attempts:1,delivery:{revision:'revision-one',fileCount:0,files:[],removed:[]}};
const run=input?.run||{id:'fixture-iteration',title:'离线书目分析工作台',summary:'',goal:'分析书目',updatedAt:at,stage:'execute',status:'completed',progress:100,nodeCount:1,specVersion:'1',supervisorEnabled:true,edges:[],nodes:[fallbackNode],nodeConversations:{},conversation:[],events:[]};
const id=run.id,node=run.nodes.find(n=>n.action==='merge');
const baseline={runId:id,commit:node.integrationCommit,deliveryRevision:node.delivery.revision,generation:run.iteration?.generation||1};
const fixtureProfile=(id,label,transport,model)=>({id,label,transport,defaultModel:model,logo:'',vendor:'fixture',enabled:true,availability:'ready',
 launch:{bin:'fixture',args:[],stdin:true,parser:'plain',modelArgs:['--model','{model}']},capabilities:{streaming:true,structured:true,resume:true,tools:true},permissionArgs:{},session:{derive:'none'},timeoutMs:2000,
 ...(id==='opencode'?{cliModelCatalog:'opencode'}:{})});

const routes=[
 {agentId:'qwen',label:'Qwen Code',transport:'qwen-review',model:'qwen3-coder-plus'},
 {agentId:'qoder',label:'Qoder CLI',transport:'qoder-review',model:'qoder-model-v1',reasoningEffort:'high'},
 {agentId:'gemini',label:'Gemini CLI',transport:'gemini-review',model:'gemini-2.5-flash'},
 {agentId:'codex',label:'Codex CLI',transport:'codex-review',model:'gpt-6.2-sol',reasoningEffort:'high'}
];
const agents=[
 ...routes.map(r=>fixtureProfile(r.agentId,r.label,r.agentId==='codex'?'codex-app-server':'cli')),
 {...fixtureProfile('qwen-disabled','Disabled Qwen','cli'),enabled:false},
 {...fixtureProfile('qoder-missing','Missing Qoder','cli'),availability:'missing'}
];
const models={codex:['gpt-6.2-sol']},streams=new Set(),errors=[],wire=[],modelReads=[];
const reviewPath='/api/runs/'+encodeURIComponent(id)+'/iteration-review';
const view=()=>({eligible:true,baseline,reviewers:[],workspaceRoot:'D:/fixture',reviewAgents:[
 ...routes.map(({agentId,label,transport})=>({agentId,label,transport})),
 {agentId:'qwen-disabled',label:'Disabled Qwen',reason:'未启用'},
 {agentId:'qoder-missing',label:'Missing Qoder',reason:'未安装'}
],reviews:[]});
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(d,status=200)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(d));
 if(u===reviewPath&&req.method==='GET')return send(view());
 if(u===reviewPath&&req.method==='POST'){
  let raw='';for await(const part of req)raw+=part;wire.push(JSON.parse(raw));return send({message:'本地测试收到准确请求；不执行模型。'},400);
 }
  if(req.method!=='GET')return send({},405);
  if(u==='/api/agents')return send(agents);
  if(u==='/api/runtime')return send({runner:'real',workspace:'git',concurrency:2,plannerAgentId:'codex',defaultWorkspaceRoot:'D:/fixture-something-else'});
  const modelRoute=u.match(/^\/api\/agents\/([^/]+)\/models$/);
  if(modelRoute){modelReads.push(modelRoute[1]);const list=models[modelRoute[1]]||[];return send({models:list.map(id=>({id,name:id,group:'演练模型',reasoning:{levels:[{id:'low',label:'低'},{id:'medium',label:'中'},{id:'high',label:'高'}]}})),defaultModel:list[0],source:'fixture',checkedAt:at});}
  if(u==='/api/runs/'+id)return send(run);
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
 const choose=async(sel,value)=>ev('(()=>{const e='+dialog+'.querySelector('+JSON.stringify(sel)+');if(!e||e.matches(":disabled"))throw Error("cannot change "+'+JSON.stringify(sel)+');e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("change",{bubbles:true}));return e.value})()');
 const buttonText=async(scope,txt)=>ev('(()=>{const e=[...'+dialog+'.querySelectorAll('+JSON.stringify(scope+' button')+')].find(e=>e.textContent.trim()=== '+JSON.stringify(txt)+');if(!e||e.matches(":disabled"))return false;e.click();return true})()');

 const scope='[data-iteration-review-route]';
 const query=s=>dialog+'.querySelector('+JSON.stringify(s)+')';
 const select='select[aria-label="独立审查 Agent"]',depth='select[aria-label="独立审查模型思考深度"]',trigger=scope+' button[aria-labelledby][aria-expanded]';
 const disabled=()=>ev(query('[data-generate-review]')+'.disabled');
 const manual='input[aria-label="搜索或填写模型 ID"]',directory='input[aria-label="搜索已列出的模型"]';
 async function pickExactModel(model){
  await wait('!!'+query(trigger),'model picker');
  await click(trigger);await wait('!!'+query(manual),'exact manual ID field');
  await ev(query(manual)+'.focus()');await cmd('Input.insertText',{text:model});
  assert(await buttonText(scope,'使用 ID '+model));
 }
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);await go();await open();
 await wait('!!'+query('[data-generate-review]'),'review route list');
 assert(await disabled());assert.equal(wire.length,0);
 assert(!await ev('!!'+query(select+' option[value="qwen-disabled"]')));assert(!await ev('!!'+query(select+' option[value="qoder-missing"]')));
 for(const route of routes.slice(0,3)){
  await choose(select,route.agentId);await wait('!!'+query(trigger),'exact model');
  assert(await disabled());
  await pickExactModel('auto');await wait(query('[data-generate-review]')+'.disabled','moving alias blocked');
  assert.equal(wire.length,routes.indexOf(route));
  await pickExactModel(route.model);await wait('!'+query('[data-generate-review]')+'.disabled','precise ID ready');
  await wait('!!'+query(depth),'reasoning selector');
  const choices=await ev('Array.from('+query(depth)+'.options).map(o=>o.value)');
  assert.deepEqual(choices,route.agentId==='qoder'?['','minimal','low','medium','high','xhigh','max']:['']);
  if(route.reasoningEffort)await choose(depth,route.reasoningEffort);
  assert.equal(await ev(query(depth)+'.value'),route.reasoningEffort||'');
  await click('[data-generate-review]');await until(()=>wire.length===routes.indexOf(route)+1,'one exact post');
  await wait(dialog+'.innerText.includes("本地测试收到准确请求")','local validation receipt');
 }
 const strict=routes[3];await choose(select,strict.agentId);await wait('!!'+query(trigger),'strict directory model field');assert(await disabled());
 await click(trigger);await wait('!!'+query(directory),'strict existing-directory chooser');assert(!await ev('!!'+query(manual)));
 await ev(query(directory)+'.focus()');await cmd('Input.insertText',{text:'unlisted-model'});
 assert(!await ev('!!'+query(scope+' button[data-model-option]')));
 await click(trigger);await click(trigger);const option=scope+' button[data-model-option][title="'+strict.model+'"]';
 await wait('!!'+query(option),'native directory option');await click(option);
 await wait('!!'+query(depth),'native depths loaded');await choose(depth,'high');
 await wait('!'+query('[data-generate-review]')+'.disabled','strict route ready');await click('[data-generate-review]');await until(()=>wire.length===4,'four exact posts');
 assert.deepEqual(wire.map(b=>({agentId:b.agentId,model:b.model,reasoningEffort:b.reasoningEffort})),routes.map(r=>({agentId:r.agentId,model:r.model,reasoningEffort:r.reasoningEffort})));
 for(const b of wire){assert.equal(b.authorized,true);assert.equal(b.expectedCommit,baseline.commit);assert.equal(b.deliveryRevision,baseline.deliveryRevision);assert.match(b.requestId,/^[a-f0-9-]{36}$/i);}
 assert.equal(new Set(wire.map(b=>b.requestId)).size,4);assert(modelReads.includes('codex'));assert(!modelReads.some(a=>['qwen','qoder','gemini'].includes(a)));
 assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);const result={pass:true,source:'built Vite UI + inert local API',wire,modelReads,foreign,errors,actualModelCalls:0,checks:['3 enabled no-directory exact selectors','disabled/missing absent','moving alias blocked then exact ID ready','Qoder high only requested, Qwen/Gemini explicit default','prior directory mode rejects unlisted model and still submits one exact entry','four precise POSTs']};await writeFile(path.join(out,'browser-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{
 if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();
 for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-iteration-ui-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});
}

