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
const dist=await realpath(process.argv[2]),output=path.resolve(process.argv[3]),taskCount=15; const baseline=process.argv.includes("--baseline");
assert(Number.isInteger(taskCount)&&taskCount>=12&&taskCount<=200);
await mkdir(output,{recursive:true});
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
if(!exe)throw Error('Set CHROMIUM_PATH to a Chromium browser');
const work=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(work,'workflow-wheel-motion-'));
const id='fixture-wheel-motion', at='2026-12-02T08:00:00Z';
const specs=[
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
const nodes=names.map((title,i)=>{
  const j=i%11,[role,agentId,agent,model,roleId]=specs[j],human=i===14;
  return {id:'task-'+i,title,type:human?'approval':j===7?'review':'implement',status:i===0?'interrupted':'pending',description:'只读暂停运行滚轮验收样例',
  ...(human?{agent:'人工审批'}:{agent,agentId,meetingRoleId:roleId,executionModel:{model,reasoning:{mode:'fixed',level:'high',label:'高'}}}),
  dependsOn:i?['task-0']:[],files:[],attempts:i?0:1,...(i===0?{startedAt:at,finishedAt:at,interruptedAt:at}:{})};
});
const run={id,title:'智慧图书馆综合运营与智能分析平台 · 试运行',workspaceRoot:'',summary:'',goal:'隔离渲染验证',specVersion:'v1',updatedAt:at,stage:'execute',status:'paused',progress:0,nodeCount:nodes.length,supervisorEnabled:true,edges:[],nodes,meetingTeam:[...new Map(specs.map(([name,,,,roleId])=>[roleId,{roleId,name,positioning:'',responsibility:''}])).values()],nodeConversations:{},conversation:[],events:[],coordinator:{agentId:'opencode',agentLabel:'OpenCode',model:'opencode-go/minimax-m4'}};
const intervals=[{id:'call-task-0',runId:id,runTitle:run.title,nodeId:'task-0',role:'implement',agentId:nodes[0].agentId,agentLabel:nodes[0].agent,title:nodes[0].title,description:'',model:nodes[0].executionModel.model,reasoning:nodes[0].executionModel.reasoning,startedAt:at,finishedAt:at,status:'interrupted'}];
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
 let recording;socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.method==='Page.screencastFrame'){if(recording)recording.push({data:m.params.data,at:m.params.metadata.timestamp??Date.now()/1000});socket.send(JSON.stringify({id:++seq,method:'Page.screencastFrameAck',params:{sessionId:m.params.sessionId}}));return;}if(m.method==='Runtime.exceptionThrown')problems.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{const number=++seq;pending.set(number,[ok,no]);socket.send(JSON.stringify({id:number,method,params}));});
 const ev=async(expression)=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=(test,label)=>until(()=>ev(test),label);
 const performanceMetrics=async()=>Object.fromEntries((await cmd('Performance.getMetrics')).metrics.map(x=>[x.name,x.value]));
 const shot=async(name)=>writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));
 await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Performance.enable');
 await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
 await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
 await wait('document.querySelectorAll(".monitor-agent-card").length===11&&document.querySelectorAll(".monitor-task").length==='+taskCount,'render full fixture');
 await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','paired wheel layout');
 await ev('document.fonts.ready.then(()=>true)');await sleep(800);
 await shot('initial');
 const state=()=>ev('('+(()=>{
   const reels=[...document.querySelectorAll('[data-wheel-list]')].map(l=>{
     const rows=[...l.querySelectorAll('[data-wheel-seat]')],q=l.querySelector('[data-wheel-centered=true]'),r=l.getBoundingClientRect(),c=q?.getBoundingClientRect();
     const firstBox=rows[0]?.getBoundingClientRect(),lastBox=rows.at(-1)?.getBoundingClientRect();
     const focal=Number.parseFloat(l.style.getPropertyValue('--wheel-focal-y'));
     return {side:l.dataset.wheelList,cyclic:l.dataset.wheelCyclic==='true',top:l.dataset.wheelCyclic==='true'?Number(l.dataset.wheelPosition):l.scrollTop,max:l.scrollHeight-l.clientHeight,selected:q?.dataset.wheelSeat??null,
       first:rows[0]?.dataset.wheelSeat,last:rows.at(-1)?.dataset.wheelSeat,offset:c?c.top+c.height/2-r.top-r.height/2:null,
       firstGap:firstBox?firstBox.top-r.top:null,lastGap:lastBox?r.bottom-lastBox.bottom:null,
       focalOffset:c&&Number.isFinite(focal)?c.top+c.height/2-r.top-focal:null,
       rows:rows.length,moving:l.dataset.wheelMoving==='true',visible:rows.filter(row=>{const b=row.getBoundingClientRect();return b.top>=r.top-1&&b.bottom<=Math.min(innerHeight,r.bottom)+1}).length};
   });
   const box=e=>{const r=e?.getBoundingClientRect();return r?{top:r.top,bottom:r.bottom,y:r.top+r.height/2}:null};
   return {reels,following:document.querySelector('.monitor-follow-task')?.getAttribute('aria-pressed'),
    deliveries:box(document.querySelector('.monitor-glass-delivery')),board:box(document.querySelector('.monitor-topology')),
    task:document.querySelector('[data-wheel-list=flow] [data-wheel-centered=true]')?.dataset.wheelSeat,
    memberTasks:[...document.querySelectorAll('[data-wheel-list=agent] [data-wheel-centered=true] [data-current-task]')].map(e=>e.dataset.currentTask),
    fakeActive:document.querySelectorAll('.monitor-concurrent,[data-concurrent=true]').length};
 }).toString()+')()');
 const sweep=async(side,delta,count,delay=18)=>{
   const p=await ev('(()=>{const r=document.querySelector("[data-wheel-list='+side+']").getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(innerHeight-25,r.top+Math.min(r.height/2,240))}})()');
   const pending=[];for(let i=0;i<count;i++){pending.push(cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:p.x,y:p.y,deltaX:0,deltaY:delta}));await sleep(delay);}await Promise.all(pending);
 };
 const waitSettle=async()=>{await sleep(620);if(!baseline)await wait('!document.querySelector("[data-wheel-moving=true]")','wheel settles');};
 const results=[];
 const choose=async(side,name)=>{
   await ev('document.querySelector("[data-wheel-list='+side+']").focus({preventScroll:true})');
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:({Home:36,End:35,ArrowDown:40,ArrowUp:38})[name]});
 };

 if(process.argv.includes('--perf-only')){
   const perf=[];
   for(const side of ['agent','flow'])for(let repeat=0;repeat<2;repeat++){
     const max=await ev('(()=>{const l=document.querySelector("[data-wheel-list='+side+']");if(l.dataset.wheelCyclic!=="true")l.scrollTop=(l.scrollHeight-l.clientHeight)/2;return l.scrollHeight-l.clientHeight})()');assert(max>100);await sleep(100);
     await ev('(()=>{const l=document.querySelector("[data-wheel-list='+side+']"),h=document.querySelector(".monitor-topology");const pos=()=>l.dataset.wheelCyclic==="true"?Number(l.dataset.wheelPosition):l.scrollTop;const s={active:true,frames:[],positions:[pos()],events:0};window.__wheelPerf=s;const scroll=()=>s.positions.push(pos()),geometry=()=>{s.events++;if(l.dataset.wheelCyclic==="true")scroll()};l.addEventListener("scroll",scroll);h.addEventListener("monitor-wheel-layout",geometry);s.remove=()=>{l.removeEventListener("scroll",scroll);h.removeEventListener("monitor-wheel-layout",geometry)};function f(t){if(s.active){s.frames.push(t);requestAnimationFrame(f)}}requestAnimationFrame(f);return true})()');
     const before=await performanceMetrics();await sweep(side,120,8,40);await sleep(65);await sweep(side,-120,8,40);await waitSettle();
     const sample=await ev('(()=>{const s=window.__wheelPerf;s.active=false;s.remove();return{frames:s.frames,positions:s.positions,events:s.events}})()'),after=await performanceMetrics();
     const frames=sample.frames.slice(1).map((v,i)=>v-sample.frames[i]),steps=sample.positions.slice(1).map((v,i)=>Math.abs(v-sample.positions[i])).filter(n=>n>0);
     const data={side,repeat,p95:percentile(frames,.95),slow:frames.filter(v=>v>25).length,frames:frames.length,p95PixelStep:percentile(steps,.95),maxPixelStep:Math.max(0,...steps),steps:steps.length,distance:steps.reduce((a,b)=>a+b,0),scriptMs:1000*(after.ScriptDuration-before.ScriptDuration),layout:after.LayoutCount-before.LayoutCount,style:after.RecalcStyleCount-before.RecalcStyleCount,geometryEvents:sample.events};
     perf.push(data);console.log(JSON.stringify(data));
   }
   assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));
   await writeFile(path.join(output,'paused-coarse-perf.json'),JSON.stringify({baseline,perf,problems},null,2));
 }else{
 await shot('paused-initial');
 for(const side of ['agent','flow']){
   await sweep(side,120,10);await sleep(90);await sweep(side,-120,18);await waitSettle();
   let top=await state();if(!baseline&&top.reels.find(r=>r.side===side).cyclic){await choose(side,'Home');await waitSettle();top=await state();}results.push({side,edge:'top',state:top});await shot(side+'-top');
   if(!baseline){const a=top.reels.find(r=>r.side===side);assert.equal(a.selected,a.first,side+' can select the actual first record');if(a.cyclic)assert(Math.abs(a.offset)<3,'canonical first physically centered with previous real neighbor');else{assert(a.top<=2,'native top remains reachable');assert(a.firstGap>=-1&&a.firstGap<=15,'no leading blank: '+JSON.stringify(a));}assert(Math.abs(a.focalOffset)<3,'adaptive focal band matches real first card');assert(a.visible>=3,'real content fills beginning of list');}
   await sweep(side,120,24);await waitSettle();
   let bottom=await state();if(!baseline&&bottom.reels.find(r=>r.side===side).cyclic){await choose(side,'End');await waitSettle();bottom=await state();}results.push({side,edge:'bottom',state:bottom});await shot(side+'-bottom');
   if(!baseline){const a=bottom.reels.find(r=>r.side===side);assert.equal(a.selected,a.last,side+' can select the actual last record');if(a.cyclic)assert(Math.abs(a.offset)<3,'canonical last physically centered with next real neighbor');else{assert(Math.abs(a.top-a.max)<=2,'native bottom remains reachable');assert(a.lastGap>=-1&&a.lastGap<=17,'no trailing blank: '+JSON.stringify(a));}assert(Math.abs(a.focalOffset)<3,'adaptive focal band matches real last card');assert(a.visible>=3,'real content fills end of list');}
 }
 const extra={};
 if(!baseline){
   const paused=await state();
   assert.equal(paused.fakeActive,0,'paused fixture has no fabricated concurrent work');
   assert.equal(paused.reels.find(r=>r.side==='agent').selected,null,'unassigned human task never pretends to own an Agent');
   assert(Math.abs(paused.deliveries.y-paused.board.y)<16,'artifact/report panel vertically centered in desktop grid');
   const key=async(side,name,count=1)=>{
     await ev('document.querySelector("[data-wheel-list='+side+']").focus({preventScroll:true})');
     for(let i=0;i<count;i++)for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:({Home:36,End:35,ArrowDown:40,ArrowUp:38})[name]});
   };
   const pair=async(label)=>{const v=await state();assert(v.task&&v.memberTasks.includes(v.task),label+' real member/task relation');assert.equal(v.fakeActive,0);assert.equal(v.following,'false');return v;};
   // Take over the opposite reel while the previous coarse-wheel movement is
   // still in flight. The last physical source, not its former peer, wins.
   await sweep('agent',-120,6,12);await sleep(70);await sweep('flow',-120,20,12);await waitSettle();
   const crossed=await state();assert.equal(crossed.following,'false');if(crossed.reels[0].selected)assert(crossed.memberTasks.includes(crossed.task));else assert.equal(crossed.task,'task:task-14','unassigned last task never fabricates a member');extra.crossed=crossed;
   await key('flow','Home');await waitSettle();const first=await pair('canonical home focus');assert.equal(first.task,'task:task-0');const firstOwner=first.reels.find(r=>r.side==='agent').selected;
   await key('flow','ArrowDown');await waitSettle();
   const repeated=await pair('same role different model');assert.equal(repeated.task,'task:task-1');assert.notEqual(repeated.reels.find(r=>r.side==='agent').selected,firstOwner);extra.repeated=repeated;
   await key('agent','Home');await waitSettle();await key('agent','ArrowDown',4);await waitSettle();await pair('center before drag');
   const beforeDrag=await state(),dragBox=await ev('(()=>{const l=document.querySelector("[data-wheel-list=agent]"),r=l.getBoundingClientRect();const boxes=[...l.querySelectorAll(".monitor-agent-top")].map(e=>e.getBoundingClientRect()).filter(b=>b.top>=r.top+122&&b.bottom<=Math.min(innerHeight-90,r.bottom)).sort((a,b)=>Math.abs(a.top-r.top-r.height*.45)-Math.abs(b.top-r.top-r.height*.45));const b=boxes[0];if(!b)throw Error("no visible draggable agent header");const x=b.left+b.width/2,y=b.top+b.height/2;return{x,y,target:document.elementFromPoint(x,y)?.className}})()');
   const move=async(y,buttons=1)=>cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBox.x,y,button:'none',buttons});
   await cmd('Input.dispatchMouseEvent',{type:'mousePressed',x:dragBox.x,y:dragBox.y,button:'left',buttons:1,clickCount:1});
   for(let i=1;i<=5;i++){await move(dragBox.y-i*24);await sleep(24);}await sleep(240);
   const held=await state();
   assert(held.reels[0].moving,'held mouse drag remains the source after a pause: '+JSON.stringify({dragBox,beforeDrag,held}));
   assert.equal(held.reels[0].selected,beforeDrag.reels[0].selected,'held drag does not snap prematurely');
   assert(Math.abs(held.reels[0].top-beforeDrag.reels[0].top)>35,'mouse drag physically scrolls');
   for(let i=1;i<=5;i++){await move(dragBox.y-120+i*30);await sleep(24);}
   const reversed=await state();assert(reversed.reels[0].top<held.reels[0].top,'held mouse immediately reverses upward, not resisted by peer');
   await cmd('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragBox.x,y:dragBox.y+30,button:'left',buttons:0,clickCount:1});
   await waitSettle();const afterDrag=await pair('release mouse drag');
   assert(!await ev('Array.from(document.querySelectorAll("[role=dialog]")).some(x=>x.getClientRects().length)'),'drag never triggers the card click');
   extra.drag={beforeDrag,held,reversed,afterDrag};await shot('real-drag-mid');
   // Real touch input: continue the same drag in the opposite direction
   // after holding the finger for longer than the old 105ms snap delay.
   await cmd('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   await wait('document.querySelectorAll(".monitor-agent-card").length===11&&document.querySelectorAll("[data-wheel-centered=true]").length===2','touch layout');
   await sleep(200);
   const touchBox=await ev('(()=>{const l=document.querySelector("[data-wheel-list=agent]"),r=l.getBoundingClientRect();return{x:r.left+r.width/2,y:Math.min(innerHeight-100,r.top+Math.min(185,r.height*.5))}})()');
   const touch=async(type,y)=>cmd('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:touchBox.x,y}]});
   const touchBefore=await state();await touch('touchStart',touchBox.y);
   for(let i=1;i<=4;i++){await touch('touchMove',touchBox.y-i*28);await sleep(32);}await sleep(220);
   const touchHold=await state();
   assert(touchHold.reels[0].moving,'held touch cannot be stolen by snap');
   assert.equal(touchHold.reels[0].selected,touchBefore.reels[0].selected);
   for(let i=1;i<=4;i++){await touch('touchMove',touchBox.y-112+i*30);await sleep(30);}
   await touch('touchEnd');await waitSettle();
   const touchAfter=await pair('touch release');
   extra.touch={touchBefore,touchHold,touchAfter};await shot('touch-release');
   await cmd('Emulation.setTouchEmulationEnabled',{enabled:false});
   await ev('document.querySelector(".monitor-follow-task").click()');await waitSettle();
   const resume=await state();assert.equal(resume.following,'true');assert.equal(resume.task,'task:task-0');assert.equal(resume.fakeActive,0);extra.resume=resume;
   if(process.argv.includes('--record')){
     await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
     await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
     await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
     await wait('document.querySelectorAll(".monitor-agent-card").length===11&&document.querySelectorAll("[data-wheel-centered=true]").length===2','recording layout');
     await sleep(300);recording=[];
     await cmd('Page.startScreencast',{format:'jpeg',quality:88,maxWidth:1440,maxHeight:900,everyNthFrame:1});
     await sleep(250);await sweep('agent',120,5,65);await sleep(360);await sweep('agent',-120,8,55);await sleep(560);
     await sweep('flow',120,5,65);await sleep(360);await sweep('flow',-120,6,55);await sleep(560);
     await cmd('Page.stopScreencast');const frames=recording;recording=undefined;
     assert(frames.length>=20,'actual browser screencast frames');
     const dir=path.join(output,'recording-frames');await mkdir(dir,{recursive:true});
     await Promise.all(frames.map((f,i)=>writeFile(path.join(dir,String(i).padStart(4,'0')+'.jpg'),Buffer.from(f.data,'base64'))));
     await writeFile(path.join(dir,'timestamps.json'),JSON.stringify(frames.map(f=>f.at)));
     extra.recordingFrames=frames.length;
   }
 }
 assert.deepEqual(problems,[]);assert(!requests.some(r=>r.method!=='GET'));
 await writeFile(path.join(output,'edge-15.json'),JSON.stringify({baseline,results,extra,problems,mutations:0},null,2));
 console.log(JSON.stringify(results.map(x=>({side:x.side,edge:x.edge,actual:x.state.reels.find(r=>r.side===x.side)}))));
 }
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-wheel-motion-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
