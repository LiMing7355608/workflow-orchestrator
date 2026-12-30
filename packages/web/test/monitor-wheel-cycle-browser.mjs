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
const density=process.argv.includes('--density');
const planning=process.argv.includes('--planning'),single=process.argv.includes('--single');
const dist=await realpath(process.argv[2]),output=path.resolve(process.argv[3]),large=process.argv.includes("--large"),blocked=process.argv.includes("--blocked"),taskCount=density?10:planning?(single?1:3):blocked?8:large?144:15; const baseline=process.argv.includes("--baseline");
const optics=process.argv.includes('--optics'), opticalBaseline=process.argv.includes('--before');
assert(Number.isInteger(taskCount)&&taskCount>=(density?10:planning?1:blocked?8:12)&&taskCount<=200);
await mkdir(output,{recursive:true});
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if(!exe)throw Error('Set CHROMIUM_PATH to a Chromium browser');
const work=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(work,'workflow-wheel-motion-'));
const id='fixture-wheel-motion', at='2026-12-02T08:00:00Z';
const baseSpecs=[
 ['落地评审与质询官','opencode','OpenCode','opencode-go/gpt-6-luna','R0'],
 ['落地评审与质询官','opencode','OpenCode','opencode/muse-ember-1.1-free','R0'],
 ['离线交付与运维工程师','opencode','OpenCode','opencode-go/minimax-m4','R1'],
 ['离线安全与供应链合规专家','opencode','OpenCode','opencode-go/gpt-6-luna','R2'],
 ['离线部署架构师','opencode','OpenCode','opencode-go/gpt-6-luna','R3'],
 ['可视化编排产品负责人','opencode','OpenCode','opencode-go/gpt-6-luna','R4'],
 ['桌面客户端技术负责人','codex','Codex CLI','gpt-6-luna','R5'],
 ['独立审查负责人','dsh-acp','DeepSeek Harness','deepseek-v4.1-flash','R6'],
 ['平台交付负责人','workbuddy','CodeBuddy CLI','minimax-m4','R7'],
 ['运维验证员','opencode','OpenCode','opencode-go/minimax-m4','R8'],
 ['风险评审员','opencode','OpenCode','opencode-go/gpt-6-luna','R9']
];
const names=['固化裁决基线与争议登记册','编制实验登记册（输入、操作、预期结果、留存证据）','现场确认单、盘点表与量化门槛表模板','第三方组件离线许可逐项证据核查','签名离线介质与版本单元原型','受控导入通道、本地制品库与隔离区原型','执行编排器、节点代理、幂等续装与回滚机制原型','统一日志及失败恢复验证','备份策略与数据回滚','安全扫描与验收门槛','交付制品整理','页面流程核查','运行截图采集','全链路联调','人工验收'];
if(density){baseSpecs.splice(0,baseSpecs.length,...[["测试与集成","opencode","OpenCode","opencode-go/claude-haiku-5-5","I3"],["证据验证","opencode","OpenCode","opencode-go/deepseek-v4.1-flash","I4"],["数据接口","opencode","OpenCode","opencode-go/glm-5.3-flash","I2"],["交互实现","opencode","OpenCode","opencode-go/kimi-k3.2-flash","I1"],["独立复核","opencode","OpenCode","opencode-go/minimax-m3.1-flash","R1"],["项目编排","codex","Codex CLI","gpt-6.2-sol","PM"]]);names.splice(0,names.length,...["建立试运行范围、接口草案与争议台账","验证固定种子、时间边界和库存状态候选规则","实现册件级借还、馆员管理与统计试运行 API","实现馆员界面与驾驶舱交互原型","独立复验原型主路径、失败场景与证据范围","合并已批准的试运行源码与证据","验证 Windows 本地启动、离线依赖与备份回退","采集视觉、交互与性能证据","集成单进程本地应用并复算真实接口","人工核准可运行原型及试运行证据"]);}
const agentCount=density?6:planning?1:blocked?3:large?48:11;
const specs=Array.from({length:agentCount},(_,i)=>i<baseSpecs.length?baseSpecs[i]:[baseSpecs[i%baseSpecs.length][0]+' '+(i+1),...baseSpecs[i%baseSpecs.length].slice(1,4),'role-'+i]);
const mkNode=(i)=>{
 const [role,agentId,agent,model,roleId]=specs[i%agentCount];
 return {id:'task-'+i,title:(names[i%names.length]+' '+(i+1)),type:'implement',status:'pending',description:'独立只读真实运行监控循环验收',
  agent,agentId,meetingRoleId:density?undefined:roleId,modelSlot:density?roleId:undefined,executionModel:{model,reasoning:{mode:'fixed',level:'high',label:'高'}},dependsOn:[],files:[],attempts:0};
};
let nodes=Array.from({length:taskCount},(_,i)=>mkNode(i)),intervals=[],version=0,readRun=0,readActivity=0;
const run={id,title:'独立运行实时循环跟随验收',workspaceRoot:'',summary:'',goal:'隔离真实界面',specVersion:'v1',updatedAt:at,stage:'execute',status:'running',progress:0,nodeCount:nodes.length,supervisorEnabled:true,edges:[],nodes,meetingTeam:[...new Map(specs.map(([name,,,,roleId])=>[roleId,{roleId,name,positioning:'',responsibility:''}])).values()],nodeConversations:{},conversation:[],events:[],coordinator:{agentId:'opencode',agentLabel:'OpenCode',model:'opencode-go/minimax-m4'}};
const streams=new Set();
function emit(type='node.started'){for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type}})+'\n\n');}
function active(ids,notify=true){
 const now=new Date(Date.parse(at)+(++version)*1000).toISOString();
 for(const n of nodes){
  const should=ids.includes(n.id);
  if(should&&n.status!=='running'){
   n.status='running';n.startedAt=now;delete n.finishedAt;n.attempts++;
   intervals.push({id:'call-'+n.id+'-'+version,runId:id,runTitle:run.title,nodeId:n.id,role:'implement',agentId:n.agentId,agentLabel:n.agent,title:n.title,description:'执行',model:n.executionModel.model,reasoning:n.executionModel.reasoning,startedAt:now,status:'running',observedAt:now,progress:'正在执行真实样例'});
  }else if(!should&&n.status==='running'){
   n.status='completed';n.finishedAt=now;
   for(const call of intervals)if(call.nodeId===n.id&&call.status==='running'){call.status='completed';call.finishedAt=now;}
  }
 }
 run.updatedAt=now;run.nodeCount=nodes.length;
 if(notify){emit('node.completed');emit('node.started');emit('agent.activity');}
}
function reset(){
 nodes=Array.from({length:taskCount},(_,i)=>mkNode(i));run.nodes=nodes;intervals=[];version=0;run.status='running';run.progress=0;
 if(planning){
   const start=Date.now()-30_000, model='opencode-go/kimi-k3.2-flash';
   Object.assign(run,{nodes:[],nodeCount:0,stage:'plan',title:'Smart Library OS · 离线智慧图书馆',meetingTeam:[],
     coordinator:{agentId:'opencode',agentLabel:'OpenCode',model}});
   intervals=Array.from({length:taskCount},(_,i)=>({id:'pm-'+i,runId:id,runTitle:run.title,role:'plan',
     agentId:'opencode',agentLabel:'OpenCode',title:'PM 任务分解',description:'独立不同调用回执',model,
     reasoning:{mode:'fixed',level:'max',label:'最高'},startedAt:new Date(start-i*12_000).toISOString(),
     ...(i?{finishedAt:new Date(start-i*12_000+5_000).toISOString()}:{observedAt:new Date(start).toISOString(),progress:'CLI 子进程已启动。'}),
     status:i?'completed':'running'})); return;
 }
 if(density){
   run.title='Smart Library OS — 离线智慧图书馆可视化分析平台立项 · 试运行';run.meetingTeam=[];
   run.coordinator={agentId:'codex',agentLabel:'Codex CLI',model:'gpt-6.2-sol'};
   active(['task-0','task-4'],false);active(['task-2','task-3'],false);
   intervals.push({id:'density-pm',runId:id,runTitle:run.title,role:'plan',agentId:'codex',agentLabel:'Codex CLI',title:'任务分解',model:'gpt-6.2-sol',reasoning:{mode:'fixed',level:'high',label:'高'},startedAt:at,finishedAt:run.updatedAt,status:'completed'});return;
 }
 if(!blocked){active(['task-0'],false);return;}
 // Same case as the installed-client feedback: three real completed model
 // calls, an unassigned human gate, four downstream tasks, no running call.
 active(['task-0','task-1','task-2'],false);active([],false);
 for(const n of nodes.slice(3)){delete n.agentId;delete n.executionModel;delete n.meetingRoleId;n.agent='待分配';n.dependsOn=['task-3'];}
 const gate=nodes[3];gate.title='人工确认首期方案';gate.type='approval';gate.agent=gate.id;gate.dependsOn=['task-0','task-1','task-2'];gate.status='waiting_approval';gate.startedAt=run.updatedAt;
 run.status='waiting_for_boss';run.progress=37.5;run.title='离线平台方案 · 待用户处理';
}
reset();
const requests=[],problems=[];
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,code=200)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(v));
 requests.push({method:req.method,path:u});
 if(req.method!=='GET')return send({},405);
 if(u==='/api/runs/'+id){readRun++;return send(run);}
 if(u==='/api/runs')return send([run]);
 if(u==='/api/agents/activity'){readActivity++;return send({mode:'real',active:intervals.filter(x=>x.status==='running').length,intervals});}
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});res.write('retry: 250\n\n: fixture\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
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
 let recording;socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Page.screencastFrame'){if(recording)recording.push({data:m.params.data,at:m.params.metadata.timestamp??Date.now()/1000});socket.send(JSON.stringify({id:++seq,method:'Page.screencastFrameAck',params:{sessionId:m.params.sessionId}}));return;}if(m.method==='Runtime.exceptionThrown')problems.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{const number=++seq;pending.set(number,[ok,no]);socket.send(JSON.stringify({id:number,method,params}));});
 const ev=async(expression)=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=(test,label)=>until(()=>ev(test),label);
 const performanceMetrics=async()=>Object.fromEntries((await cmd('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
 const shot=async(name)=>writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));

 await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Performance.enable');
 const frameState=()=>ev('('+(()=>{
   const host=document.querySelector('.monitor-topology'),reels=[...host.querySelectorAll('[data-wheel-list]')].map(l=>{
     const rows=[...l.querySelectorAll('[data-wheel-seat]')],q=l.querySelector('[data-wheel-centered=true]'),r=l.getBoundingClientRect(),c=q?.getBoundingClientRect();
     const boxes=rows.map(row=>{const b=row.getBoundingClientRect(),style=getComputedStyle(row);return{id:row.dataset.wheelSeat,top:b.top,bottom:b.bottom,height:b.height,offstage:row.dataset.wheelOffstage==='true',state:row.dataset.wheelState??row.dataset.taskState??row.querySelector('[data-state]')?.dataset.state,reader:row.matches(':focus-within,:hover'),axis:b.left+b.width/2-r.left-r.width/2,scale:Number(style.getPropertyValue('--wheel-scale')),opacity:Number(style.opacity),transform:style.transform,upright:(()=>{const m=new DOMMatrixReadOnly(style.transform==='none'?'matrix(1,0,0,1,0,0)':style.transform);return m.is2D&&Math.abs(m.b)<.00001&&Math.abs(m.c)<.00001&&Math.abs(m.a-m.d)<.00001&&m.a>0;})(),pointerInViewport:b.left+b.width/2>=0&&b.left+b.width/2<innerWidth&&b.top+b.height/2>=0&&b.top+b.height/2<innerHeight,hit:row.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))};});
     const visible=boxes.filter(x=>!x.offstage&&x.bottom>r.top&&x.top<r.bottom).sort((a,b)=>a.top-b.top);
     const full=visible.filter(b=>b.top>=r.top-.8&&b.bottom<=r.bottom+.8);
     const foc=Number.parseFloat(l.style.getPropertyValue('--wheel-focal-y'));
     const sequence=l.dataset.wheelList==='flow'?visible.map(v=>{
       const index=rows.findIndex(row=>row.dataset.wheelSeat===v.id),row=rows[index],b=row.getBoundingClientRect(),d=row.querySelector('.monitor-task-rail-dot').getBoundingClientRect(),card=row.querySelector('.monitor-task').getBoundingClientRect();
       const segment=(part)=>{const s=getComputedStyle(row,part);return{shown:s.display!=='none'&&s.content!=='none'&&s.content!=='normal'&&parseFloat(s.width)>0,x:b.left+parseFloat(s.left)+parseFloat(s.width)/2,start:b.top+parseFloat(s.top),end:b.bottom-parseFloat(s.bottom)};};
       return {id:v.id,index,top:b.top,bottom:b.bottom,dotX:d.left+d.width/2,dotY:d.top+d.height/2,cardLeft:card.left,state:v.state,dotColor:getComputedStyle(row.querySelector('.monitor-task-rail-dot')).backgroundColor,before:segment('::before'),after:segment('::after')};
     }):[];
     return {side:l.dataset.wheelList,running:l.dataset.wheelRunning==="true",backdrop:getComputedStyle(l).backgroundImage,sequence,cyclic:l.dataset.wheelCyclic==='true',overflowY:getComputedStyle(l).overflowY,scrollbar:getComputedStyle(l).scrollbarWidth,pos:Number(l.dataset.wheelPosition??l.scrollTop),native:l.scrollTop,selected:q?.dataset.wheelSeat??null,ids:rows.map(e=>e.dataset.wheelSeat),bounds:{top:r.top,bottom:r.bottom,height:r.height},moving:l.dataset.wheelMoving==='true',
       offset:c?c.top+c.height/2-r.top-r.height/2:null,focalOffset:c&&Number.isFinite(foc)?c.top+c.height/2-r.top-foc:null,visible:visible.map(x=>x.id),full:full.length,
       edgeGap:visible.length?Math.max(0,visible[0].top-r.top,r.bottom-visible.at(-1).bottom):r.height,
       overlaps:visible.slice(1).filter((x,i)=>x.top<visible[i].bottom-1).length,
       axisError:visible.length?Math.max(...visible.map(x=>Math.abs(x.axis))):0,selectedAxis:c?c.left+c.width/2-r.left-r.width/2:null,optics:visible.map(({id,state,reader,axis,scale,opacity,transform,upright,pointerInViewport,hit})=>({id,state,reader,axis,scale,opacity,transform,upright,pointerInViewport,hit})),
       currentTasks:q?[...q.querySelectorAll('[data-current-task]')].map(e=>e.dataset.currentTask):[]};
   });
   const overlay=host.querySelector('svg.monitor-connections'),mat=overlay?.getScreenCTM();
   // The overlay is a real SVG. Read its d endpoints, not a potentially stale
   // browser getPointAtLength cache between compositor frames.
   const rect=(e)=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,valid:r.width>0&&r.height>0&&(!e.closest('[data-wheel-seat]')||e.closest('[data-wheel-seat]').dataset.wheelOffstage!=='true')&&!e.closest('.monitor-agent-disclosure:not([open])')};};
   const starts=[...host.querySelectorAll('[data-flow-start]')],ends=[...host.querySelectorAll('[data-flow-end]')];
   const links=[...host.querySelectorAll('g[data-link]:not([visibility=hidden])')].filter(g=>/^(task|call):/.test(g.dataset.link??'')).map(g=>{
     const d=g.querySelector('path')?.getAttribute('d'),values=d?.match(/[-\d.]+/g)?.map(Number)??[],id=g.dataset.link;
     if(!mat||values.length!==8)return {id,error:null};
     const a=new DOMPoint(values[0],values[1]).matrixTransform(mat),b=new DOMPoint(values.at(-2),values.at(-1)).matrixTransform(mat);
     const compare=(ports,side,p)=>Math.min(...ports.filter(x=>x.getAttribute('data-flow-'+side)===id).map(rect).filter(x=>x.valid).map(x=>Math.hypot(p.x-x.x,p.y-x.y)));
     return {id,error:Math.max(compare(starts,'start',a),compare(ends,'end',b))};
   });
   return {reels,following:document.querySelector('.monitor-follow-task')?.getAttribute('aria-pressed'),actual:document.querySelector('.monitor-concurrent')?.dataset.concurrentCount??'0',overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),links};
 }).toString()+')()');
 async function nav(w=1280,h=800,reduce=false){
   reset();await cmd('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduce?'reduce':'no-preference'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   await wait('document.querySelectorAll(".monitor-agent-card").length==='+agentCount+'&&document.querySelectorAll(".monitor-task").length==='+taskCount,'complete real roster');
   await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','paired initial focus');await sleep(520);
 }
 const key=async(side,name,count=1)=>{
   await ev('document.querySelector("[data-wheel-list='+side+']").focus({preventScroll:true})');
   for(let i=0;i<count;i++)for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:({Home:36,End:35,ArrowDown:40,ArrowUp:38})[name]});
 };
 const settle=async()=>{await sleep(500);await wait('!document.querySelector("[data-wheel-moving=true]")','motion settled');};
 const centered=async id=>{await wait('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]")?.dataset.wheelSeat==='+JSON.stringify('task:'+id),'actual auto focus '+id);await settle();};
 const side=(v,name)=>v.reels.find(r=>r.side===name);
 function verify(v,{pair=true,cyclic=true}={}){
   assert.equal(v.overflow,0);assert.equal(v.reels.length,2);
   for(const r of v.reels){assert.equal(new Set(r.ids).size,r.ids.length,'one real DOM seat per ID');assert.equal(new Set(r.visible).size,r.visible.length);assert.equal(r.overlaps,0,'no visible card overlap '+JSON.stringify(r));if(cyclic){assert(r.cyclic,'long reel wraps '+JSON.stringify(r));assert.equal(r.native,0,'no physical rebase jump');assert.equal(r.overflowY,'hidden');assert.equal(r.scrollbar,'thin','reserve the same gutter without showing a native thumb');assert(Math.abs(r.offset)<2.5,'center physically aligns '+JSON.stringify(r));assert(r.edgeGap<34,'real neighbors fill focal viewport '+JSON.stringify(r));}}
   if(pair){const a=side(v,'agent'),b=side(v,'flow');assert(a.currentTasks.includes(b.selected),'the true selected task belongs to the selected member '+JSON.stringify(v));}
   assert.equal(new Set(v.links.map(l=>l.id)).size,v.links.length,'one visible real path per identity');
   assert(v.links.every(l=>Number.isFinite(l.error)&&l.error<1),'all visible actual port endpoints '+JSON.stringify(v.links));
 }
 const sweep=async(which,delta,count,delay=22)=>{
   const p=await ev('(()=>{const r=document.querySelector("[data-wheel-list='+which+']").getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(innerHeight-35,r.top+Math.min(r.height/2,160))}})()');
   const pending=[];for(let i=0;i<count;i++){pending.push(cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:p.x,y:p.y,deltaX:0,deltaY:delta}));await sleep(delay);}await Promise.all(pending);
 };
 const results=[],extra={};
 function verifyReadableSequence(v){
   if(opticalBaseline)return;
   for(const r of v.reels){
     assert(r.axisError<=1.5,'all visible seats centered on independent optical axis '+JSON.stringify({side:r.side,axis:r.axisError}));
     assert.equal(r.backdrop,'none','no rectangular focus background behind a card');
     assert(r.optics.every(x=>x.upright&&x.scale>=.969&&x.opacity===1),'all onstage card text remains fully opaque and strictly upright');
     if(r.side==='flow'||!r.running)assert(r.optics.every(x=>x.scale===1),'inactive members and all task rail nodes remain native size');
     else if(r.optics.length>2)assert(r.optics.some(x=>x.id!==r.selected&&x.scale<.995),'live Agent wheel retains gentle scale depth');
     const chosen=r.optics.find(x=>x.id===r.selected);
     if(chosen?.pointerInViewport)assert(chosen.hit,'focused card remains a real hit target');
     if(r.side==='flow'){
       assert(r.sequence.length>=2,'visible actual order nodes');
       const first=r.sequence[0],lastIndex=r.ids.length-1;
       for(const n of r.sequence){
         assert(Math.abs(n.dotX-first.dotX)<.52&&n.cardLeft-n.dotX>=8,'one node axis in the gutter, never through task text '+JSON.stringify(n));
         assert.equal(n.before.shown,n.index!==0,'no fabricated preceding edge of first row');
         assert.equal(n.after.shown,n.index!==lastIndex,'no fabricated edge from last row to first');
         for(const x of [n.before,n.after].filter(x=>x.shown))assert(Math.abs(x.x-n.dotX)<.52,'vertical line passes through actual node');
       }
       for(let i=1;i<r.sequence.length;i++){
         const a=r.sequence[i-1],b=r.sequence[i];
         if(b.index===a.index+1)assert(a.after.shown&&b.before.shown&&Math.abs(a.after.end-b.before.start)<1.1,'adjacent actual display nodes have continuous sequence line '+JSON.stringify({a,b}));
         else if(a.index===lastIndex&&b.index===0)assert(!a.after.shown&&!b.before.shown,'wrap seam never implies a dependency');
       }
     }
   }
 }
 function verifyOptics(v){verify(v);verifyReadableSequence(v);}
 const activeAnimationState=()=>ev('('+(()=>{
   const cards=[...document.querySelectorAll('[data-wheel-seat]:not([data-wheel-offstage=true]) article.monitor-agent-card')];
   const rails=cards.map(c=>({state:c.dataset.state,animation:getComputedStyle(c,'::before').animationName,surface:getComputedStyle(c).animationName}));
   const icons=[...document.querySelectorAll('[data-wheel-seat]:not([data-wheel-offstage=true]) .monitor-status [data-status-icon]')].map(i=>({state:i.closest('.monitor-status').dataset.state,animation:getComputedStyle(i.querySelector('[data-live-ring]')||i).animationName}));
   const active=[...document.getAnimations()].filter(a=>a.animationName==='monitor-surface-float'||a.animationName==='monitor-status-beacon').map(a=>({name:a.animationName,time:a.currentTime}));
   return {rails,icons,active};
 }).toString()+')()');
 function verifyAnimations(a,reduce=false){
   assert(a.rails.every(x=>x.animation==='none'),'no animated stripe inside any card');
   assert(a.rails.every(x=>x.surface===(x.state==='running'&&!reduce?'monitor-surface-float':'none')),'only genuinely running whole cards float');
   assert(a.icons.every(x=>x.animation===(x.state==='running'&&!reduce?'monitor-status-beacon':'none')),'only real running badge icons animate');
   if(reduce)assert.equal(a.active.length,0,'reduced motion and high contrast suppress animation');
 }
 // A planning-only monitor has no execution graph yet. These are distinct CLI
 // receipts, all for one Agent, unlike the many-node execution fixtures above.
 if(density){
   const {checkMonitorDensity}=await import('./monitor-density-browser-cases.mjs');
   await checkMonitorDensity({cmd,ev,wait,shot,sweep,frameState,nav,origin,id,output,before:opticalBaseline});
 }else if(planning){
   for(const [w,h] of [[1920,1080],[1280,800],[900,860],[390,844]]){
     await nav(w,h,w===390);
     const v=await frameState();verify(v,{pair:false,cyclic:false});
     const geometry=async()=>ev('('+(()=>{
       const rect=e=>e.getBoundingClientRect(),cx=r=>r.left+r.width/2;
       const axes=[...document.querySelectorAll('[data-wheel-seat]')].map(row=>{
         const list=rect(row.closest('[data-wheel-list]')),box=rect(row.querySelector('article.monitor-agent-card,.monitor-task'));
         return {side:row.closest('[data-wheel-list]').dataset.wheelList,offset:cx(box)-cx(list),left:box.left-list.left,right:list.right-box.right};
       });
       const card=document.querySelector('article.monitor-agent-card[data-state=running]'),task=document.querySelector('.monitor-task[data-state=running]'),badge=card.querySelector('[data-live-ring]');
       const list=card.closest('[data-wheel-list]'), flow=task.closest('[data-wheel-list]'), a=rect(card), b=rect(task);
       return {axes,pairedWidth:rect(flow).left>=rect(list).right,cofocusY:a.top+a.height/2-b.top-b.height/2,docked:!!card.closest('[data-compact-docked]'),rowStripe:[...card.querySelectorAll('.monitor-agent-job-row')].some(e=>getComputedStyle(e).boxShadow.includes('inset')),card:rect(card).top,header:rect(card.querySelector('.monitor-agent-top')).top,
         task:rect(task).top,taskText:rect(task.querySelector('strong')).top,waiting:[...document.querySelectorAll('.monitor-task:not([data-state=running])')].map(n=>rect(n).top),
         ring:badge?Number(getComputedStyle(badge).opacity):null,oldInner:getComputedStyle(card,'::before').content};
     }).toString()+')()');
     const samples=[],alignment=[];for(let i=0;i<(w===1280?16:2);i++){
       samples.push(await geometry());const links=(await frameState()).links;alignment.push(...links.map(x=>x.error));await sleep(w===1280?214:60);
     }
     const peak=key=>{const a=samples.map(x=>x[key]);return Math.max(...a)-Math.min(...a);};
     const geometrySummary={w,h,axes:samples[0].axes,cardTravel:peak('card'),headerTravel:peak('header'),taskTravel:peak('task'),textTravel:peak('taskText'),ringRange:peak('ring'),
       staticTravel:Math.max(0,...samples[0].waiting.map((_,i)=>{const a=samples.map(x=>x.waiting[i]);return Math.max(...a)-Math.min(...a);})),
       cofocusY:samples[0].cofocusY,docked:samples[0].docked,rowStripe:samples[0].rowStripe,maxEndpointError:Math.max(0,...alignment),realSocketSamples:alignment.length,oldInner:samples[0].oldInner};
     if(!opticalBaseline){
       assert(samples[0].axes.every(x=>Math.abs(x.offset)<1),'actual visible card centered, not just its seat: '+JSON.stringify(geometrySummary));
       assert.equal(geometrySummary.oldInner,'none','obsolete inner stripe absent');
       assert.equal(geometrySummary.rowStripe,false,'expanded physical rows carry no decorative stripe');
       if(samples[0].pairedWidth)assert(Math.abs(geometrySummary.cofocusY)<1.5,'short planning pair share the live horizontal line without scroll spacers: '+JSON.stringify(geometrySummary));
       else assert(!geometrySummary.docked,'narrow stacked layout never receives a phantom vertical offset');
       assert(geometrySummary.staticTravel<.05,'completed rows static');
       assert(geometrySummary.maxEndpointError<.6,'fixed real endpoints, also during the float: '+JSON.stringify(geometrySummary));
       if(w===1280){
         assert(geometrySummary.realSocketSamples>0,'at least one real planning link at desktop width');
         assert(peak('card')>2&&peak('task')>2&&peak('ring')>.4,'whole surfaces and active beacon visibly move');
         assert(Math.abs(peak('header')-peak('card'))<.1&&Math.abs(peak('taskText')-peak('task'))<.1,'real contents ride the surface');
         const revealed=[];for(let toggle=0;toggle<2;toggle++){
           await ev('document.querySelector("article.monitor-agent-card .monitor-agent-disclosure > summary").click()');
           await sleep(210);
           for(let k=0;k<6;k++){const e=(await frameState()).links;revealed.push(...e.map(x=>x.error));await sleep(110);}
         }
         geometrySummary.revealedEndpointError=Math.max(0,...revealed);
         assert(revealed.length>5&&geometrySummary.revealedEndpointError<.6,'new and expanded sockets remain pinned mid-animation: '+JSON.stringify(geometrySummary));
       }
       if(w===390)assert(peak('card')<.05&&peak('task')<.05&&peak('ring')<.05,'reduced motion is still');
     }
     results.push(geometrySummary);await shot('planning-'+w);
   }
 }else if(blocked){
   for(const [w,h] of [[1920,1080],[1280,800],[900,860],[390,844]]){
     await nav(w,h,w===390);const v=await frameState();verify(v,{pair:false,cyclic:false});verifyReadableSequence(v);results.push({w,h,initial:v});
     assert(await ev('document.querySelectorAll(".monitor-agent-card[data-state=completed]").length===3 && !document.querySelector(".monitor-agent-card[data-state=running]") && !!document.querySelector(".monitor-phase-gate")'),'three completed agents and true blocked gate');
     await shot('blocked-'+w);
   }
 }else if(optics&&!large){
   for(const [w,h] of [[1920,1080],[1280,800],[900,860],[390,844]]){
     await nav(w,h,w===390);const v=await frameState();verifyOptics(v);results.push({w,h,initial:v});
     if(!opticalBaseline)assert(await ev('Array.from(document.querySelectorAll(".monitor-connection path")).every(p=>getComputedStyle(p).markerEnd==="none"&&getComputedStyle(p).markerStart==="none")'),'no arrows at any real port');
     await shot('optics-'+w);
     if(!opticalBaseline){
       const a=await activeAnimationState();verifyAnimations(a,w===390);
       if(w!==390){assert(a.active.length>0,'running fixture produces genuine live animation');await sleep(180);const b=await activeAnimationState();assert(b.active.some(x=>x.time>0),'live animation advances compositor time');}
       if(w===1280){
         await shot('readable-flow-1280');
         await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-contrast',value:'more'},{name:'prefers-reduced-motion',value:'no-preference'}]});
         assert(await ev('Array.from(document.querySelectorAll("[data-wheel-seat]:not([data-wheel-offstage=true])")).every(e=>Number(getComputedStyle(e).opacity)===1)'),'high contrast restores all visible seats');
         verifyAnimations(await activeAnimationState(),true);
         await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-contrast',value:'no-preference'},{name:'prefers-reduced-motion',value:'no-preference'}]});
         const selected=await frameState();
         assert(await ev('(()=>{const e=Array.from(document.querySelectorAll("[data-wheel-list=agent] [data-wheel-seat]:not([data-wheel-centered=true]):not([data-wheel-offstage=true])")).find(r=>r.getBoundingClientRect().top>200&&r.getBoundingClientRect().bottom<750);if(!e)return false;const b=e.querySelector("button");b.focus({preventScroll:true});return Number(getComputedStyle(e).opacity)===1;})()'),'keyboard focus restores readable inactive seat');
         await ev('document.activeElement.blur()');await ev('document.querySelector(".monitor-follow-task").click()');await settle();
         // Resume only if focusing the seat actually paused the controller.
         if((await frameState()).following==='false'){await ev('document.querySelector(".monitor-follow-task").click()');await settle();}
       }
     }
     for(const which of ['agent','flow']){
       const ids=side(v,which).ids;
       await key(which,'End');await settle();let z=await frameState();verifyOptics(z);assert.equal(side(z,which).selected,ids.at(-1));
       await key(which,'ArrowDown');await settle();z=await frameState();verifyOptics(z);assert.equal(side(z,which).selected,ids[0]);
       await key(which,'ArrowUp');await settle();z=await frameState();verifyOptics(z);assert.equal(side(z,which).selected,ids.at(-1));
       results.push({w,h,which,wrap:z});
     }
   }
   await nav(1280,800);active(['task-0','task-7']);await wait('document.querySelector(".monitor-concurrent")?.dataset.concurrentCount==="2"','parallel fixture');await settle();
   assert.equal(side(await frameState(),'flow').selected,'task:task-0');if(!opticalBaseline){verifyAnimations(await activeAnimationState());await shot('tone-parallel-1280');}
   active(['task-7']);await centered('task-7');verifyOptics(await frameState());if(!opticalBaseline)verifyAnimations(await activeAnimationState());
   if(!opticalBaseline)assert(await ev('(()=>{const el=document.querySelector("[data-wheel-seat=\\"task:task-0\\"]");return el?.dataset.taskState==="completed"&&Array.from(el.querySelectorAll("[data-status-icon]")).every(i=>getComputedStyle(i).animationName==="none");})()'),'completed task stops its running state animation immediately');
   await shot('optics-auto-1280');
   await sweep('agent',120,10,18);await sweep('agent',-120,13,18);await settle();let v=await frameState();verifyOptics(v);assert.equal(v.following,'false');
   active(['task-10']);await wait('document.querySelector("[data-wheel-seat=\\\"task:task-10\\\"]")?.dataset.taskState==="running"','actual status changed');await settle();assert.equal(side(await frameState(),'flow').selected,side(v,'flow').selected);
   await ev('document.querySelector(".monitor-follow-task").click()');await centered('task-10');v=await frameState();verifyOptics(v);extra.autoAndReversal=v;
 }else if(baseline){
   await nav();const before=await frameState();const reads=[readRun,readActivity];active(['task-7'],false);
   await sleep(5500);const after=await frameState();extra.missedNotice={before,after,readsBefore:reads,readsAfter:[readRun,readActivity]};
   // No false assertion if an older baseline was already corrected. Record outcome.
   console.log('missed notice baseline remains',side(after,'flow').selected,'requests',reads,[readRun,readActivity]);await shot('baseline-missed-notice');
 }else if(large){
   await nav();verify(await frameState());const p=[];
   for(const which of ['agent','flow']){
     const begin=await performanceMetrics();
     await ev('(()=>{const l=document.querySelector("[data-wheel-list='+which+']");const h=document.querySelector(".monitor-topology"),s={active:true,frames:[],positions:[],events:0};window.__probe=s;const sample=()=>{s.events++;s.positions.push(Number(l.dataset.wheelPosition))};h.addEventListener("monitor-wheel-layout",sample);s.stop=()=>h.removeEventListener("monitor-wheel-layout",sample);function f(t){if(s.active){s.frames.push(t);requestAnimationFrame(f)}}requestAnimationFrame(f);return true})()');
     await sweep(which,120,20,15);await sweep(which,-120,24,15);await settle();
     const sample=await ev('(()=>{const s=window.__probe;s.active=false;s.stop();return{frames:s.frames,positions:s.positions,events:s.events}})()');
     const after=await performanceMetrics(),frames=sample.frames.slice(1).map((t,i)=>t-sample.frames[i]),steps=sample.positions.slice(1).map((t,i)=>Math.abs(t-sample.positions[i]));
     const state=await frameState();if(optics)verifyOptics(state);else verify(state);
     const data={side:which,frames:frames.length,p95:percentile(frames,.95),p99:percentile(frames,.99),over25:frames.filter(x=>x>25).length,over50:frames.filter(x=>x>50).length,travel:steps.reduce((s,v)=>s+v,0),unique:new Set(sample.positions).size,geometryEvents:sample.events,
       layouts:after.LayoutCount-begin.LayoutCount,styleMs:(after.RecalcStyleDuration-begin.RecalcStyleDuration)*1000};
     assert(data.travel>200&&data.unique>12,'actual motion not merely a state label '+JSON.stringify(data));p.push(data);
   }
   extra.performance=p;await shot('large-after-motion');console.log('48/144 actual performance',JSON.stringify(p));
 }else{
   for(const [w,h] of [[1920,1080],[1280,800],[900,860],[390,844]]){
     await nav(w,h,w===390);const v=await frameState();verify(v);results.push({w,h,initial:v});
     if(w>=900)assert(v.links.some(l=>l.id==='task:task-0'),'real running source connects to actual target');await shot('cycle-initial-'+w);
     for(const which of ['agent','flow']){
       const ids=side(v,which).ids;
       await key(which,'End');await settle();let z=await frameState();verify(z);assert.equal(side(z,which).selected,ids.at(-1));await shot(which+'-last-'+w);
       await key(which,'ArrowDown');await settle();z=await frameState();verify(z);assert.equal(side(z,which).selected,ids[0]);await shot(which+'-wrapped-first-'+w);
       await key(which,'ArrowUp');await settle();z=await frameState();verify(z);assert.equal(side(z,which).selected,ids.at(-1));
       results.push({w,h,which,wrap:z});
     }
     // Home/End continue to address real first/last identities in the circular visual viewport.
   }
   await nav();await wait('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="true"','auto follow initially enabled');
   const mount=await ev('window.__sameMonitor=document.querySelector(".monitor-topology");true');
   const A=await frameState();verify(A);active(['task-0','task-7']);
   await wait('document.querySelector(".monitor-concurrent")?.dataset.concurrentCount==="2"','two real concurrent calls');
   await settle();assert.equal(side(await frameState(),'flow').selected,'task:task-0','live existing branch remains centered during parallel start');
   const before=await frameState();
   await ev('(()=>{const h=document.querySelector(".monitor-topology"),s={positions:[],active:true};window.__autoTrace=s;function f(){if(s.active){s.positions.push([...h.querySelectorAll("[data-wheel-list]")].map(e=>Number(e.dataset.wheelPosition)));requestAnimationFrame(f)}}requestAnimationFrame(f);return true})()');
   active(['task-7']);await centered('task-7');
   const B=await frameState();verify(B);const autoTrace=await ev('window.__autoTrace.active=false;window.__autoTrace.positions');
   assert(autoTrace.length>8&&new Set(autoTrace.map(x=>x[1])).size>3,'actual auto glide not mount-only');
   assert(await ev('window.__sameMonitor===document.querySelector(".monitor-topology")'),'never remount/switch the watched view');
   extra.auto={before,after:B,frames:autoTrace.length,uniqueFlowPositions:new Set(autoTrace.map(x=>x[1])).size,uniqueAgentPositions:new Set(autoTrace.map(x=>x[0])).size};
   const reads=[readRun,readActivity];active(['task-10'],false);await centered('task-10');const C=await frameState();verify(C);
   assert(readRun>reads[0]&&readActivity>reads[1],'low-frequency read recovers a missed lifecycle/activity event');
   extra.missedNotice={before:B,after:C,readsBefore:reads,readsAfter:[readRun,readActivity]};
   assert(await ev('window.__sameMonitor===document.querySelector(".monitor-topology")'));
   active(['task-3']);await centered('task-3');verify(await frameState());
   // A manual keyboard choice is deliberately protected from future SSE.
   await key('flow','Home');await settle();const paused=await frameState();assert.equal(paused.following,'false');
   active(['task-8']);await wait('document.querySelector("[data-wheel-seat=\\\"task:task-8\\\"]")?.dataset.taskState==="running"','underlying active state updates while manually paused');
   await settle();assert.equal(side(await frameState(),'flow').selected,side(paused,'flow').selected,'manual inspection not stolen');
   await ev('document.querySelector(".monitor-follow-task").click()');await centered('task-8');verify(await frameState());
   active(['task-9'],false);for(const res of streams)res.end();await centered('task-9');verify(await frameState());
   assert(await ev('window.__sameMonitor===document.querySelector(".monitor-topology")'),'reconnect/missed read does not require leaving');
   // Same-ID change in actual model receipt must select its new real owner.
   const task=nodes.find(n=>n.id==='task-9'),receipt=intervals.find(x=>x.nodeId===task.id&&x.status==='running');
   receipt.model='opencode-go/gpt-6.3-astra';task.executionModel.model=receipt.model;emit('agent.activity');emit('node.started');
   await wait('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] .model-name-label")?.textContent.includes("GPT-6.3")','actual updated owner model identity');
   await settle();verify(await frameState());
   // Add a real task to the live DAG/source. Its ordinary row is unique.
   const newTask=mkNode(taskCount);nodes.push(newTask);run.nodeCount=nodes.length;active([newTask.id]);await centered(newTask.id);
   const grown=await frameState();verify(grown);assert.equal(side(grown,'flow').ids.length,taskCount+1);extra.grown=grown;
   await shot('live-new-task-centered');
   // Variable-height disclosure and filtering alter the visual extent, not
   // ownership or unique records. A one-task filtered view stays finite.
   const beforeExpand=await frameState();
   await ev('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] details>summary").click()');
   await wait('!!document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] details[open]")','real disclosure opened');
   await settle();let expanded=await frameState();verify(expanded,{cyclic:false});
   assert.equal(side(expanded,'agent').selected,side(beforeExpand,'agent').selected);
   assert.equal(side(expanded,'flow').selected,side(beforeExpand,'flow').selected);
   await ev('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] details>summary").click()');await settle();
   await ev('(()=>{const e=document.querySelector("[aria-label=筛选子任务]");e.value="running";e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
   await wait('document.querySelectorAll("[data-wheel-list=flow] [data-wheel-seat]").length===1','real running filter has exactly one seat');await settle();
   const filtered=await frameState();verify(filtered,{cyclic:false});assert(!side(filtered,'flow').cyclic);assert.equal(side(filtered,'flow').selected,'task:'+newTask.id);
   await ev('(()=>{const e=document.querySelector("[aria-label=筛选子任务]");e.value="all";e.dispatchEvent(new Event("change",{bubbles:true}));return true})()');
   await wait('document.querySelectorAll("[data-wheel-list=flow] [data-wheel-seat]").length==='+ (taskCount+1),'restore actual full task list');await settle();verify(await frameState());
   extra.resizeFilter={beforeExpand,expanded,filtered};

   // Real repeated coarse and fine reversal without any fake entries.
   const beforeWheel=await frameState();await sweep('agent',120,16,25);await sweep('agent',-120,12,25);await settle();const afterWheel=await frameState();verify(afterWheel);assert.equal(afterWheel.following,'false');assert(Math.abs(side(afterWheel,'agent').pos-side(beforeWheel,'agent').pos)>30);
   await key('agent','End');await settle();const right=await frameState();await sweep('agent',120,7,35);await settle();const wrapped=await frameState();verify(wrapped);assert(side(wrapped,'agent').pos>side(right,'agent').pos+100,'wheel moves forward across physical seam');
   await sweep('agent',-120,7,35);await settle();verify(await frameState());extra.wheel={beforeWheel,afterWheel,right,wrapped};
   await shot('actual-wheel-wrap');
   // Long, controlled trackpad scroll across several real circumferences.
   // Every frame maps only one occurrence of each ID, no clones or boundary wall.
   for(const which of ['agent','flow']){
     const period=await ev('(()=>{const l=document.querySelector("[data-wheel-list='+which+']"),a=[...l.querySelectorAll("[data-wheel-seat]")],first=a[0],last=a.at(-1);return last.offsetTop+last.offsetHeight-first.offsetTop+(parseFloat(getComputedStyle(first.parentElement).rowGap)||0)})()');
     const p0=side(await frameState(),which).pos;const laps=Math.ceil(period*2.25/55);
     await sweep(which,55,laps,17);await settle();
     const multi=await frameState();verify(multi);assert(side(multi,which).pos-p0>period*1.9,'more than two actual laps '+JSON.stringify({which,p0,period,after:side(multi,which).pos}));
     extra['multiLap-'+which]={period,p0,after:side(multi,which).pos,state:multi};
   }
   // Physical mouse drag: hold and reverse while the peer has no authority.
   await key('agent','Home');await settle();const dragBox=await ev('(()=>{const l=document.querySelector("[data-wheel-list=agent]"),r=l.getBoundingClientRect();const e=l.querySelector("[data-wheel-centered=true] .monitor-agent-top"),b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}})()');
   const p0=side(await frameState(),'agent').pos;await cmd('Input.dispatchMouseEvent',{type:'mousePressed',x:dragBox.x,y:dragBox.y,button:'left',buttons:1,clickCount:1});
   for(let i=1;i<=5;i++){await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBox.x,y:dragBox.y-i*23,button:'none',buttons:1});await sleep(30);}
   await sleep(180);const held=await frameState();assert(side(held,'agent').moving&&side(held,'agent').pos>p0+40);
   for(let i=1;i<=5;i++){await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBox.x,y:dragBox.y-115+i*27,button:'none',buttons:1});await sleep(30);}
   const rev=await frameState();assert(side(rev,'agent').pos<side(held,'agent').pos-40);
   await cmd('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragBox.x,y:dragBox.y+20,button:'left',buttons:0,clickCount:1});await settle();verify(await frameState());
   // Reduced motion, mobile physical touch hold/reversal and no full-page focus jump.
   await nav(390,844,true);await cmd('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
   const touchBox=await ev('(()=>{const l=document.querySelector("[data-wheel-list=agent]"),r=l.getBoundingClientRect();return{x:r.left+r.width/2,y:Math.min(innerHeight-80,r.top+Math.min(160,r.height*.5))}})()');
   const touch=(type,y)=>cmd('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:touchBox.x,y}]});
   const touchBefore=await frameState();await touch('touchStart',touchBox.y);
   for(let i=1;i<=4;i++){await touch('touchMove',touchBox.y-i*28);await sleep(30);}
   await sleep(200);const touchHold=await frameState();assert(side(touchHold,'agent').moving&&side(touchHold,'agent').pos>side(touchBefore,'agent').pos+40);
   for(let i=1;i<=4;i++){await touch('touchMove',touchBox.y-112+i*30);await sleep(30);}
   await touch('touchEnd');await settle();const touchAfter=await frameState();verify(touchAfter);extra.touch={touchBefore,touchHold,touchAfter};await shot('mobile-touch');
   await cmd('Emulation.setTouchEmulationEnabled',{enabled:false});
 }
 assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));
 await writeFile(path.join(output,'cycle-evidence.json'),JSON.stringify({baseline,large,optics,opticalBaseline,results,extra,problems,mutations:0},null,2));console.log('cycle evidence',JSON.stringify({baseline,large,results:results.length,problems:problems.length,reads:[readRun,readActivity]}));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-wheel-motion-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
