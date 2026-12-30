// Read-only browser fixture for the real /runs/:id?view=monitor renderer.
// Usage: node packages/web/test/monitor-overview-browser.mjs <web-dist> <evidence-folder> [baseline]
// CHROMIUM_PATH can override Edge on Windows or Chromium on Linux. No app backend is started.
import assert from 'node:assert/strict';
// import { opticsExpression, assertModelMarkOptics } from './model-mark-optics-browser.mjs';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';

if(!process.argv[2] || !process.argv[3]) throw Error('Expected web-dist and evidence-folder.');
const dist = await realpath(process.argv[2]), output = path.resolve(process.argv[3]);
const baseline = process.argv[4] === 'baseline';
await mkdir(output,{recursive:true});
const exe = process.env.CHROMIUM_PATH || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if(!exe) throw Error('Set CHROMIUM_PATH to a Chromium executable.');
const work = await realpath(os.tmpdir()), profile = await mkdtemp(path.join(work,'workflow-compact-plan-'));
const id='run-overview-compact-fixture', at='2026-12-02T08:00:00Z', delivery={revision:'fixture-r1',fileCount:1,files:[{path:'docs/overview.md',bytes:850}],removed:[]};
const models=[
 {agentId:'opencode',agent:'OpenCode',executionModel:{model:'opencode-go/gpt-6-luna',requestedModel:'opencode-go/gpt-6-luna',reportedModel:'opencode-go/gpt-6-luna'}},
 {agentId:'opencode',agent:'OpenCode',executionModel:{model:'opencode-go/minimax-m4',reportedModel:'opencode-go/minimax-m4'}},
 {agentId:'opencode',agent:'OpenCode',executionModel:{model:'opencode/muse-ember-1.1-free'}},
 {agentId:'dsh-acp',agent:'DeepSeek Harness',executionModel:{model:JSON.stringify(['official','deepseek-v4.1-flash'])}},
 {agentId:'workbuddy',agent:'CodeBuddy CLI'},
];
const names=['核对需求与现场条件','设计首页阅读动线','搭建项目骨架','接入借阅记录','复核断网恢复','验证键盘操作','整理部署指南','回归业务验收','人工交付审批','系统集成'];
const status=['completed','completed','completed','running','ready','pending','pending','pending','waiting_approval','pending'];
const nodes=names.map((title,i)=>({id:'task-'+i,title,type:i===8?'approval':i===9?'route':i===4||i===7?'review':'implement',status:status[i],
 description:'定义并验证业务需求，保留符合现场使用的步骤与实测记录。',files:['src/fixture-'+i+'.ts'],acceptance:['检查原始记录持久化'],deliverables:[{path:'docs/result-'+i+'.md'}],
 ...(i<8?models[i%models.length]:{agent:i===8?'审批':'系统',agentId:i===8?'approval':'route'}),
 ...(i===0||i===1||i===2?{startedAt:at,finishedAt:at}:i===3?{startedAt:at}:{}),
 dependsOn:i<3?[]:i===3?['task-0','task-1']:i===4?['task-2']:['task-'+(i-1)],attempts:1}));
const slot=(n,i)=>i===8||i===9?n:{...n,modelSlot:(n.type==='review'?'R':'I')+'1'};
const modelGrants={implement:[{agentId:'opencode',model:'opencode-go/gpt-6-luna'}],review:[{agentId:'opencode',model:'opencode-go/deepseek-v4.1-flash'}]};
const draftNodes=nodes.map(slot);
const run={id,title:'社区图书馆 · 离线借还工作台',workspaceRoot:'D:/fixture',summary:'',goal:'保障图书借还、离线登记与查询。',specVersion:'v1',updatedAt:at,stage:'execute',status:'running',progress:30,nodeCount:nodes.length,supervisorEnabled:true,
 edges:nodes.flatMap(n=>n.dependsOn.map(d=>({id:d+'-'+n.id,source:d,target:n.id}))),nodes,
 dispatchQueue:{eligible:['task-3'],occupied:['task-3'],waiting:[{id:'task-4',reason:'capacity'}],limit:2},
 nodeConversations:{},conversation:Array.from({length:12},(_,i)=>({id:'reply-'+i,at,role:'orchestrator',text:'测试用公开回执 '+i})),events:[],coordinator:{agentId:'codex',agentLabel:'Codex CLI',model:'gpt-6.3-astra'}};
