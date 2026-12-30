// Native CDP input and read-only fake run; no backend/model/real data are used.
// Usage: node test/monitor-wheel-motion-browser.mjs <web-dist> <evidence-dir> [task-count]
// Timings intentionally exclude screenshots and the separate geometry assertion.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
if(!process.argv[2]||!process.argv[3])throw Error('Expected web-dist and evidence-folder');
const dist=await realpath(process.argv[2]),output=path.resolve(process.argv[3]),taskCount=Number(process.argv[4]||96);
assert(Number.isInteger(taskCount)&&taskCount>=12&&taskCount<=200);
await mkdir(output,{recursive:true});
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if(!exe)throw Error('Set CHROMIUM_PATH to a Chromium browser');
const work=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(work,'workflow-wheel-motion-'));
const id='fixture-wheel-motion', at='2026-12-02T08:00:00Z';
const specs=[
 ['资料整理','codex','Codex CLI','gpt-6-luna'],['交互设计','opencode','OpenCode','opencode-go/minimax-m4'],
 ['桌面实现','workbuddy','CodeBuddy CLI','muse-ember-1.1-free'],['独立审查','dsh-acp','DeepSeek Harness','deepseek-v4.1-flash'],
 ['数据迁移','codex','Codex CLI','data-model'],['方案验收','opencode','OpenCode','acceptance-model'],
 ['部署运维','workbuddy','CodeBuddy CLI','deepseek/ops'],['交付负责人','dsh-acp','DeepSeek Harness','deepseek/delivery']
];
const nodes=Array.from({length:taskCount},(_,i)=>{
 const j=i%8,[role,agentId,agent,model]=specs[j],status=i<4?'completed':i<7?'running':'pending';
 return {id:'task-'+i,title:role+' · 子任务 '+(i+1),type:j===3?'review':'implement',status,description:'只读轮盘验收样例',
 agent,agentId,meetingRoleId:'M'+j,executionModel:{model,reasoning:{mode:'fixed',level:'high',label:'高'}},
 dependsOn:i>7?['task-'+(i-4)]:[],files:[],attempts:1,
 ...(status==='running'||status==='completed'?{startedAt:at}:{}),...(status==='completed'?{finishedAt:at,delivery:{revision:'r1',fileCount:1,files:[{path:'overview.md',bytes:50}],removed:[]}}:{})};
});
const run={id,title:'桌面编排 · 滚轮性能验收',workspaceRoot:'',summary:'',goal:'隔离渲染验证',specVersion:'v1',updatedAt:at,stage:'execute',status:'running',progress:33,nodeCount:nodes.length,supervisorEnabled:true,edges:[],nodes,meetingTeam:specs.map(([name],i)=>({roleId:'M'+i,name,positioning:'',responsibility:''})),nodeConversations:{},conversation:[],events:[],coordinator:{agentId:'codex',agentLabel:'Codex CLI',model:'gpt-6-luna'}};
const intervals=nodes.filter(n=>n.status==='running'||n.status==='completed').map(n=>({id:'call-'+n.id,runId:id,runTitle:run.title,nodeId:n.id,role:n.type,agentId:n.agentId,agentLabel:n.agent,title:n.title,description:'',model:n.executionModel.model,reasoning:n.executionModel.reasoning,startedAt:at,finishedAt:n.finishedAt,status:n.status}));
const requests=[],problems=[];
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,code=200)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,path:u});
 if(req.method!=='GET')return send({},405);
 if(u==='/api/runs/'+id)return send(run);
 if(u==='/api/runs')return send([run]);
 if(u==='/api/agents/activity')return send({mode:'real',active:3,intervals});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');return;}
 if(u.startsWith('/api/'))return send({},404);
 const file=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),rel=path.relative(dist,file);
 if(rel.startsWith('..')||path.isAbsolute(rel))return send({},404);
 try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(check,label='condition'){const end=Date.now()+12000;let last;do{try{const v=await check();if(v)return v;}catch(e){last=e;}await sleep(70);}while(Date.now()<end);throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+host.address().port;
const cp=spawn(exe,['--headless=new','--disable-gpu','--disable-sync','--disable-background-networking','--disable-renderer-backgrounding','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--no-first-run','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(resolve=>{cp.once('exit',resolve);cp.once('error',resolve);});
let socket;
const percentile=(list,p)=>{const a=[...list].sort((x,y)=>x-y);return a[Math.max(0,Math.ceil(a.length*p)-1)]??0;};
try{
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'DevTools port'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.type==='page'));
 socket=new WebSocket(page.webSocketDebuggerUrl);const pending=new Map();let seq=0;
 await new Promise((ok,no)=>{socket.addEventListener('open',ok,{once:true});socket.addEventListener('error',no,{once:true});});
 socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Runtime.exceptionThrown')problems.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{const number=++seq;pending.set(number,[ok,no]);socket.send(JSON.stringify({id:number,method,params}));});
 const ev=async(expression)=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=(test,label)=>until(()=>ev(test),label);
 const performanceMetrics=async()=>Object.fromEntries((await cmd('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
 const shot=async(name)=>writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));
 await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Performance.enable');
 await cmd('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
 await wait('document.querySelectorAll(".monitor-agent-card").length===8&&document.querySelectorAll(".monitor-task").length==='+taskCount,'render full fixture');
 await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','paired wheel layout');
 await ev('document.fonts.ready.then(()=>true)');await sleep(800);
 await shot('initial');
 const results=[];
 for(const side of ['agent','flow']){
   // Probe the actual scroll area at one fixed location. A native wheel input
   // series (not scrollTop assignments) produces the measured gesture.
   for(let repeat=0;repeat<3;repeat++){
     await ev('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="true"&&document.querySelector(".monitor-follow-task").click()');
     const box=await ev('(()=>{const l=document.querySelector("[data-wheel-list='+side+']");if(l.dataset.wheelCyclic!=="true")l.scrollTop=Math.min(l.scrollHeight-l.clientHeight,40);const r=l.getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(innerHeight-25,r.top+r.height/2),max:l.scrollHeight-l.clientHeight}})()');
     assert(box.max>100,side+' has a real scrollable list');await sleep(300);
     // No rects/style reads from the frame sampler: those would themselves
     // invalidate the layout measurement. Read only native scroll positions.
     await ev('(()=>{const host=document.querySelector(".monitor-topology"),list=host.querySelector("[data-wheel-list='+side+']");const s={frames:[],scroll:[],events:0,active:true};window.__wheelSample=s;const position=()=>list.dataset.wheelCyclic==="true"?Number(list.dataset.wheelPosition):list.scrollTop;const observe=()=>{const top=position();if(s.scroll.at(-1)?.top!==top)s.scroll.push({t:performance.now(),top})};const update=()=>{s.events++;if(list.dataset.wheelCyclic==="true")observe()};observe();host.addEventListener("monitor-wheel-layout",update);list.addEventListener("scroll",observe);s.remove=()=>{host.removeEventListener("monitor-wheel-layout",update);list.removeEventListener("scroll",observe)};function frame(t){if(!s.active)return;s.frames.push(t);requestAnimationFrame(frame)}requestAnimationFrame(frame);return true})()');
     const start=await performanceMetrics(), inputs=[], began=Date.now();
     for(let i=0;i<26;i++){
       const sent=Date.now(),delta=i<13?36:-36;
       inputs.push(cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:box.x,y:box.y,deltaX:0,deltaY:delta}).then(()=>Date.now()-sent));
       await sleep(16);
     }
     const latency=await Promise.all(inputs);await sleep(850);
     const sample=await ev('(()=>{const s=window.__wheelSample;s.active=false;s.remove();return {frames:s.frames,scroll:s.scroll,events:s.events}})()');
     const end=await performanceMetrics(),deltas=sample.frames.slice(1).map((f,i)=>f-sample.frames[i]);
     let distance=0;for(let i=1;i<sample.scroll.length;i++)distance+=Math.abs(sample.scroll[i].top-sample.scroll[i-1].top);
     assert(distance>80,'native wheel actually moved '+side+' '+distance);
     const m={side,repeat,nodes:taskCount,wallMs:Date.now()-began,frames:deltas.length,frameP50:percentile(deltas,.5),frameP95:percentile(deltas,.95),frameP99:percentile(deltas,.99),over25:deltas.filter(d=>d>25).length,over50:deltas.filter(d=>d>50).length,inputP95:percentile(latency,.95),scrollEvents:sample.scroll.length,scrollDistance:distance,geometryEvents:sample.events};
     for(const key of ['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration'])m[key]=(end[key]??0)-(start[key]??0);
     results.push(m);console.log(JSON.stringify(m));
     await wait('(()=>{const a=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]"),b=document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]");return !!a&&!!b&&[...a.querySelectorAll("[data-current-task]")].some(r=>r.dataset.currentTask===b.dataset.wheelSeat)})()','both native wheels retain exact owner/task identity');
   }
 }
 await shot('after-gestures');
 // A discrete keyboard handoff is measured separately from native input
 // performance. This verifies actual intermediate browser scroll positions,
 // not merely a CSS easing declaration or a timer announcing completion.
 const glides=[];
 for(const side of ['agent','flow']){
   const key=await ev('(()=>{const l=document.querySelector("[data-wheel-list='+side+']");l.focus({preventScroll:true});const h=l.closest(".monitor-topology"),cyclic=l.dataset.wheelCyclic==="true",get=()=>cyclic?Number(l.dataset.wheelPosition):l.scrollTop,event=cyclic?"monitor-wheel-layout":"scroll",el=cyclic?h:l;const p={positions:[get()]};window.__glideProbe=p;const sample=()=>p.positions.push(get());el.addEventListener(event,sample);p.remove=()=>el.removeEventListener(event,sample);const a=[...l.querySelectorAll("[data-wheel-seat]")],selected=a.findIndex(n=>n.dataset.wheelCentered==="true");return cyclic?(selected>a.length/2?"Home":"End"):l.scrollTop>(l.scrollHeight-l.clientHeight)/2?"Home":"End"})()');
   const expected=await ev('(()=>{const a=[...document.querySelectorAll("[data-wheel-list='+side+'] [data-wheel-seat]")];return a['+(key==='End'?'a.length-1':'0')+'].dataset.wheelSeat})()');
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:key==='End'?35:36});
   await wait('document.querySelector("[data-wheel-list='+side+'] [data-wheel-centered=true]")?.dataset.wheelSeat==='+JSON.stringify(expected),'discrete key selects exact real seat');
   await sleep(450);
   const positions=await ev('(()=>{const p=window.__glideProbe;p.remove();return p.positions})()');
   const distinct=positions.filter((v,i)=>i===0||Math.abs(v-positions[i-1])>.5);
   const sign=Math.sign(distinct.at(-1)-distinct[0]);
   assert(Math.abs(distinct.at(-1)-distinct[0])>10,'real discrete scroll distance');
   if(process.argv.includes('--expect-glide')){
     assert(distinct.length>=4,'actual intermediate scroll steps, got '+distinct.length);
     assert(distinct.every((v,i)=>i===0||(v-distinct[i-1])*sign>=-1),'monotone linked glide');
     await wait('!document.querySelector("[data-wheel-moving=true]")','bounded motion settles');
   }
   await wait('(()=>{const a=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]"),b=document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]");return !!a&&!!b&&[...a.querySelectorAll("[data-current-task]")].some(r=>r.dataset.currentTask===b.dataset.wheelSeat)})()','keyboard glide retains exact owner/task');
   glides.push({side,key,steps:distinct.length,distance:Math.abs(distinct.at(-1)-distinct[0]),positions:distinct});
 }
 const idle=await ev('new Promise(resolve=>{let n=0;const h=document.querySelector(".monitor-topology"),cb=()=>n++;h.addEventListener("monitor-wheel-layout",cb);setTimeout(()=>{h.removeEventListener("monitor-wheel-layout",cb);resolve(n)},450)})');assert(idle<=2,'no continuing idle animation: '+idle);
 assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));
 await writeFile(path.join(output,'motion-'+taskCount+'.json'),JSON.stringify({browser:exe,viewport:[1280,800],gpu:'disabled',idle,results,glides,problems,mutations:0},null,2));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-wheel-motion-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
