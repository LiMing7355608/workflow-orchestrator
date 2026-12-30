// High-frequency native CDP left-Agent input and read-only fake run; no backend/model/real data are used.
// Usage: node test/monitor-agent-scroll-performance-browser.mjs <web-dist> <evidence-dir> [agent-count] [task-count]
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
const dist=await realpath(process.argv[2]),output=path.resolve(process.argv[3]),agentCount=Number(process.argv[4]||11),taskCount=Number(process.argv[5]||96);
assert(Number.isInteger(agentCount)&&agentCount>=8&&agentCount<=60&&Number.isInteger(taskCount)&&taskCount>=agentCount&&taskCount<=250);
await mkdir(output,{recursive:true});
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if(!exe)throw Error('Set CHROMIUM_PATH to a Chromium browser');
const work=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(work,'workflow-wheel-motion-'));
const id='fixture-wheel-motion', at='2026-12-02T08:00:00Z';
const templates=[
 ['资料整理','codex','Codex CLI','gpt-6-luna'],['交互设计','opencode','OpenCode','opencode-go/minimax-m4'],
 ['桌面实现','workbuddy','CodeBuddy CLI','muse-ember-1.1-free'],['独立审查','dsh-acp','DeepSeek Harness','deepseek-v4.1-flash'],
 ['数据迁移','codex','Codex CLI','data-model'],['方案验收','opencode','OpenCode','acceptance-model'],
 ['部署运维','workbuddy','CodeBuddy CLI','deepseek/ops'],['交付负责人','dsh-acp','DeepSeek Harness','deepseek/delivery']
];
const specs=Array.from({length:agentCount},(_,i)=>{const [role,...rest]=templates[i%templates.length];return [role+" "+(i+1),...rest]});
const nodes=Array.from({length:taskCount},(_,i)=>{
 const j=i%agentCount,[role,agentId,agent,model]=specs[j],status=i<4?'completed':i<7?'running':'pending';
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
const cp=spawn(exe,['--headless=new',...(process.argv.includes('--gpu')?[]:['--disable-gpu']),'--disable-sync','--disable-background-networking','--disable-renderer-backgrounding','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--no-first-run','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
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
 await wait('document.querySelectorAll(".monitor-agent-card").length==='+agentCount+'&&document.querySelectorAll(".monitor-task").length==='+taskCount,'render requested roster');
 await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','paired wheel layout');
 await ev('document.fonts.ready.then(()=>true)');await sleep(600);
 await shot('initial');
 const results=[];
 let traceDone;
 socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Tracing.tracingComplete')traceDone?.(m.params);});
 const traceStart=async()=>{await cmd('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing,cc,benchmark,v8.execute,renderer.scheduler',options:'record-as-much-as-possible',transferMode:'ReturnAsStream'});};
 const traceEnd=async name=>{
   const done=new Promise(resolve=>traceDone=resolve);await cmd('Tracing.end');
   const info=await Promise.race([done,sleep(20000).then(()=>{throw Error('trace completion timeout')})]);
   assert(info.stream,'browser produced actual trace stream');
   let chunks=[];for(;;){const c=await cmd('IO.read',{handle:info.stream});chunks.push(c.base64Encoded?Buffer.from(c.data,'base64'):Buffer.from(c.data));if(c.eof)break;}
   await cmd('IO.close',{handle:info.stream});const raw=Buffer.concat(chunks);
   await writeFile(path.join(output,name+'.trace.json'),raw);
   const trace=JSON.parse(raw.toString('utf8')).traceEvents;
   const mains=new Set(trace.filter(x=>x.ph==='M'&&x.name==='thread_name'&&x.args?.name==='CrRendererMain').map(x=>x.pid+':'+x.tid));
   const main=trace.filter(x=>x.ph==='X'&&x.dur>=0&&mains.has(x.pid+':'+x.tid));
   const stats=names=>Object.fromEntries(names.map(name=>{const hits=main.filter(x=>x.name===name),ds=hits.map(x=>x.dur/1000);return [name,{count:ds.length,totalMs:+ds.reduce((a,b)=>a+b,0).toFixed(2),p95Ms:+percentile(ds,.95).toFixed(2),over16:ds.filter(d=>d>16.7).length}];}));
   const runs=main.filter(x=>x.name==='RunTask'||x.name==='ThreadControllerImpl::RunTask').map(x=>x.dur/1000);
   const layout=main.filter(x=>x.name==='Layout'||x.name==='UpdateLayoutTree');
   const stack=layout.flatMap(x=>x.args?.beginData?.stackTrace??x.args?.data?.stackTrace??[]).filter(x=>x.functionName).map(x=>x.functionName);
   const functions=Object.fromEntries([...new Set(stack)].map(n=>[n,stack.filter(x=>x===n).length]).sort((a,b)=>b[1]-a[1]).slice(0,15));
   const paint=trace.filter(x=>x.ph==='X'&&x.dur>=0&&['Paint','RasterTask','CompositeLayers','DrawFrame','Commit','PrePaint','Layerize'].includes(x.name));
   const rendering=Object.fromEntries([...new Set(paint.map(x=>x.name))].map(n=>{const ds=paint.filter(x=>x.name===n).map(x=>x.dur/1000);return [n,{count:ds.length,totalMs:+ds.reduce((a,b)=>a+b,0).toFixed(2),p95Ms:+percentile(ds,.95).toFixed(2)}]}));
   const summary={rendererMains:mains.size,events:trace.length,main:stats(['RunTask','ThreadControllerImpl::RunTask','EventDispatch','FunctionCall','FireAnimationFrame','UpdateLayoutTree','Layout','PrePaint','Paint','CompositeLayers','Commit','Layerize']),longTasks:runs.filter(d=>d>=50).length,maxTaskMs:+Math.max(0,...runs).toFixed(2),layoutStackFunctions:functions,rendering};
   await writeFile(path.join(output,name+'.trace-summary.json'),JSON.stringify(summary,null,2));return summary;
 };
 async function gesture(kind,repeat,trace=false){
   await ev('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="true"&&document.querySelector(".monitor-follow-task").click()');
   const box=await ev('(()=>{const l=document.querySelector("[data-wheel-list=agent]");if(l.dataset.wheelCyclic!=="true")l.scrollTop=Math.floor((l.scrollHeight-l.clientHeight)*.35);const r=l.getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(innerHeight-35,r.top+r.height*.48),max:l.scrollHeight-l.clientHeight}})()');
   assert(box.max>100,'actual agent reel scrollable');await sleep(320);
   await ev('(()=>{const host=document.querySelector(".monitor-topology"),list=host.querySelector("[data-wheel-list=agent]");const s={frames:[],scroll:[],events:0,long:[],active:true,begin:performance.now()};window.__perfWheel=s;const position=()=>list.dataset.wheelCyclic==="true"?Number(list.dataset.wheelPosition):list.scrollTop;const observe=()=>{const top=position();if(s.scroll.at(-1)?.top!==top)s.scroll.push({t:performance.now(),top})};const update=()=>{s.events++;if(list.dataset.wheelCyclic==="true")observe()};observe();host.addEventListener("monitor-wheel-layout",update);list.addEventListener("scroll",observe);let po;try{po=new PerformanceObserver(entry=>s.long.push(...entry.getEntries().map(e=>e.duration)));po.observe({entryTypes:["longtask"]})}catch{}s.remove=()=>{host.removeEventListener("monitor-wheel-layout",update);list.removeEventListener("scroll",observe);po?.disconnect()};function frame(t){if(!s.active)return;s.frames.push(t);requestAnimationFrame(frame)}requestAnimationFrame(frame);return true})()');
   if(trace)await traceStart();
   const start=await performanceMetrics(),inputs=[],began=Date.now(),pattern=kind==='coarse'?Array.from({length:48},(_,i)=>Math.floor(i/8)%2===0?120:-120):Array.from({length:64},(_,i)=>Math.floor(i/16)%2===0?29:-29);
   for(const delta of pattern){
     const sent=Date.now();inputs.push(cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:box.x,y:box.y,deltaX:0,deltaY:delta}).then(()=>Date.now()-sent));
     await sleep(8);
   }
   const inputTime=Date.now()-began,latencies=await Promise.all(inputs);await sleep(650);
   const sample=await ev('(()=>{const s=window.__perfWheel;s.active=false;s.remove();return {frames:s.frames,scroll:s.scroll,events:s.events,long:s.long}})()');
   const end=await performanceMetrics(),deltas=sample.frames.slice(1).map((v,i)=>v-sample.frames[i]),steps=sample.scroll.slice(1).map((v,i)=>Math.abs(v.top-sample.scroll[i].top)),distance=steps.reduce((a,b)=>a+b,0);
   const m={kind,repeat,agents:agentCount,tasks:taskCount,trace,inputTime,frames:deltas.length,frameP50:percentile(deltas,.5),frameP95:percentile(deltas,.95),frameP99:percentile(deltas,.99),over25:deltas.filter(d=>d>25).length,over50:deltas.filter(d=>d>50).length,inputP95:percentile(latencies,.95),scrollEvents:sample.scroll.length,scrollDistance:distance,p95PixelStep:percentile(steps,.95),geometryEvents:sample.events,longTasks:sample.long.length,longTaskMax:Math.max(0,...sample.long)};
   for(const key of ['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','ScriptDuration','TaskDuration'])m[key]=(end[key]??0)-(start[key]??0);
   assert(distance>80,'actual rapid wheel motion '+distance);
   if(trace){m.traceSummary=await traceEnd(kind+'-'+repeat);}
   results.push(m);console.log(JSON.stringify({...m,traceSummary:m.traceSummary?{events:m.traceSummary.events,longTasks:m.traceSummary.longTasks,main:m.traceSummary.main,rendering:m.traceSummary.rendering}:undefined}));
   await wait('(()=>{const a=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]"),b=document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]");return !!a&&!!b&&[...a.querySelectorAll("[data-current-task]")].some(r=>r.dataset.currentTask===b.dataset.wheelSeat)})()','rapid manual input settles on exact owner/task');
 }
 for(const kind of ['coarse','fine'])for(let repeat=0;repeat<3;repeat++)await gesture(kind,repeat,false);
 if(!process.argv.includes('--no-trace'))await gesture('coarse',3,true);
 await shot('after-gestures');
 const idle=await ev('new Promise(resolve=>{let n=0;const h=document.querySelector(".monitor-topology"),cb=()=>n++;h.addEventListener("monitor-wheel-layout",cb);setTimeout(()=>{h.removeEventListener("monitor-wheel-layout",cb);resolve(n)},450)})');
 assert(idle<=2,'quiet idle frame driver '+idle);
 assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));
 await writeFile(path.join(output,'agent-scroll-performance.json'),JSON.stringify({browser:exe,viewport:[1280,800],gpu:process.argv.includes('--gpu')?'enabled':'disabled',idle,results,problems,mutations:0},null,2));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-wheel-motion-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