const plan={revision:'plan-1',attempts:2,dag:{title:run.title,nodes:draftNodes},modelGrants,
 verification:{status:'checked',summary:'已核对草案',findings:[{severity:'required',text:'明确离线时的备份位置。',nodeIds:['task-6']}]},
 preflight:{issues:[{code:'fixture-block',severity:'block',title:'交付路径归属冲突',detail:'请由 PM 确认文件归属。',nodeIds:['task-3','task-4']}],firstDispatch:run.dispatchQueue}};
const tokenUsage={tracked:0,total:0,rows:[]};
const intervals=[]; let draftMode=false,sourceMode='mock';
const requests=[], problems=[], sizes=[], streams=new Set();
const refresh=()=>{for(const s of streams)for(const type of ['node.completed','agent.activity'])s.write('data: '+JSON.stringify({runId:id,raw:{type}})+'\n\n');};
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,code=200)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,path:u});
 if(req.method!=='GET')return send({},405);
 if(u==='/api/runs/'+id)return send(draftMode?{...run,stage:'decompose',nodes:[],edges:[],nodeCount:0,status:'waiting_for_boss',reviewPlan:true,planDraft:{revision:plan.revision,at}}:run);
 if(u==='/api/runs/'+id+'/plan-review')return send(plan);
 if(u==='/api/runs/'+id+'/token-usage')return send(tokenUsage);
 if(u==='/api/runs')return send([run]);
 if(u==='/api/agents/activity')return send({mode:sourceMode,active:2,intervals});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))return send({},404);
 const file=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html');
 const rel=path.relative(dist,file);if(rel.startsWith('..')||path.isAbsolute(rel))return send({},404);
 try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(check,label='condition'){const end=Date.now()+12000;let last;do{try{const v=await check();if(v)return v;}catch(e){last=e;}await sleep(70);}while(Date.now()<end);throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+host.address().port;
const cp=spawn(exe,['--headless=new','--disable-gpu','--disable-sync','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--no-first-run','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(resolve=>{cp.once('exit',resolve);cp.once('error',resolve);});
let socket;
try{
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'DevTools port'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'));
 socket=new WebSocket(page.webSocketDebuggerUrl);const pending=new Map();let seq=0;
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
 socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Runtime.exceptionThrown')problems.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
 if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{const number=++seq;pending.set(number,[ok,no]);socket.send(JSON.stringify({id:number,method,params}));});
 const evaluate=async(expression)=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};


 const wait=(expr,label)=>until(()=>evaluate(expr),label);
 const shot=async name=>{await evaluate('document.fonts.ready.then(()=>true)');await sleep(150);await writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));};
 const click=async sel=>{await wait('!!document.querySelector('+JSON.stringify(sel)+')','missing '+sel);await evaluate('document.querySelector('+JSON.stringify(sel)+').click()');};
 await cmd('Page.enable');await cmd('Runtime.enable');
 for(const [width,height] of [[1440,960],[1920,1080],[920,900],[390,844]]){
   await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=plan'});
   await wait('document.querySelectorAll("[data-plan-task]").length>=3','plan rendered');
   await wait('!!document.querySelector(".run-view-dialogue b")','PM unread receipt');
   const measure=()=>evaluate('('+(()=>{
     const q=s=>document.querySelector(s),a=q('.run-view-dialogue b'),text=q('.run-view-dialogue span'),button=q('.run-view-dialogue');
     const r=a.getBoundingClientRect(),b=button.getBoundingClientRect(),t=text.getBoundingClientRect();
     const tasks=[...document.querySelectorAll('[data-plan-task]')];
     return {viewport:innerWidth,docWidth:document.documentElement.scrollWidth,badge:{width:r.width,height:r.height,delta:Math.abs(r.y+r.height/2-(t.height?t.y+t.height/2:b.y+b.height/2)),text:a.textContent},taskCount:tasks.length,visibleTasks:tasks.filter(e=>{const v=e.getBoundingClientRect();return v.top>=0&&v.bottom<=innerHeight&&v.height>0}).length,firstTaskY:tasks[0].getBoundingClientRect().y};
   }).toString()+')()');
   const m=await measure();sizes.push(m);await shot('plan-'+width);
   if(!baseline){assert(m.docWidth<=width+1);assert(m.badge.height<=18);assert(m.badge.delta<=1.5);assert.equal(m.badge.text,'12');
     assert(await evaluate('document.querySelector(".run-view-dialogue b").getAttribute("aria-label")==="12 条新回执"'));
     assert(await evaluate('document.querySelectorAll("[data-plan-dependencies]").length>0'));
     assert(await evaluate('!document.querySelector("[data-plan-technical][open]")'));
     await click('[data-plan-task="task-0"]');await wait('document.querySelector("[data-plan-task=task-0]").getAttribute("aria-expanded")==="true"','task details');
     assert(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("打开节点记录"))'));
     await click('[data-plan-task="task-0"]');
     await evaluate('(()=>{const e=document.querySelector("[aria-label=查找任务]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"键盘");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
     await wait('document.querySelectorAll("[data-plan-task]").length===1&&!!document.querySelector("[data-plan-task=task-5]")','search includes collapsed stage');
     await evaluate('(()=>{const e=document.querySelector("[aria-label=查找任务]");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
   }
   await click('button[aria-label="运行概览"]');await wait('!!document.querySelector(".monitor-context[open]")','overview dialog').catch(async e=>{console.error('overview diagnostics',JSON.stringify(await evaluate('({dialog:document.querySelector("#run-context-panel")?.outerHTML.slice(0,300),action:document.querySelector(".run-view-context")?.outerHTML,body:document.body.innerText.slice(0,1000)})')),problems);throw e;});
   await shot('overview-'+width);
   if(!baseline){const overview=await evaluate('document.querySelector(".monitor-context[open]").innerText');const agents=await evaluate('Array.from(document.querySelectorAll("[data-participant]")).map(e=>[e.dataset.participant,e.dataset.model,e.innerText])');
     assert(agents.filter(a=>a[0]==='model').length>=4);assert(agents.some(a=>a[1]==='opencode-go/gpt-6-luna'));assert(agents.some(a=>a[1]==='opencode-go/minimax-m4'));assert(agents.some(a=>a[0]==='human'));assert(agents.some(a=>a[0]==='system'));assert(overview.includes('模型未记录'));
     assert(await evaluate('document.querySelector(".monitor-context").scrollWidth<=document.querySelector(".monitor-context").clientWidth+1'));
   }
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await wait('!document.querySelector(".monitor-context[open]")','Escape closes overview');
   if(!baseline){await click('.run-view-dialogue');await wait('!document.querySelector(".run-view-dialogue b")','unread hidden only after user opened PM');}
 }
 draftMode=true;await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
 await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=plan'});
 await wait('document.querySelectorAll("[data-plan-task]").length>=3 && !!document.querySelector("[data-plan-preflight]")','draft rendered');
 await shot('draft-1440');
 if(!baseline){assert(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.disabled&&b.textContent.includes("需修正阻断项"))'));assert(await evaluate('document.querySelector("[data-preflight-severity=block]").checkVisibility()'));await click('[data-preflight-severity=block] button');await wait('document.querySelector("[data-plan-task=task-3]").getAttribute("aria-expanded")==="true"','blocker locates exact task');assert(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("向编排器汇报想法")&&b.checkVisibility())'));}
 assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));await writeFile(path.join(output,'measurements.json'),JSON.stringify(sizes,null,2));console.log(JSON.stringify(sizes));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-compact-plan-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
