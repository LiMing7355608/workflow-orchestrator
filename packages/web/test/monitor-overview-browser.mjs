// Read-only browser fixture for the real /runs/:id?view=monitor renderer.
// Usage: node packages/web/test/monitor-overview-browser.mjs <web-dist> <evidence-folder> [baseline]
// CHROMIUM_PATH can override Edge on Windows or Chromium on Linux. No app backend is started.
import assert from 'node:assert/strict';
import { opticsExpression, assertModelMarkOptics } from './model-mark-optics-browser.mjs';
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
const work = await realpath(os.tmpdir()), profile = await mkdtemp(path.join(work,'workflow-monitor-ledger-'));
const id='run-monitor-anonymous-fixture', at='2026-12-02T08:00:00Z', delivery={revision:'fixture-r1',fileCount:1,files:[{path:'docs/overview.md',bytes:850}],removed:[]};
const specs=[
 ['资料整理','opencode','OpenCode','opencode-go/gpt-6-luna','高'],['交互设计','opencode','OpenCode','opencode-go/minimax-m4','高'],
 ['桌面实现','opencode','OpenCode','opencode/muse-ember-1.1-free','最高'],
 ['独立审查','opencode','OpenCode','opencode-go/deepseek-v4.1-flash','高'],
 ['数据迁移','dsh-acp','DeepSeek Harness',JSON.stringify(['actual-endpoint','gpt-6-luna']),'高'],['方案验收','opencode','OpenCode','opencode-go/grok-4.7','中'],
 ['部署运维','workbuddy','CodeBuddy CLI','deepseek/desktop-model-with-a-long-provider-name','高'],['交付负责人','dsh-acp','DeepSeek Harness','deepseek/delivery',null]
];
const names=['梳理现场需求','设计首页阅读动线','搭建项目骨架','核对验收条件','建立文档索引','制作互动预览','接入离线数据','验证键盘浏览','整理交付说明','核对发布目录','联调部署与启动','复核最终成果'];
const statuses=['completed','completed','completed','completed','running','running','running','pending','pending','pending','pending','pending'];
const nodes=names.map((title,i)=>{const j=i%8,[,agentId,agent,model,tier]=specs[j]; return {id:'task-'+i,title,type:j===3?'review':'implement',status:statuses[i],description:'此记录是无外部模型请求的渲染验收样例',agent,agentId,meetingRoleId:'M'+j,
 executionModel:{model,...(tier?{reasoning:{mode:'fixed',level:tier==='最高'?'max':tier==='中'?'medium':'high',label:tier}}:{})},dependsOn:i>6?['task-'+(i-4)]:[],files:[],attempts:1,
 ...(statuses[i]==='completed'?{delivery,startedAt:at,finishedAt:at}:statuses[i]==='running'?{startedAt:at}:{})};});
