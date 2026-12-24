// Production web interaction smoke. Run after the web build, with Node 22+ and
// CHROMIUM_PATH pointed at Chrome/Edge; optional PM_EVIDENCE_DIR enables PNGs.
// All fixture HTTP and CDP traffic stays on loopback. No production account, paid
// model calls, project worktrees, or normal browser profile are used.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,extname,dirname,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
const dist=fileURLToPath(new URL('../dist/',import.meta.url));
const output=process.env.PM_EVIDENCE_DIR;
if(output)await mkdir(output,{recursive:true});
const stamp='2026-12-24T01:02:03.000Z',rid='pm-node-fixture', nid='T3';
const task={id:nid,title:'实现导出',description:'实现导出功能。',type:'implement',agent:'示例执行者',agentId:'fixture',status:'failed',attempts:1,files:['export.ts'],dependsOn:[],finishedAt:stamp};
const draft={revision:'b0ef8135-9c91-46b9-a152-acfb8608a911',at:stamp,attempts:1,dag:{nodes:[{...task}],edges:[]},verification:{status:'checked',summary:'已核对示例',findings:[]}};
const run={id:rid,title:'导出工具 · PM 反馈验收',goal:'按需求导出数据',summary:'',specVersion:'1',updatedAt:stamp,progress:20,status:'running',stage:'execute',nodeCount:1,nodes:[task],edges:[],graphVersion:7,supervisorEnabled:true,events:[],conversation:[],nodeConversations:{}};
const base='/api/runs/'+rid;
const writes=[];
const streams=new Set();
const server=createServer(async(req,res)=>{
 const p=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,status=200)=>res.writeHead(status,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 if(req.method==='POST'){
   let s='';for await(const b of req)s+=b;const body=JSON.parse(s);writes.push({p,body});
   if(p===base+'/messages'){
     const entry={id:'idea-'+writes.length,at:stamp,role:'user',text:body.text,feedbackNodeId:body.nodeId};
     run.conversation.push(entry);
     return send({reply:'已接收意见',applied:[],rejected:[],conversation:run.conversation});
   }
   if(p===base+'/nodes/'+nid+'/approval')return send({ok:true});
   return send({error:'unexpected_write'},409);
 }
 if(p===base)return send(run);
 if(p===base+'/plan-review')return send(draft);
 if(p===base+'/supervisor')return send({enabled:run.supervisorEnabled,graphVersion:7,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(p==='/api/runs')return send([run]);
 if(p==='/api/runtime')return send({runner:'fixture',workspace:'git'});
 if(p==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': ready\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
 if(p.startsWith('/api/'))return send({},404);
 const target=resolve(dist,'.'+p),rel=relative(dist,target);if(rel.startsWith('..')||isAbsolute(rel))return res.writeHead(404).end();
 try{const file=extname(target)?target:join(dist,'index.html');const b=await readFile(file);res.writeHead(200,{'content-type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'})[extname(file)]||'application/octet-stream'}).end(b);}catch{return res.writeHead(404).end();}
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const origin='http://127.0.0.1:'+server.address().port;
const temp=await realpath(tmpdir()),profile=await mkdtemp(join(temp,'workflow-pm-feedback-'));
const edge=process.env.CHROMIUM_PATH||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const proc=spawn(edge,['--headless=new','--disable-gpu','--disable-background-networking','--disable-sync','--no-first-run','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--window-size=1400,980',origin+'/runs/'+rid],{stdio:'ignore',windowsHide:true});
const exit=new Promise(done=>proc.once('exit',done));let ws;
async function until(fn,what,time=15000){const end=Date.now()+time;let e;do{try{const x=await fn();if(x)return x;}catch(err){e=err;}await sleep(100);}while(Date.now()<end);throw Error('Timeout '+what+(e?' '+e.message:''));}
try{
 const port=Number((await until(()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),'CDP port')).split(/\s+/)[0]);
 const tab=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'&&t.url.startsWith(origin)),'fixture tab');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,fail)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',fail,{once:true});});
 let seq=0;const waiting=new Map(),errors=[];ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){waiting.get(m.id)?.(m);waiting.delete(m.id);}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);});
 const call=(method,params={})=>new Promise((ok,fail)=>{const id=++seq,t=setTimeout(()=>{waiting.delete(id);fail(Error(method+' timeout'));},8000);waiting.set(id,m=>{clearTimeout(t);m.error?fail(Error(m.error.message)):ok(m.result);});ws.send(JSON.stringify({id,method,params}));});
 await call('Runtime.enable');await call('Page.enable');
 const ev=async e=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;};
 const q=s=>'document.querySelector('+JSON.stringify(s)+')';
 const wait=s=>until(()=>ev('Boolean('+q(s)+')'),s);
 const click=async s=>{await wait(s);await ev(q(s)+'.click()');};
 const shot=async name=>{if(output){await sleep(450);const bytes=await call('Page.captureScreenshot',{format:'png'});await writeFile(join(output,name+'.png'),Buffer.from(bytes.data,'base64'));}};
 const nodeSel='.react-flow__node[data-id="T3"]';
 const PM='[data-flow-dialogue]';
 const goto=async(suffix='')=>{await call('Page.navigate',{url:origin+'/runs/'+rid+suffix});};
 const noDirect=async()=>{assert.doesNotMatch(await ev('document.body.innerText'),/编辑任务图|人工改图|临时编辑|检查或编辑画布|重置此节点|运行此节点|停止此节点|明确停止当前执行|提交这批改图|重新执行…|解除选中节点的暂缓|返工范围|快捷指令可直接发送/);};
 const send=async(text,n=1)=>{await wait(PM+' [data-pm-task="T3"]');await noDirect();
   await ev('(()=>{const e='+q(PM+' textarea')+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,'+JSON.stringify(text)+');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
   await click(PM+' button[aria-label="发送给编排器"]');await until(()=>writes.length>=n,'PM POST');};
 await wait(nodeSel);await noDirect();await ev(q(nodeSel)+'.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:350,clientY:220}))');
 await wait('[role="menu"][aria-label="节点快捷操作"]');assert.deepEqual(await ev('[...document.querySelectorAll(\'[role="menuitem"]\')].map(n=>n.textContent.trim())'),['向编排器汇报想法','节点详情']);
 await click('[role="menuitem"]:last-child');await wait('[aria-label="关闭节点详情"]');await noDirect();await shot('01-node-readonly');
 await click('[role="dialog"] [data-discuss-with-pm]');await wait(PM+' [data-pm-task]');await shot('02-pm-node-context');
 await send('重试前先核对导出格式');assert.deepEqual(writes,[{p:base+'/messages',body:{text:'重试前先核对导出格式',nodeId:nid,expectedGraphVersion:7}}]);
 await wait('[data-feedback-node="T3"]');
 run.nodes=[];run.nodeCount=0;run.status='draft';run.stage='orchestrate';run.planDraft={revision:draft.revision,at:stamp};run.graphVersion=undefined;
 await goto('?view=plan');await wait('.plan-task-row');await noDirect();assert.match(await ev('document.body.innerText'),/确认草案并开工/);
 if(!await ev('Boolean('+q('.run-plan-rail')+')'))await click('.plan-task-row');
 await until(()=>ev('[...document.querySelectorAll(".run-plan-rail button")].some(b=>b.textContent.trim()==="向编排器汇报想法")'),'draft feedback');
 await ev('[...document.querySelectorAll(".run-plan-rail button")].find(b=>b.textContent.trim()==="向编排器汇报想法").click()');
 await send('先验证导出文件的编码',2);assert.deepEqual(writes[1],{p:base+'/messages',body:{text:'先验证导出文件的编码',nodeId:nid,draftRevision:draft.revision}});
 run.planDraft=undefined;run.nodes=[task];run.nodeCount=1;run.status='running';run.stage='execute';run.supervisorEnabled=false;task.status='running';
 await goto('?node=T3&legacy=1');await wait('[aria-label="关闭节点详情"]');await noDirect();await click('[role="dialog"] [data-discuss-with-pm]');await send('先汇报进度',3);
 assert.deepEqual(writes[2],{p:base+'/messages',body:{text:'先汇报进度',nodeId:nid}});
 run.supervisorEnabled=true;run.graphVersion=9;task.status='waiting_approval';task.type='approval';
 run.pendingApprovals=[{id:'approval-fixture',nodeId:nid,requestedAt:stamp,reworkOnly:true}];
 await goto('?node=T3&approval=1');await wait('[data-approval-request="approval-fixture"]');
 const gate='[data-approval-request="approval-fixture"]';
 const btn=s=>'[...'+q(gate)+'.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(s)+')';
 assert.equal(await ev('('+btn('批准')+').disabled'),true);
 await noDirect();assert.equal(await ev('Boolean('+q(gate+' select')+')'),false);
 await ev('(()=>{const e='+q(gate+' input[aria-label="审批理由"]')+';Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"交付缺少示例文件");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await until(()=>ev('!('+btn('驳回')+').disabled'),'reason-required reject enabled');
 await ev('('+btn('驳回')+').click()');await until(()=>writes.length===4,'approval reject receipt');
 assert.equal(writes[3].p,base+'/nodes/'+nid+'/approval');const {actor,...decision}=writes[3].body;
 assert.equal(typeof actor,'string');assert.deepEqual(decision,{expectedApprovalId:'approval-fixture',decision:'reject',reason:'交付缺少示例文件'});
 run.pendingApprovals=[];task.status='completed';run.status='completed';await goto('?node=T3&closed=1');await wait('[aria-label="关闭节点详情"]');
 assert.equal(await ev('Boolean('+q('[role="dialog"] [data-discuss-with-pm]')+')'),false);await noDirect();
 assert.equal(writes.length,4);assert.deepEqual(errors,[]);console.log('PASS real headless browser: canvas context menu, read-only node, scoped + versioned PM feedback for live/frozen/legacy/draft, closed history, no direct worker/mutation POST; 3 recorded PM messages + one human rejection (reason only, no node edits).');
 if(output)await writeFile(join(output,'fixture-posts.json'),JSON.stringify(writes,null,2));
 await call('Browser.close').catch(()=>{});
}finally{
 ws?.close();if(proc.exitCode===null&&proc.signalCode===null)proc.kill();await Promise.race([exit,sleep(1200)]);for(const s of streams)s.end();server.closeAllConnections();server.close();
 const resolved=await realpath(profile).catch(()=>null);if(resolved&&dirname(resolved)===temp&&resolved.split(/[\\/]/).at(-1).startsWith('workflow-pm-feedback-'))await rm(resolved,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}