const meetingTeam=specs.map(([name],i)=>({roleId:'M'+i,name,positioning:'',responsibility:''}));
const run={id,title:'社区图书馆 · 离线服务台',workspaceRoot:'',summary:'',goal:'离线登记与查询',specVersion:'v1',updatedAt:at,stage:'execute',status:'running',progress:33,nodeCount:nodes.length,supervisorEnabled:true,edges:[],nodes,meetingTeam,nodeConversations:{},conversation:[],events:[],coordinator:{agentId:'opencode',agentLabel:'OpenCode',model:'opencode-go/minimax-m4'}};
const intervals=nodes.filter(n=>n.status==='running'||n.status==='completed').map(n=>({id:'receipt-'+n.id,runId:id,runTitle:run.title,nodeId:n.id,role:n.type,agentId:n.agentId,agentLabel:n.agent,title:n.title,description:'',model:n.executionModel.model,reasoning:n.executionModel.reasoning,startedAt:at,finishedAt:n.finishedAt,status:n.status}));
// Anonymous receipt fixture: five recorded totals out of eight tracked
// calls. The latest recorded input is not a denominator for the total.
const measuredTotals=[205000,40000,30000,20000,4311];
const tokenUsage={tracked:8,reported:5,totalsReported:5,total:299311,rows:nodes.slice(0,8).map((node,i)=>({
 id:'receipt-'+node.id,agentId:node.agentId,agentLabel:node.agent,title:node.title,nodeId:node.id,startedAt:at,
 status:i<5?'completed':'pending',...(i<5?{tokens:{total:measuredTotals[i],...(i===0?{input:192380}:{})}}:{})
})),matched:8,start:1,end:8,agents:[],nodes:[]};
let sourceMode='mock',failReads=false,streamOffline=false;
const boardFixture={entries:[],hasOutput:false};
const requests=[], problems=[], sizes=[], streams=new Set();
const announce=type=>{for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type}})+'\n\n');};
const refresh=()=>{for(const type of ['node.completed','agent.activity'])announce(type);};
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,code=200)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,path:u});
 if(req.method!=='GET')return send({},405);
 if(u==='/api/runs/'+id)return send(run);
 if(u==='/api/runs/'+id+'/token-usage')return send(tokenUsage);
 if(u==='/api/runs')return send([run]);
 if(u==='/api/agents/activity')return failReads?send({error:'fixture unavailable'},503):send({mode:sourceMode,active:2,intervals,tokenUsage});
 if(u.endsWith('/blackboard'))return failReads?send({error:'fixture unavailable'},503):send(boardFixture);
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/events'){if(streamOffline)return send({},503);res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');res.write('data: '+JSON.stringify({runId:'',checkpoint:true})+'\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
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

 const wait=async (test,label)=>until(()=>evaluate(test),label);
 const metrics=()=>evaluate('('+(()=>{
   const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)], rect=e=>({x:e.x,y:e.y,width:e.width,height:e.height});
   const b=q('.monitor-topology'),fleet=q('[data-agent-fleet]'),svg=q('.monitor-connections');
   const f=fleet.getBoundingClientRect(),cards=all('.monitor-agent-card'),center=q('.monitor-center'),ship=q('.monitor-glass-delivery');
   // Flush one coherent layout snapshot before reading SVG native path caches.
   const portRects=new Map(all('[data-flow-start],[data-flow-end]').map(el=>[el,el.getBoundingClientRect()]));
   const matrix=svg.getScreenCTM();let maxError=0,attributeError=0;const routes=all('g[data-link]:not([visibility=hidden])').map(g=>{
     let routeError=0,routeAttributeError=0;const anchors=[];
     const p=g.querySelector('.monitor-link-base'),id=g.dataset.link,key=(side)=>[...portRects.keys()].filter(el=>el.getAttribute('data-flow-'+side)===id&&portRects.get(el).width>0);
     const coordinates=(p.getAttribute('d')||'').match(/-?\d+(?:\.\d+)?/g)?.map(Number)||[];p.getBBox();
     if(matrix){for(const [side,pt,index] of [['start',p.getPointAtLength(0),0],['end',p.getPointAtLength(p.getTotalLength()),coordinates.length-2]]){
       const xy=pt.matrixTransform(matrix),written=new DOMPoint(coordinates[index],coordinates[index+1]).matrixTransform(matrix);
       const ports=key(side).map(el=>{const r=portRects.get(el);return {x:r.x+r.width/2,y:r.y+r.height/2,flow:el.closest('[data-flow-row]')?.dataset.flowRow}});
       if(ports.length){
         const err=Math.min(...ports.map(r=>Math.hypot(xy.x-r.x,xy.y-r.y)));
         const attr=Math.min(...ports.map(r=>Math.hypot(written.x-r.x,written.y-r.y)));
         routeError=Math.max(routeError,err);maxError=Math.max(maxError,err);
         routeAttributeError=Math.max(routeAttributeError,attr);attributeError=Math.max(attributeError,attr);
         anchors.push({side,svg:{x:xy.x,y:xy.y},written:{x:written.x,y:written.y},ports});
       }
     }}
     return {id,dispatch:g.dataset.realDispatch==='true',returned:!!g.dataset.realReturn,...(routeError>=1||routeAttributeError>=1?{routeError,routeAttributeError,anchors,d:p.getAttribute('d')}:{})};
   });
   const focus=q('[data-wheel-list=agent] [data-wheel-centered=true] .monitor-agent-card');
   const header=focus?.querySelector('.monitor-agent-top'), job=focus?.querySelector('.monitor-agent-current'), source=focus?.querySelector('[data-model-source]');
   const critical=cards.flatMap(c=>[...c.querySelectorAll('.monitor-role-label,.model-name-label,.monitor-current-task-title,.monitor-source-value')]);
   const cropped=critical.filter(e=>e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1).map(e=>e.textContent);
   const cardLayout=focus?{width:focus.clientWidth,height:focus.clientHeight,headerText:header?.textContent,
     current:job?.querySelector('.monitor-current-task-title')?.textContent??job?.textContent,
     source:source?.querySelector('.monitor-source-value')?.textContent,
     sourceY:source?.getBoundingClientRect().top,jobBottom:job?.getBoundingClientRect().bottom,
     currentWidth:job?.clientWidth,cardBackground:getComputedStyle(focus).backgroundImage,cropped}:undefined;
   return {viewport:innerWidth,docWidth:document.documentElement.scrollWidth,b:rect(b.getBoundingClientRect()),center:rect(center.getBoundingClientRect()),artifacts:rect(ship.getBoundingClientRect()),fleet:rect(f),cards:cards.length,cardLayout,
     visible:cards.filter(c=>{const r=c.getBoundingClientRect();return r.top>=f.top-1&&r.bottom<=f.bottom+1&&r.bottom<=innerHeight+1}).length,
     parallel:all('[data-parallel-task]').map(n=>n.dataset.parallelTask),current:q('.monitor-task[aria-current=step]')?.dataset.flowRow,
     details:all('.monitor-agent-disclosure[open]').length,routes,maxError,attributeError};
 }).toString()+')()');
 async function shot(name){await evaluate('document.fonts.ready.then(()=>true)');await sleep(260);await writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));}
 await cmd('Page.enable');await cmd('Runtime.enable');
 for(const [width,height] of [[1920,1080],[1280,800],[900,860],[390,844]]){
   await cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:width===390?'reduce':'no-preference'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   if(baseline){await wait('!!document.querySelector(".route-modes,.monitor-agent-list")','previous monitor build');await evaluate('document.querySelector(".route-modes button:last-child")?.click()');}
   await wait('document.querySelectorAll(".monitor-agent-card").length===8 && document.querySelectorAll(".monitor-task").length===12','full detail surface');
   if(!baseline)await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','two real wheel focus seats');
   await wait('document.querySelector(".run-usage")?.textContent.includes("299,311")','known partial receipt fixture');
   await sleep(750);const m=await metrics();sizes.push(m);await shot('monitor-'+width);
   m.fleetCardAnatomy=await evaluate('('+(()=>{
     const boxes=(e)=>{if(!e)return undefined;const r=e.getBoundingClientRect(),s=getComputedStyle(e);
       return {x:r.x,y:r.y,w:r.width,h:r.height,end:r.right,bottom:r.bottom,cx:(r.left+r.right)/2,cy:(r.top+r.bottom)/2,
         width:parseFloat(s.width),overflow:e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1,text:e.innerText.trim()};};
     const cards=[...document.querySelectorAll('.monitor-agent-card')].map(c=>{
       const s=getComputedStyle(c),rail=getComputedStyle(c,'::before'),mark=c.querySelector('.monitor-agent-top .model-mark');
       const facts=c.querySelector('.monitor-agent-facts'),source=c.querySelector('.monitor-agent-source'),reason=c.querySelector('.monitor-agent-reasoning'),count=facts?.querySelector('.monitor-trace-link');
       const groups=[source,reason,count].filter(Boolean).map(boxes),card=boxes(c);const client=source?.querySelector(".monitor-source-client .client-source-text");
       const overlap=groups.some((g,i)=>groups.some((h,j)=>j>i&&g.x<h.end-1&&g.end>h.x+1&&g.y<h.bottom-1&&g.bottom>h.y+1));
       const markStyle=mark&&getComputedStyle(mark),markBox=boxes(mark);
       return {state:c.dataset.state,modelFamily:c.dataset.modelFamily,avatarFamily:mark?.dataset.modelFamily,avatarVariant:mark?.dataset.modelVariant,avatarSize:markStyle&&[markStyle.width,markStyle.height],avatarMarks:c.querySelectorAll('.model-mark').length,roleMarks:c.querySelectorAll('.meeting-role-mark').length,avatarSrc:mark?.querySelector('img')?.getAttribute('src'),avatarOpacity:markStyle?.opacity,
         clientUnbroken:!!client&&client.scrollWidth<=client.clientWidth+1&&(client.textContent!=='OpenCode'||client.scrollHeight<=parseFloat(getComputedStyle(client).lineHeight)+2),model:c.querySelector('.model-name-label')?.title,headerModelMarks:c.querySelectorAll('.monitor-agent-top .model-mark').length,source:source?.innerText.trim(),
         grouped:!!facts&&source?.parentElement===facts&&reason?.parentElement.classList.contains("monitor-agent-actions")&&reason.parentElement.parentElement===facts&&(!count||count.parentElement===reason.parentElement),
         callBadge:!!count?.textContent.trim(),callAction:!!count?.querySelector("svg")&&!!count.getAttribute("aria-label"),groupBoxes:groups,sameRow:groups.length===3&&!!client&&Math.max(boxes(client).cy,...groups.slice(1).map(g=>g.cy))-Math.min(boxes(client).cy,...groups.slice(1).map(g=>g.cy))<=3,
         intact:!overlap&&groups.every(g=>!g.overflow&&g.x>=card.x-1&&g.end<=card.end+1),
         avatarContained:!!markBox&&markBox.x>=card.x-1&&markBox.end<=card.end+1&&markBox.y>=card.y-1&&markBox.bottom<=card.bottom+1,
         rail:{content:rail.content,width:rail.width,top:rail.top,bottom:rail.bottom,left:rail.left,radius:rail.borderTopLeftRadius,color:rail.backgroundColor,pointerEvents:rail.pointerEvents},
         outerBorder:s.borderLeftWidth,shadow:s.boxShadow,
         currentEdges:[...c.querySelectorAll('.monitor-agent-current')].map(e=>{const x=getComputedStyle(e);return [x.borderLeftWidth,x.borderRightWidth]})};
     });
     const links=[...document.querySelectorAll('.monitor-connection .monitor-link-base,.monitor-connection .monitor-link-tracer')].map(e=>{const s=getComputedStyle(e);return {width:s.strokeWidth,cap:s.strokeLinecap,markers:[s.markerStart,s.markerMid,s.markerEnd],fill:s.fill,stroke:s.stroke,group:e.closest('g[data-link]')?.dataset.link};});
     return {cards,links,arrowElements:document.querySelectorAll('.monitor-connections marker,.monitor-connections [marker-start],.monitor-connections [marker-mid],.monitor-connections [marker-end]').length,halo:[...document.querySelectorAll('.monitor-link-halo')].map(e=>getComputedStyle(e).opacity)};
   }).toString()+')()');
   if(baseline)continue;
   const anatomy=m.fleetCardAnatomy;
   assert(anatomy.cards.length===8&&anatomy.cards.every(x=>x.grouped&&x.intact&&x.clientUnbroken),'metadata stays grouped, legible and non-overlapping');
   assert(anatomy.cards.every(x=>!x.callBadge)&&anatomy.cards.some(x=>x.callAction),'card call counts are absent while real timeline shortcut remains accessible');
   assert(await evaluate('document.querySelector(".monitor-history-count")?.textContent.includes(" 次调用")'),'total call count stays in the timeline');
   assert(anatomy.cards.every(x=>x.modelFamily===x.avatarFamily&&x.headerModelMarks===1&&x.avatarMarks===1&&x.roleMarks===0&&x.avatarVariant==='identity'&&x.avatarSize?.[0]==='30px'&&x.avatarSize?.[1]==='30px'&&x.avatarOpacity==='1'&&x.avatarContained),'each runtime seat has exactly one full-opacity authentic model avatar; no profession mark or duplicate watermark');
   assert(anatomy.cards.every(x=>x.rail.width==='2px'&&x.rail.top==='6px'&&x.rail.bottom==='6px'&&x.rail.left==='3px'&&x.rail.radius==='999px'&&x.rail.pointerEvents==='none'&&x.outerBorder==='1px'&&!x.shadow.includes('inset')&&x.currentEdges.every(([a,b])=>a===b)),'one continuous, rounded, inset status rail with no competing strokes');
   assert(new Set(anatomy.cards.map(x=>x.rail.color)).size>=3,'actual runtime states have distinct rail colors');
   assert(anatomy.links.every(x=>x.width==='1.6px'&&x.cap==='round'&&x.fill==='none'&&x.markers.every(m=>m==='none'))&&anatomy.halo.length===0&&anatomy.arrowElements===0,'all actual SVG connections are equal round-cap lines without markers or halos');
   assert(anatomy.links.every(x=>anatomy.links.filter(y=>y.group===x.group).every(y=>y.stroke===x.stroke)),'base and moving pulse share one real receipt colour');
   const grok=anatomy.cards.find(x=>x.model?.includes('grok-4.7'));
   assert(grok&&grok.source.includes('OpenCode')&&grok.groupBoxes.length===3&&grok.intact&&grok.avatarSrc==='/model-marks/grok-official-product-icon.png','actual Grok icon, client, thinking and timeline shortcut retained');
   if(width>=1280)assert(grok.sameRow,'ordinary metadata belongs to one aligned row '+JSON.stringify(grok));
   m.usageMeter=await evaluate('('+(()=>{
     const b=document.querySelector('.run-usage-meter-trigger'),r=b.getBoundingClientRect();
     return {state:b.closest('.run-usage-meter').dataset.usageState,coverage:b.dataset.usageCoverage,
       publicText:b.textContent,description:b.getAttribute('aria-label'),width:r.width,left:r.left,right:r.right,
       overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)}
   }).toString()+')()');
   assert.equal(m.usageMeter.state,'partial');assert.equal(m.usageMeter.coverage,'0.625');
   assert(m.usageMeter.publicText.includes('299,311')&&!m.usageMeter.publicText.includes('192,380'));
   assert(m.usageMeter.description.includes('192,380')&&m.usageMeter.description.includes('5 / 8'));
   assert(m.usageMeter.width<190&&m.usageMeter.left>=0&&m.usageMeter.right<=width+1&&m.usageMeter.overflow===0,'compact token meter stays on screen');
   await evaluate('document.querySelector(".run-usage-meter-trigger").click()');
   await wait('!!document.querySelector(".run-usage-popover")','readable receipt details');
   m.usageDetails=await evaluate('('+(()=>{
     const el=document.querySelector('.run-usage-popover'),r=el.getBoundingClientRect();
     return {text:el.textContent,left:r.left,right:r.right,top:r.top,bottom:r.bottom,
       focused:el.contains(document.activeElement)}
   }).toString()+')()');
   assert(m.usageDetails.text.includes('299,311')&&m.usageDetails.text.includes('192,380')&&m.usageDetails.text.includes('5 / 8 次调用')&&m.usageDetails.text.includes('不是模型上下文'));
   assert(m.usageDetails.left>=0&&m.usageDetails.right<=width+1&&m.usageDetails.top>=0&&m.usageDetails.bottom<=height+1&&m.usageDetails.focused);
   await shot('monitor-usage-detail-'+width);
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await wait('!document.querySelector(".run-usage-popover")&&document.activeElement?.classList.contains("run-usage-meter-trigger")','escape restores focus');
   m.agentPresentation=await evaluate('('+(()=>{
     const rgb=css=>(css.match(/[\d.]+/g)||[]).slice(0,3).map(Number);
     const lum=css=>rgb(css).map(n=>{const c=n/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((s,n,i)=>s+n*[.2126,.7152,.0722][i],0);
     return [...document.querySelectorAll('.monitor-agent-card')].map(c=>{
       const top=c.querySelector('.monitor-agent-top'),status=top.querySelector('.monitor-status'),style=getComputedStyle(status);
       const a=lum(style.color),b=lum(style.backgroundColor);
       return {family:c.dataset.modelFamily,familyTint:getComputedStyle(top).backgroundColor,state:status.dataset.state,
         stateTint:style.backgroundColor,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),
         jobs:[...c.querySelectorAll('.monitor-agent-current')].map(j=>({title:j.querySelector('.monitor-current-task-title')?.textContent,
           prefixCount:j.querySelectorAll('b').length,state:j.dataset.state,context:j.dataset.taskContext,
           accessible:j.getAttribute('aria-label'),visibleText:j.textContent}))};
     });
   }).toString()+')()');
   assert(new Set(m.agentPresentation.filter(x=>x.family!=='unknown').map(x=>x.familyTint)).size>=4,'subtle family tints differ even when all use OpenCode');
   assert(new Set(m.agentPresentation.map(x=>x.stateTint)).size>=3,'runtime states receive distinct treatment');
   assert(m.agentPresentation.every(x=>x.contrast>=4.5&&x.jobs.every(j=>j.prefixCount===0&&j.title&&j.context&&j.accessible.includes(j.title))),'legible status and one honest task description');
   assert.equal(await evaluate('document.querySelectorAll(".route-modes,.relay-board").length'),0);
   assert.equal(await evaluate('document.querySelectorAll("[data-wheel-list]").length'),2);
   assert(await evaluate('Array.from(document.querySelectorAll("[data-wheel-list]")).every(list=>{const rows=[...list.querySelectorAll("[data-wheel-seat]")];return (list.dataset.wheelList==="flow"?rows.every(r=>parseFloat(r.style.getPropertyValue("--wheel-scale"))===1):rows.some(r=>parseFloat(r.style.getPropertyValue("--wheel-scale"))<.995))&&rows.some(r=>r.dataset.wheelCentered==="true"&&(()=>{const t=getComputedStyle(r).transform;if(list.dataset.wheelCyclic!=="true")return t==="none";const m=new DOMMatrixReadOnly(t);return Math.abs(m.a-1)<.001&&Math.abs(m.d-1)<.001&&Math.abs(m.b)<.001&&Math.abs(m.c)<.001&&Math.abs(m.e)<.001;})());})'),'live Agent subtle depth, native-sized task order, centered seat');
   assert(await evaluate('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat==="task:task-4"'));
   if(width>=1280){const offset=await evaluate('(()=>{const l=document.querySelector("[data-wheel-list=agent]").getBoundingClientRect(),r=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]").getBoundingClientRect();return Math.abs((l.top+l.bottom-r.top-r.bottom)/2)})()');assert(offset<110,'focal card physically near wheel center '+offset);assert(await evaluate('Array.from(document.querySelectorAll("[data-wheel-seat]:not([data-wheel-offstage=true])")).every(r=>{const m=new DOMMatrixReadOnly(getComputedStyle(r).transform);return m.is2D&&Math.abs(m.b)<.001&&Math.abs(m.c)<.001&&Math.abs(m.a-m.d)<.001&&m.a>=.969&&m.a<=1.001&&Number(getComputedStyle(r).opacity)===1;})'),'all onstage cards upright and uniformly scaled in normal motion');}
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card .model-mark")).some(m=>m.dataset.modelFamily==="muse")'),'model family marks rendered');
   // Separate identity header, full-width current job, and bottom source.
   const card=m.cardLayout;assert(card,'centered card layout measured');
   assert(card.headerText.includes('数据迁移')&&card.headerText.includes('GPT-6 Luna'));
   assert(!card.headerText.includes('DeepSeek Harness')&&!card.headerText.includes('actual-endpoint'));
   assert.equal(card.current,'建立文档索引');assert.equal(card.source,'DeepSeek Harness · actual-endpoint');
   assert(card.sourceY>=card.jobBottom-1,'model source below current job');
   assert(card.currentWidth>=card.width-24,'current job has a dedicated full-width row');
   assert.equal(card.cardBackground,'none');
   assert.deepEqual(card.cropped,[],'critical card text is not clipped');
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card .model-family-logo")).some(x=>x.getAttribute("src")==="/model-marks/deepseek-official-icon.svg")'));
   await wait('Array.from(document.querySelectorAll(".monitor-agent-card .model-mark img")).filter(x=>x.complete&&x.naturalWidth>0).length>=5','loaded local model artwork');
   await wait('Array.from(document.querySelectorAll(".monitor-agent-card [data-client-mark=catalogue] img")).length===8 && Array.from(document.querySelectorAll(".monitor-agent-card [data-client-mark=catalogue] img")).every(e=>e.complete&&e.naturalWidth>0)','loaded exact local client icons');
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card")).some(c=>c.querySelector(".model-mark img")?.getAttribute("src")==="/model-marks/openai-blossom-white.svg"&&c.querySelector("[data-model-source] .client-source-mark img")?.getAttribute("src")==="/logos/dsh.svg")'),'GPT model through DeepSeek Harness keeps distinct actual CLI identity');
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card")).some(c=>c.querySelector(".model-mark img")?.getAttribute("src")==="/model-marks/meta-models-profile.png"&&c.querySelector("[data-model-source] .client-source-mark img")?.getAttribute("src")==="/logos/opencode.svg")'),'Muse model keeps its real OpenCode CLI source');
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-source .client-source-mark img")).every(img=>img.getBoundingClientRect().width<=15)'),'source marks remain smaller than model artwork');
   for(const [family,kind,asset] of [['gpt','official-family','openai-blossom-white.svg'],['minimax','official-manufacturer','minimax-models-profile.jpg'],['muse','official-manufacturer','meta-models-profile.png'],['deepseek','official-family','deepseek-official-icon.svg']]){
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card .model-mark")).some(e=>e.dataset.modelFamily==='+JSON.stringify(family)+'&&e.dataset.modelMark==='+JSON.stringify(kind)+'&&e.querySelector("img")?.getAttribute("src")==='+JSON.stringify('/model-marks/'+asset)+'&&e.querySelector("img").naturalWidth>0)'),family+' actual local image');
   }
   await wait('Array.from(document.querySelectorAll(".monitor-agent-card .model-family-logo")).every(x=>x.complete&&x.naturalWidth>0)','bundled official DeepSeek icon loaded');
   assert(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card .model-mark[data-model-family=gpt]")).every(mark=>{const b=mark.getBoundingClientRect(),i=mark.querySelector("img").getBoundingClientRect();return Math.hypot(b.left+b.width/2-i.left-i.width/2,b.top+b.height/2-i.top-i.height/2)<.5})'),'official Blossom stays geometrically centered, independent of wheel transformation');
   m.modelOptics=await evaluate(opticsExpression('.monitor-agent-card .monitor-agent-top .model-mark'));
   assertModelMarkOptics(m.modelOptics);
   m.coordinatorOptics=await evaluate(opticsExpression('.monitor-coordinator-identity .model-mark'));
   assertModelMarkOptics(m.coordinatorOptics);
   const waitBadges=await evaluate('(()=>{const q=document.querySelector(".monitor-status[data-wait-kind=queue]"),d=document.querySelector(".monitor-status[data-wait-kind=dependency]");return [q,d].map(e=>e&&({state:e.dataset.state,text:e.textContent,background:getComputedStyle(e).backgroundColor,color:getComputedStyle(e).color,icon:e.querySelector("svg")?.dataset.statusIcon}))})()');
   assert(waitBadges[0]?.state==="waiting"&&waitBadges[1]?.state==="waiting","underlying wait state unchanged");
   assert(waitBadges[0].icon==="waiting"&&waitBadges[1].icon==="waiting-dependency","separate clock and dependency glyphs");
   assert(waitBadges[0].background!==waitBadges[1].background&&waitBadges[0].color!==waitBadges[1].color,"queue and dependency use distinct readable skins");
   m.waitBadges=waitBadges;
   // Compact surface: no repeat tokens, toolbar, or persistent wheel captions.
   m.compactMonitor=await evaluate('('+(()=>{
     const all=s=>[...document.querySelectorAll(s)],raw=e=>getComputedStyle(e);
     const trigger=document.querySelector('.monitor-history-trigger'),box=trigger.getBoundingClientRect();
     return {
       obsolete:all('.relay-toolbar,.monitor-wheel-caption,.monitor-card-usage').length,
       cardTokens:all('.monitor-agent-card').filter(c=>c.textContent.includes('Token')||all('.monitor-agent-card [title]').some(e=>c.contains(e)&&/Token/.test(e.title))).length,
       reasoning:all('.monitor-agent-card .monitor-agent-reasoning').map(e=>({known:e.dataset.reasoningKnown,label:e.textContent,level:e.querySelector('[data-strength]')?.dataset.strength,icon:!!e.querySelector('.reasoning-strength')})),
       wait:all('.monitor-agent-card .monitor-status[data-state=waiting],.monitor-task .monitor-status[data-state=waiting],.monitor-agent-card .monitor-status[data-state=pending]').map(e=>({font:parseFloat(raw(e).fontSize),icon:e.querySelector('svg')?.getAttribute('data-status-icon'),iconWidth:parseFloat(raw(e.querySelector('svg')).width)})),
       canvas:raw(document.querySelector('.monitor-topology')).backgroundImage,
       coordinator:raw(document.querySelector('.monitor-coordinator')).backgroundColor,
       history:{width:box.width,height:box.height,closed:!trigger.parentElement.open},
       keyboard:all('[data-wheel-list]').every(e=>e.tabIndex===0&&e.getAttribute('aria-label').includes('方向键'))
     };
   }).toString()+')()');
   assert.equal(m.compactMonitor.obsolete,0);assert.equal(m.compactMonitor.cardTokens,0);
   assert(m.compactMonitor.reasoning.length===8&&m.compactMonitor.reasoning.every(x=>x.icon));
   assert(m.compactMonitor.reasoning.some(x=>x.known==='false'&&x.label.includes('未记录')&&!x.level));
   assert(m.compactMonitor.reasoning.some(x=>x.known==='true'&&x.label.includes('最高')&&x.level==='6'));
   assert(m.compactMonitor.reasoning.some(x=>x.label.includes('中')&&x.level==='3'));
   assert(m.compactMonitor.wait.length>0&&m.compactMonitor.wait.every(x=>x.font>=11.5&&x.icon&&x.iconWidth>=14));
   assert(m.compactMonitor.canvas.includes('radial-gradient')&&m.compactMonitor.coordinator!=='rgb(255, 255, 255)');
   assert(m.compactMonitor.history.width<240&&m.compactMonitor.history.height>=32&&m.compactMonitor.history.closed&&m.compactMonitor.keyboard);
   // Genuine history disclosure retains the full trace/detail, accessible by
   // keyboard and the card's accessible icon-only timeline shortcut.
   if(width===1280){
     assert(await evaluate('(()=>{const trigger=document.querySelector(".monitor-history-trigger");trigger.focus();return document.activeElement===trigger})()'),'native history disclosure is keyboard focusable');
     // A physical keyboard sends a character event after raw keydown. CDP
     // raw keyDown without Enter text does not always activate a native summary.
     await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
     await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
     await wait('document.querySelector(".monitor-history").open&&!!document.querySelector(".monitor-history-context")&&!!document.querySelector("[data-token-usage]")','keyboard opens trace and detailed receipt');
     await shot('monitor-history-open');
     await evaluate('document.querySelector(".monitor-history-trigger").click()');
     await wait('!document.querySelector(".monitor-history").open','history closes');
     await evaluate('document.querySelector(".monitor-agent-facts .monitor-trace-link").click()');
     await wait('document.querySelector(".monitor-history").open&&document.activeElement?.classList.contains("monitor-history")','member trace button opens and focuses history');
     await evaluate('document.querySelector(".monitor-history-trigger").click()');
     await evaluate('document.querySelector(".run-monitor").scrollIntoView({block:"start"})');
   }
   // Keyboard selection keeps two real IDs paired even when their row indices differ.
   if(width>=900){
     await evaluate('document.querySelector("[data-wheel-list=flow]").focus({preventScroll:true})');
     for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
     await wait('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat==="task:task-5"','central wheel selects the next real task');
     assert(await evaluate('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] .monitor-agent-current")?.dataset.currentTask==="task:task-5"'));
     assert.equal(await evaluate('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")'),'false');
     await evaluate('document.querySelector(".monitor-follow-task").click()');
     await wait('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat==="task:task-4"','follow restores actual running task');
   }
   assert(m.docWidth<=width+1);assert.equal(m.cards,8);assert.deepEqual(m.parallel,['task-4','task-5','task-6']);
   assert.equal(await evaluate('document.querySelectorAll(".monitor-agent-card[data-concurrent=true]").length'),3);
   assert.equal(await evaluate('document.querySelectorAll(".monitor-task-rail-item[data-parallel-active=true]").length'),3);
   assert(await evaluate('!document.querySelector(".monitor-header") && !!document.querySelector(".monitor-history")'));
   if(width>=1280){assert(m.visible>=4,'more than three compact members visible: '+JSON.stringify(m));assert(m.artifacts.x>m.center.x,'right evidence column retained');}
   if(m.b.width>=900){
     assert(m.routes.some(r=>r.dispatch),'observed dispatch direction present');
     assert(m.routes.some(r=>r.returned),'observed return direction present');
     assert(m.maxError<1,'anchor error across floating fleet '+m.maxError);
   }
   // Preserve three original entrypoints, expand all without losing hidden tasks,
   // and return to compact floated rows using the same control.
   await evaluate('document.querySelector(".monitor-agent-fold-all").click()');
   await wait('document.querySelectorAll(".monitor-agent-disclosure[open]").length===8','all member work still reachable');
   await evaluate('document.querySelector(".monitor-agent-fold-all").click()');
   await wait('!document.querySelector(".monitor-agent-disclosure[open]")','collapse restores visual density');
   await evaluate('document.querySelector(".monitor-concurrent-list button").click()');
   await wait('Array.from(document.querySelectorAll("[role=dialog]")).some(e=>e.textContent.includes("建立文档索引"))','parallel chip opens same detailed node');
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await wait('!Array.from(document.querySelectorAll("[role=dialog]")).some(e=>e.getClientRects().length)','Escape closes node');
   await evaluate('document.querySelector(".monitor-outlets button").click()');
   await wait('!document.querySelector(".monitor-delivery-detail").hidden','artifact outlet opens');
   await evaluate('document.querySelector(".monitor-detail-close").click()');
 }
 if(!baseline){
   await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
   sourceMode='real';await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   await wait('document.querySelector(".monitor-concurrent")?.dataset.concurrentCount==="3"','live synthetic calls');
   const beforeOrder=await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card"),e=>e.dataset.agentPort)');
   const frame=await evaluate('(()=>{const r=document.querySelector("[data-wheel-list=agent]").getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(innerHeight-20,r.top+r.height/2)}})()');
   await cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:frame.x,y:frame.y,deltaX:0,deltaY:240});
   await wait('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="false"','real mouse wheel pauses automatic order');
   await sleep(600);
   const manual=await evaluate('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]").dataset.wheelSeat');
   const manualFlow=await evaluate('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat');
   assert(await evaluate('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] [data-current-task=\\"'+manualFlow+'\\"]")!==null'),'wheel centers matching real task on the other side');
   await shot('wheel-user-selected');
   const c4=intervals.find(c=>c.nodeId==='task-4');c4.status='completed';c4.finishedAt='2026-12-02T08:10:00Z';nodes[4].status='completed';nodes[4].finishedAt=c4.finishedAt;refresh();
   await wait('document.querySelector(".monitor-concurrent")?.dataset.concurrentCount==="2"','actual call completion removes its parallel slot');
   assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".monitor-agent-card"),e=>e.dataset.agentPort)'),beforeOrder);
   assert.equal(await evaluate('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]").dataset.wheelSeat'),manual,'manual wheel keeps its own seat on live update');
   await evaluate('document.querySelector(".monitor-follow-task").click()');
   await wait('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="true"','automatic follow resumed');
   await wait('document.querySelector("[data-wheel-centered=true] .monitor-agent-card")?.dataset.concurrent==="true"','live member returns to central focal slot');
   const c5=intervals.find(c=>c.nodeId==='task-5');c5.queue={queuedAt:at,reason:'model'};refresh();
   await wait('!document.querySelector(".monitor-concurrent")','scheduler queue does not count as concurrent work');
   const c6=intervals.find(c=>c.nodeId==='task-6');c6.status='completed';nodes[6].status='completed';refresh();
   await wait('!document.querySelector(".monitor-agent-card[data-concurrent=true]")','no fake concurrent activity');
   // Paused run uses actual interrupted tasks, not fake activity or green running markers.
   run.status='paused'; c5.status='interrupted'; delete c5.queue; nodes[5].status='interrupted'; refresh();
   await wait('!document.querySelector(".monitor-concurrent")','paused run has no fictitious concurrency');
   await sleep(650);await shot('wheel-paused');
   // Two concurrent calls on the very same member each have their own real
   // source port; don't invent a second member or aggregate it into a fake job.
   run.status='running'; c4.status='running';delete c4.finishedAt;nodes[4].status='running';delete nodes[4].finishedAt;
   Object.assign(nodes[8],{agentId:nodes[4].agentId,agent:nodes[4].agent,meetingRoleId:nodes[4].meetingRoleId,executionModel:nodes[4].executionModel,status:'running',startedAt:at});
   intervals.push({...c4,id:'receipt-task-8',nodeId:'task-8',title:nodes[8].title});refresh();
   await wait('document.querySelector(".monitor-concurrent")?.dataset.concurrentCount==="2"','two genuinely concurrent calls on one model');
   await wait('(()=>{const a=document.querySelector(".monitor-agent-activity [data-flow-start=\\"task:task-4\\"]"),b=document.querySelector(".monitor-agent-activity [data-flow-start=\\"task:task-8\\"]");return !!a&&!!b&&a.closest(".monitor-agent-card")===b.closest(".monitor-agent-card")})()','one member carries both true concurrent task ports');
   await sleep(700);await shot('wheel-same-agent-parallel');
   // A second real parallel task beyond the viewport must gain the existing
   // line when browsed into view, never an invented connection or duplicate card.
   await evaluate('document.querySelector("[data-wheel-list=flow]").focus({preventScroll:true})');
   for(const key of ['End','ArrowUp','ArrowUp','ArrowUp']){
     for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:key==='End'?35:38});
   }
   await wait('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat==="task:task-8"','browse second parallel task');
   // Check the very first observed visible group in the SAME DOM snapshot.
   // Chromium's getPointAtLength may retain its former native path before paint
   // after an imperative d write. The actual d commands must be correct now;
   // then verify the native SVG points on each of four actual painted frames.
   const linked=await until(async()=>{const m=await metrics();return m.routes.some(route=>route.id==='task:task-8')?m:false;},'second real task connects when visible');
   if(linked.attributeError>=1){console.error('First visible route geometry',JSON.stringify(linked));await shot('wheel-anchor-failure');}
   assert(linked.attributeError<1,'first visible route d must already be anchored: '+linked.attributeError);
   for(let frame=0;frame<4;frame++){
     await evaluate('new Promise(resolve=>requestAnimationFrame(()=>setTimeout(()=>resolve(true),0)))');
     const onFrame=await metrics();assert(onFrame.routes.some(route=>route.id==='task:task-8'));
     assert(onFrame.attributeError<1&&onFrame.maxError<1,'rendered route drift on frame '+frame+': '+JSON.stringify(onFrame.routes));
   }
   await shot('wheel-second-parallel-selected');
   // Native Tab from the list into the first real button pairs focus too.
   await evaluate('document.querySelector("[data-wheel-list=flow]").focus({preventScroll:true})');
   for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
   await wait('document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]").dataset.wheelSeat==="task:task-0"','Tab focus syncs both columns');
   // Actual touch gesture under reduced motion, not a synthetic DOM click.
   await cmd('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   await wait('document.querySelectorAll("[data-wheel-centered=true]").length===2','touch layout ready');
   const touchFrame=await evaluate('(()=>{const r=document.querySelector("[data-wheel-list=agent]").getBoundingClientRect();return {x:r.left+r.width/2,y:Math.min(800,r.top+Math.min(r.height-30,200))}})()');
   await cmd('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:touchFrame.x,y:touchFrame.y}]});
   for(let step=1;step<=4;step++){await cmd('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:touchFrame.x,y:touchFrame.y-step*38}]});await sleep(30);}
   await cmd('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   await wait('document.querySelector(".monitor-follow-task").getAttribute("aria-pressed")==="false"','native touch pauses automatic selection');
   await sleep(700);assert(await evaluate('document.querySelectorAll("[data-wheel-centered=true]").length===2'));
   assert(await evaluate('(()=>{const selected=document.querySelector("[data-wheel-list=flow] [data-wheel-centered=true]")?.dataset.wheelSeat;const seat=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]");return [...seat.querySelectorAll("[data-current-task]")].some(r=>r.dataset.currentTask===selected)})()'),'touch selection pairs exact task and member');
   await cmd('Emulation.setTouchEmulationEnabled',{enabled:false});
   // Failure recovery remains discoverable without resurrecting the top strip.
   failReads=true;
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   await wait('document.querySelectorAll(".monitor-retry-actions button").length===2','read failures expose both retry controls in the footer');
   failReads=false;
   await evaluate('document.querySelector("[data-monitor-retry=activity]").click();document.querySelector("[data-monitor-retry=board]").click()');
   await wait('!document.querySelector(".monitor-retry-actions")&&document.querySelector(".monitor-history-count")?.textContent.includes(" 次调用")','read-only retry restored both feeds');
   // Persisted output signals only, from the actual application snapshot+SSE.
   // New page: existing artifacts and reports are historical, never animated.
   boardFixture.entries.push({id:'history-report',at,author:'离线样例',source:'agent',text:'历史报告'});
   sourceMode='real';await cmd('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
   await cmd('Page.navigate',{url:origin+'/runs/'+id+'?view=monitor'});
   const pulseExpr=kind=>'document.querySelector("g[data-link='+kind+']")?.getAttribute("data-delivery-pulse")';
   const pulse=kind=>evaluate(pulseExpr(kind));
   const gone='!document.querySelector(".monitor-connections [data-delivery-pulse],.monitor-connections .monitor-delivery-pulse")';
   await wait('!!document.querySelector("g[data-link=files]")&&!!document.querySelector("g[data-link=reports]")&&document.querySelector(".monitor-glass-delivery").innerText.includes("查看记录")','actual historical delivery and report loaded');
   await sleep(600);assert(await evaluate(gone),'existing history does not simulate real-time saving');
   nodes[0].delivery={...delivery,revision:'fixture-r2',fileCount:2,files:[...delivery.files,{path:'src/a.txt',bytes:13}]};
   announce('node.artifact');
   await wait('!!('+pulseExpr('files')+')','new publication animates its real route');
   const first=await pulse('files');assert.equal(await pulse('reports'),null);
   assert(await evaluate('getComputedStyle(document.querySelector("g[data-link=files] .monitor-delivery-pulse")).animationName==="monitor-delivery-signal"'));
   const offset=()=>evaluate('getComputedStyle(document.querySelector("g[data-link=files] .monitor-delivery-pulse")).strokeDashoffset');
   const offsetA=await offset();await sleep(170);assert.notEqual(await offset(),offsetA,'actual SVG pulse moves along its path');
   await shot('delivery-pulse-files');
   announce('node.artifact');announce('node.completed');await sleep(400);
   assert.equal(await pulse('files'),first,'same delivery cannot restart its pulse');
   await wait(gone,'file receipt becomes static');
   boardFixture.entries.push({id:'new-report',at,author:'离线样例',source:'agent',text:'新落盘任务报告'});
   announce('blackboard.updated');
   await wait('!!('+pulseExpr('reports')+')','new persisted agent report animates report line');
   const report=await pulse('reports');assert.equal(await pulse('files'),null);
   await shot('delivery-pulse-reports');
   announce('blackboard.updated');await sleep(500);assert.equal(await pulse('reports'),report);
   await wait(gone,'report receipt becomes static');
   // True merge revision and its indexed result directory represent the same durable output.
   const merge={...nodes[0],id:'merge-fixture',title:'集成样例',action:'merge',status:'running',delivery:undefined};
   nodes.push(merge);announce('node.started');announce('blackboard.updated');
   await wait('document.querySelector("g[data-link=files]")?.dataset.state==="running"','merge is running but not saved');
   assert(await evaluate(gone),'running merge alone cannot fabricate a delivery pulse');
   Object.assign(merge,{status:'completed',delivery:{...delivery,revision:'merge-r1'}});
   Object.assign(boardFixture,{resultDirectory:'D:/fixture/result',hasOutput:true,outputRevision:'merge-r1'});
   announce('node.merged');announce('blackboard.updated');
   await wait('!!('+pulseExpr('files')+')','actual integrated publication signal');
   const integrate=await pulse('files');await sleep(500);assert.equal(await pulse('files'),integrate);assert.equal(await pulse('reports'),null);
   await wait(gone,'integration settles without repeated pulse');
   boardFixture.entries.push({id:'outage-report',at,author:'离线样例',source:'agent',text:'将发生断连的回执'});
   announce('blackboard.updated');await wait('!!('+pulseExpr('reports')+')');
   failReads=true;refresh();
   await wait('!!document.querySelector(".monitor-retry-actions")&&('+gone+')','unavailable reads clear existing signal');
   boardFixture.entries.push({id:'offline-history',at,author:'离线样例',source:'agent',text:'断连期间的历史回执'});
   failReads=false;
   await evaluate('document.querySelector("[data-monitor-retry=activity]")?.click();document.querySelector("[data-monitor-retry=board]")?.click()');
   await wait('!document.querySelector(".monitor-retry-actions")');await sleep(500);
   assert(await evaluate(gone),'reloaded history after failed transport does not animate');
   // Disconnect the actual EventSource. Unread history is not a live receipt.
   streamOffline=true;for(const stream of streams)stream.end();await until(()=>streams.size===0,'SSE transport disconnected');
   boardFixture.entries.push({id:'sse-offline',at,author:'离线样例',source:'agent',text:'事件流中断期间的回执'});
   streamOffline=false;
   await until(()=>streams.size>0,'SSE transport reconnect');
   await evaluate('document.querySelector("[data-delivery-port=reports]").click()');
   await wait('document.querySelector(".monitor-report-list")?.textContent.includes("事件流中断期间的回执")','actual catch-up report read');
   await evaluate('document.querySelector(".monitor-detail-close").click()');assert(await evaluate(gone),'reconnected snapshot cannot fabricate a saving pulse');
   await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
   boardFixture.entries.push({id:'reduced-report',at,author:'离线样例',source:'agent',text:'减少动态时收到的实际回执'});
   announce('blackboard.updated');
   await evaluate('document.querySelector("[data-delivery-port=reports]").click()');
   await wait('document.querySelector(".monitor-report-list")?.textContent.includes("减少动态时收到的实际回执")','actual report snapshot with reduced motion');
   assert(await evaluate(gone),'reduced motion has no delivery animation');await evaluate('document.querySelector(".monitor-detail-close").click()');
   console.log('DELIVERY_PULSE verified initial history, distinct new files/reports, duplicate invalidations, merge revision, static settlement, read/stream outage and reduced motion');
   // Real keyboard selection brings the Grok seat and its paired task into view.
   // Capture the entire viewport, never an offstage cyclic transform.
   await cmd('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
   await evaluate('document.querySelector("[data-wheel-list=agent]").focus({preventScroll:true})');
   const keyPress=async(key,code)=>{for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code});};
   await keyPress('Home',36);
   await wait('!!document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]")');
   const selectedAgent=()=>evaluate('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]")?.dataset.wheelSeat');
   const isGrok=()=>evaluate('!!document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] .model-mark[data-model-family=grok]")');
   for(let i=0;i<8&&!(await isGrok());i++){
     const previous=await selectedAgent();await keyPress('ArrowDown',40);
     await wait('document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true]")?.dataset.wheelSeat!=='+JSON.stringify(previous),'keyboard advances a real agent seat');
   }
   assert(await isGrok(),'Grok seat must be reached with actual keyboard navigation');
   await wait('(()=>{const mark=document.querySelector("[data-wheel-list=agent] [data-wheel-centered=true] .model-mark[data-model-family=grok]"),r=mark?.getBoundingClientRect(),list=mark?.closest("[data-wheel-list=agent]").getBoundingClientRect();return !!r&&r.top>=list.top&&r.bottom<=list.bottom&&r.top>=0&&r.bottom<=innerHeight&&mark.querySelector("img")?.naturalWidth===512})()','real Grok artwork visibly centered');
   await shot('grok-focused-1280');
   assert(!requests.some(x=>x.method!=='GET'));
 }
 assert.deepEqual(problems,[]);await writeFile(path.join(output,'measurements.json'),JSON.stringify({sizes,problems,mutations:requests.filter(x=>x.method!=='GET').length},null,2));
 console.log(JSON.stringify(sizes.map(x=>({width:x.viewport,visible:x.visible,parallel:x.parallel,paths:x.routes.length,error:x.maxError}))));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-monitor-ledger-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
