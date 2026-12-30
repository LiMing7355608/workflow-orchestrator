// Real compiled meeting entry point, isolated synthetic loopback only.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import { opticsExpression, assertModelMarkOptics } from './model-mark-optics-browser.mjs';
const dist=await realpath(process.argv[2]),out=path.resolve(process.argv[3]),baseline=process.argv.includes('--baseline');
await mkdir(out,{recursive:true});
const browser=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
assert(browser);
const temp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(temp,'meeting-galaxy-'));
const id='galaxy-fixture',at=i=>new Date(Date.UTC(2026,11,27,12,0)+i*1000).toISOString();
// Realistic unique duties, not visible synthetic seat numbers. The
// production renderer receives and preserves exact role names/IDs.
const names=['离线部署架构师','可视化编排产品负责人','离线交付与运维工程师','供应链安全审查专家','落地验收与质询官','数据治理与迁移负责人',
 '资源调度架构设计师','跨平台离线部署与可视化交付工作台交互设计负责人','客户端运行工程师','隐私保护与风险审查员','离线集成测试负责人','数据规范与检索负责人',
 '接口架构工程师','用户研究与产品策略负责人','操作体验视觉设计师','容灾部署与运维负责人','制品完整性核验员','系统回归验收专家',
 '数据可视化与增长分析师','管理控制面开发工程师','长期维护与运维负责人','依赖审计合规顾问','业务上线评审负责人','项目交付质量审核员'];
const models=['opencode-go/gpt-6-luna','opencode-go/minimax-m4','opencode/muse-ember-1.1-free','opencode-go/deepseek-v4.1-flash','deepseek/desktop-model-with-a-long-provider-name','mistral/mistral-large-latest','grok-4.1'];
const familyModels=['gpt-6-luna','minimax-m4','muse-ember-1.1-free','deepseek-v4.1-flash','claude-sonnet-4.6','gemini-3-pro',
 'grok-4.1','hy4flash','qwen3.5-plus','kimi-k2.5','glm-5','llama-4-maverick','mistral-large-latest'];
const familyOrder=['gpt','minimax','muse','deepseek','claude','gemini','grok','hy','qwen','kimi','glm','llama','mistral'];
let allBrandFixture=false, navigationSequence=0;
let count=6,archive='waiting',nextFocus=false,updates=0,failRead=false,conflict=false;
const calls=[],errors=[],writes=[],folderOpens=[],streams=new Set(),results=[];
const profileAgent={id:'opencode',label:'OpenCode',enabled:true,availability:'ready',launch:{bin:'fixture',args:[],stdin:true,parser:'plain'},defaultModel:models[0],logo:'/logos/opencode.svg'};
function room(){
 const roles=Array.from({length:count},(_,i)=>({name:names[i],agentId:'opencode',model:allBrandFixture?familyModels[i%familyModels.length]:models[i%models.length],responsibility:'真实样例任务',prompt:'核对相关问题',reasoning:i===5?undefined:'high'}));
 const turns=roles.map((r,i)=>({id:'turn-'+i,runId:id,runTitle:'星系验收',role:'meeting',lane:r.name,speakerKind:'member',title:'独立评审 · '+r.name,description:'审核真实证据',round:1,agentId:'opencode',agentLabel:'OpenCode',model:r.model,
   reasoning:i===5?undefined:{mode:'fixed',level:i===0?'max':i===1?'medium':'high',label:i===0?'最高':i===1?'中':'高'},startedAt:at(i+1),
   ...(i===0&&!nextFocus?{status:'running',observedAt:at(30+updates),progress:'正在核对第 '+updates+' 项实测结果',...(conflict?{finishedAt:at(35)}:{})}:i===1&&!nextFocus||nextFocus&&i===count-1?{status:'running',progress:'CLI 子进程已启动。'}:i===3?{status:'running',queue:{queuedAt:at(15),reason:'model'}}:i===4?{status:'failed',finishedAt:at(28),error:'样例失败回执',canRetry:true}:i===5?{status:'completed',skipped:true,finishedAt:at(29)}:{status:'completed',finishedAt:at(25+i)})}));
 const hasReport=['archived','conditional','protected','missing','unavailable'].includes(archive);
 if(hasReport)for(const t of turns){t.status='completed';t.finishedAt=at(40);delete t.queue;delete t.canRetry;delete t.error;delete t.progress;}
 if(archive==='archiving')turns.push({id:'host-summary',runId:id,runTitle:'星系验收',role:'meeting',speakerKind:'host',lane:'主持人',agentId:'opencode',agentLabel:'OpenCode',model:'opencode-go/gpt-6.2-astra',reasoning:{mode:'fixed',level:'high',label:'高'},title:'汇总会议方案',round:1,description:'汇总',status:'running',startedAt:at(50),progress:'整理报告内容'});
 return {id,title:'协作星系 · 会议样例',agenda:'离线图书馆项目的部署、验收与人机协作。\n\n## 样例详细议题\n仅为真实界面的离线回归。',round:1,updatedAt:at(100+updates),status:hasReport?'complete':'running',host:{agentId:'opencode',model:'opencode-go/gpt-6.2-astra',reasoning:'high'},mode:'auto',roles,revision:1,turns,messages:[],workspaceRoot:'D:/fixture/library',report:hasReport?'# 已记录的测试方案\n\n可阅读交付文档。':undefined,reportOutcome:hasReport?(archive==='conditional'?'unresolved':'converged'):undefined,reportStale:false,focused:hasReport?{number:1,reviewers:roles.map(r=>r.name),warnings:[],investigations:[],phase:'delivered',outcome:archive==='conditional'?'unresolved':'converged',reviews:[],evidence:[],checks:[],openIssueIds:[],issues:[]}:undefined};
}
const publication={revision:1,round:1,outcome:'formal',reportSha256:'a'.repeat(64),publishedAt:at(101)};
function archiveView(){
  if(['waiting','archiving'].includes(archive))return {status:'pending',files:[]};
  const status=archive==='archived'?'ready':archive==='missing'?'error':archive;
  return {status,publication:{...publication,outcome:archive==='conditional'?'conditional':'formal'},directory:'D:/fixture/library/.workflow-orchestrator/meetings/'+id,
    files:[['plan','project-plan.html'],['review','review-report.html'],['spec','solution.md'],['handoff','handoff.json']].map(([kind,name])=>({kind,name,path:'D:/fixture/library/'+name,state:archive==='missing'&&kind==='review'?'missing':'saved'}))};
}
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const json=(x,status=200)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Connection':'close'}).end(JSON.stringify(x));
 if(req.method==='POST'&&u==='/api/meetings/'+id+'/archive/open-folder'){
  const chunks=[];for await(const chunk of req)chunks.push(chunk);folderOpens.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  return json({ok:true});
 }
 if(req.method!=='GET'){writes.push({method:req.method,path:u});return json({},405);}
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});res.write(':fixture\n\n');streams.add(res);res.once('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))calls.push(u);
 if(u==='/api/meetings/'+id)return failRead?json({},503):json(room());
 if(u==='/api/meetings/'+id+'/archive')return archive==='unavailable'?json({},503):json(archiveView());
 if(u==='/api/meetings/'+id+'/report')return res.writeHead(200,{'Content-Type':'text/markdown;charset=utf-8','Connection':'close'}).end(room().report??'');
 if(u==='/api/meetings')return json([room()]);
 if(u==='/api/agents')return json([profileAgent]);
 if(u==='/api/runtime')return json({runner:'real',workspace:'git',canPickDirectory:false});
 if(u==='/api/identity')return json({actor:'验收'});
 if(['/api/specs','/api/runs','/api/deliveries'].includes(u))return json(u==='/api/deliveries'?{items:[],total:0}:[]);
 if(u.startsWith('/api/'))return json({},404);
 const f=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),rel=path.relative(dist,f);
 if(rel.startsWith('..')||path.isAbsolute(rel))return json({},404);
 try{res.writeHead(200,{'Content-Type':({'.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.html':'text/html;charset=utf-8'})[path.extname(f)]||'application/octet-stream','Connection':'close'}).end(await readFile(f));}catch{return json({},404);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const cp=spawn(browser,['--headless=new','--disable-gpu','--disable-sync','--disable-background-networking','--disable-renderer-backgrounding','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--no-first-run','--disable-extensions','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(r=>{cp.once('exit',r);cp.once('error',r);});
let socket;
async function until(check,label){const end=Date.now()+14000;let err;do{try{const v=await check();if(v)return v;}catch(e){err=e;}await sleep(70);}while(Date.now()<end);throw Error(label+': '+(err?.message||'timeout'));}
try{
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'devtools'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(x=>x.type==='page'),'browser page');
 socket=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true});});
 let seq=0;const pending=new Map();socket.addEventListener('message',e=>{const x=JSON.parse(e.data);if(x.method==='Runtime.exceptionThrown')errors.push(x.params.exceptionDetails.exception?.description||x.params.exceptionDetails.text);if(pending.has(x.id)){const[r,j]=pending.get(x.id);pending.delete(x.id);x.error?j(Error(x.error.message)):r(x.result);}});
 const cmd=(method,params={})=>new Promise((r,j)=>{const n=++seq;pending.set(n,[r,j]);socket.send(JSON.stringify({id:n,method,params}));});
 const ev=async expression=>{const m=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(m.exceptionDetails)throw Error(m.exceptionDetails.exception?.description||m.exceptionDetails.text);return m.result.value;};
 const wait=(s,l)=>until(()=>ev(s),l);
 const shot=async name=>{await ev('document.fonts.ready.then(()=>true)');await sleep(180);await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));};
 const closeShot=async name=>{
   await ev('document.fonts.ready.then(()=>true)');await sleep(200);
   const clip=await ev('(()=>{const b=document.querySelector(".galaxy-stage").getBoundingClientRect();return {x:Math.max(0,b.left),y:Math.max(0,b.top),width:Math.floor(Math.min(innerWidth,b.right)-Math.max(0,b.left)),height:Math.floor(Math.min(innerHeight,b.bottom)-Math.max(0,b.top)),scale:2}})()');
   assert(clip.width>0&&clip.height>0);
   await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false})).data,'base64'));
 };
 const nav=async(w,h,n,kind='waiting',reduce=false)=>{
   // Dispose the previous real page before changing the fixture. Otherwise
   // chromium can report the old equal-sized roster during Page.navigate
   // or leave prior keep-alive/event-stream sockets occupying this origin.
   await cmd('Page.navigate',{url:'about:blank'});
   await wait('location.href==="about:blank"','previous fixture document disposed');
   for(const old of streams)old.end();
   count=n;archive=kind;nextFocus=false;updates=0;conflict=false;failRead=false;await cmd('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await cmd('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduce?'reduce':'no-preference'}]});await cmd('Page.navigate',{url:origin+'/meetings/'+id+'?tab=flow&fixture='+ ++navigationSequence});try{await wait(baseline?'!!document.querySelector(".meeting-galaxy")':'document.querySelectorAll(".galaxy-member").length==='+Math.min(n,6)+'&&!!document.querySelector(".galaxy-hub")','real meeting flow '+kind);}catch(error){console.error('Fixture navigation',kind,await ev('({url:location.href,text:document.body.innerText.slice(0,400),members:document.querySelectorAll(".galaxy-member").length})'),errors);throw error;}await sleep(500);};
 const metrics=()=>ev('('+(()=>{
  const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],r=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom};};
  const stage=q('.galaxy-stage'),map=q('.galaxy-map'),hub=q('.galaxy-hub'),ship=q('.galaxy-archive'),members=all('.galaxy-member'),rects=[hub,...members,...(stage.dataset.archivePosition==='side'?[ship]:[])].map(r),box=r(map);
  const overlap=rects.flatMap((a,i)=>rects.slice(i+1).flatMap((b,j)=>Math.min(a.right,b.right)-Math.max(a.x,b.x)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.y,b.y)>1?[[i,i+j+1]]:[]));
  const wires=all('.galaxy-wire').map(g=>({job:g.dataset.job,member:g.dataset.member,direction:g.dataset.direction,kind:g.dataset.kind,active:g.dataset.live==='true',pulse:!!g.querySelector('.galaxy-wire-pulse'),path:g.querySelector('.galaxy-wire-path').getAttribute('d')}));
  const svg=q('.galaxy-orbits'),matrix=svg?.getScreenCTM();
  const endpointErrors=matrix?all('.galaxy-wire').map(g=>{
    const p=g.querySelector('.galaxy-wire-path'),a=p.getPointAtLength(0).matrixTransform(matrix),b=p.getPointAtLength(p.getTotalLength()).matrixTransform(matrix);
    const person=members.find(m=>m.dataset.member===g.dataset.member).getBoundingClientRect(),central=hub.getBoundingClientRect();
    const [h,u]=[a,b];
    const d=Math.hypot((h.x-central.x-central.width/2)/(central.width/2),(h.y-central.y-central.height/2)/(central.height/2));
    const distance=Math.min(Math.abs(person.left-u.x),Math.abs(person.right-u.x),Math.abs(person.top-u.y),Math.abs(person.bottom-u.y));
    return {job:g.dataset.job,hub:Math.abs(d-1)*Math.min(central.width,central.height)/2,member:distance};
  }):[];
  const segments=matrix?all('.galaxy-wire,.galaxy-archive-wire').map(g=>{const p=g.querySelector('.galaxy-wire-path');return {member:g.dataset.member??'archive',a:p.getPointAtLength(0).matrixTransform(matrix),b:p.getPointAtLength(p.getTotalLength()).matrixTransform(matrix)};}):[];
  const bounds=[...members.map(m=>({id:m.dataset.member,...r(m)})),...(stage.dataset.archivePosition==='side'?[{id:'archive',...r(ship)}]:[])];
  const hits=(s,t)=>{let lo=0,hi=1;for(const axis of ['x','y']){const min=t[axis]+.5,max=(axis==='x'?t.right:t.bottom)-.5,delta=s.b[axis]-s.a[axis];if(Math.abs(delta)<1e-6){if(s.a[axis]<min||s.a[axis]>max)return false;continue;}const p=(min-s.a[axis])/delta,q=(max-s.a[axis])/delta;lo=Math.max(lo,Math.min(p,q));hi=Math.min(hi,Math.max(p,q));if(lo>hi)return false;}return true;};
  const cross=(s,t)=>{const v={x:s.b.x-s.a.x,y:s.b.y-s.a.y},w={x:t.b.x-t.a.x,y:t.b.y-t.a.y},d=v.x*w.y-v.y*w.x;if(Math.abs(d)<1e-6)return false;const p={x:t.a.x-s.a.x,y:t.a.y-s.a.y},a=(p.x*w.y-p.y*w.x)/d,b=(p.x*v.y-p.y*v.x)/d;return a>0&&a<1&&b>0&&b<1;};
  const obstruction=segments.flatMap(s=>bounds.filter(b=>b.id!==s.member&&hits(s,b)).map(b=>[s.member,b.id]));
  const intersections=segments.flatMap((s,i)=>segments.slice(i+1).filter(t=>cross(s,t)).map(t=>[s.member,t.member]));
  const clipping=members.flatMap(m=>all('.galaxy-member-identity strong,.galaxy-model,.galaxy-source .client-source-text').filter(e=>m.contains(e)&&e.scrollWidth>e.clientWidth+1).map(e=>e.textContent));
  const roles=[hub,...members].map(e=>{const surface=e===hub?hub:e.querySelector('.galaxy-member-select'),glass=getComputedStyle(surface),mark=e.querySelector('.meeting-role-mark'),water=e.querySelector('.galaxy-brand-badge'),box=water?.getBoundingClientRect(),parent=water?.parentElement.getBoundingClientRect(),style=water&&getComputedStyle(water);
   const text=[...e.querySelectorAll('.galaxy-member-identity strong,.galaxy-model,.galaxy-source,.galaxy-member-meta,.galaxy-hub-role,.galaxy-hub-model-row>strong,.galaxy-hub-progress')].filter(t=>!t.contains(water)).map(t=>t.getBoundingClientRect());
   const textOverlap=box?text.some(b=>Math.min(b.right,box.right)-Math.max(b.left,box.left)>.5&&Math.min(b.bottom,box.bottom)-Math.max(b.top,box.top)>.5):true;
   const facts=e.querySelector('.galaxy-member-model-row>.galaxy-model,.galaxy-hub-model-row>strong')?.getBoundingClientRect();
   return {role:mark?.dataset.memberRole,profession:e.dataset.meetingProfession,glass:glass.backgroundImage,shadow:glass.boxShadow,filter:glass.backdropFilter,palette:getComputedStyle(e).getPropertyValue('--galaxy-glass-rgb').trim(),opacity:style&&Number(style.opacity),pointer:style?.pointerEvents,position:style?.position,width:box?.width,height:box?.height,roleWidth:mark?.getBoundingClientRect().width,roleHeight:mark?.getBoundingClientRect().height,overlap:textOverlap,footerGap:facts&&box?box.left-facts.right:null,inset:box&&parent?{right:parent.right-box.right,bottom:parent.bottom-box.bottom,center:Math.abs((parent.top+parent.bottom-box.top-box.bottom)/2)}:null,source:water?.dataset.modelMark,family:water?.dataset.modelFamily,variant:water?.dataset.modelVariant,img:!!water?.querySelector('img')};});
  return {roles,archiveText:ship.innerText,download:!!ship.querySelector('a[download],a[href*="/report"],.lucide-download'),folder:!!ship.querySelector('.galaxy-archive-folder'),mode:stage.dataset.mode,archivePos:stage.dataset.archivePosition,archiveState:ship.dataset.archiveState,archiveWire:q('.galaxy-archive-wire')?.dataset.archiveLink,archiveAnimated:q('.galaxy-archive-wire')?.dataset.live==='true',archiveArrows:!!q('.galaxy-archive-wire .galaxy-wire-path[marker-end]'),docOverflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),members:members.map(m=>m.dataset.member),num:members.length,overlap,clipping,box,rects,endpointErrors,obstruction,intersections,arrows:all('.galaxy-orbits marker,.galaxy-orbits [marker-end]').length,title:q('.galaxy-title h3').textContent,preview:!!q('.galaxy-agenda .meeting-agenda-preview'),archiveTitle:q('.galaxy-archive-title strong').textContent,roleNames:members.map(x=>x.querySelector('.galaxy-member-identity strong').textContent),
   allInside:rects.every(a=>a.x>=box.x-.7&&a.right<=box.right+.7&&a.y>=box.y-.7&&a.bottom<=box.bottom+.7),viewportVisible:members.filter(m=>r(m).y>=0&&r(m).bottom<=innerHeight+1).length,wires,historyClosed:!q('.galaxy-history').open&&!q('.galaxy-history .monitor-timeline'),legacy:all('.relay-contacts,.relay-queue,.relay-board,.relay-docs,.galaxy-inspector,.galaxy-follow,.galaxy-legend,.galaxy-member-open').length,pulseStyle:all('.galaxy-wire-pulse').map(p=>getComputedStyle(p).animationName),focus:q('.meeting-galaxy').dataset.activeMember,page:q('.meeting-galaxy').dataset.page};
 }).toString()+')()');
 await cmd('Page.enable');await cmd('Runtime.enable');await cmd('Performance.enable');await cmd('Page.addScriptToEvaluateOnNewDocument',{source:'window.orchestratorDesktop={isDesktop:true,windowChrome:"windows-overlay"};'});
 if(baseline){await nav(1280,800,6);await shot('before-1280');}
 else{
  for(const [w,h,n] of [[1920,1080,6],[1280,800,6],[900,860,6],[390,844,6],[1280,800,1],[1280,800,3],[1280,800,12],[1280,800,24],[390,844,24],[1280,800,0]]){
   await nav(w,h,n);
   const m=await metrics();results.push({w,h,n,...m});assert.equal(m.docOverflow,0);assert.equal(m.num,Math.min(n,6));assert.equal(new Set(m.members).size,m.num);assert.deepEqual(m.overlap,[]);assert.deepEqual(m.clipping,[]);assert.equal(m.legacy,0);assert(m.historyClosed);assert.equal(m.arrows,0);assert.equal(m.title,'协作星系 · 会议样例');assert(!m.preview);assert.equal(m.archiveTitle,'归档');assert(!m.download);assert(!m.folder);
   assert.deepEqual(m.roles.map(x=>x.role),['host',...['architecture','product','operations','risk','verification','general'].slice(0,Math.min(n,6))]);assert(m.roles.every(x=>x.role===x.profession&&x.opacity>=.84&&x.opacity<=.91&&x.pointer==='none'&&x.position==='relative'&&Math.abs(x.inset.right)<.75&&x.inset.center<.8&&Math.abs(x.width-26)<.2&&Math.abs(x.height-26)<.2&&Math.abs(x.roleWidth-34)<.2&&Math.abs(x.roleHeight-34)<.2&&x.width<x.roleWidth&&x.height<x.roleHeight&&x.footerGap>=5.5&&!x.overlap));
   assert.deepEqual(m.obstruction,[]);assert.deepEqual(m.intersections,[]);assert(m.roleNames.every((name,i)=>name===names[i]));assert(m.roles.every(x=>x.glass.includes('radial-gradient')&&x.shadow.includes('inset')&&x.filter==='none'),'layered static glass without expensive moving blur');
   if(n>=6){assert(new Set(m.roles.map(x=>x.palette)).size>=5,'actual model families have distinct soft glass colours');assert.equal(m.roles[6].palette,'117 135 156','Mistral stays on neutral non-brand glass');}
   if(m.mode==='orbit')assert(m.allInside);assert(m.roles.every(x=>x.variant==='watermark'));if(n>=6)assert.deepEqual(m.roles[6],{...m.roles[6],family:'mistral',source:'local-identifier',img:false});if(n===6&&w>=1280)assert.equal(m.viewportVisible,6,'all six fully visible without scrolling '+JSON.stringify(m.rects));
   assert.equal(m.archiveState,'waiting');assert(!m.archiveAnimated&&!m.archiveArrows);
   if(m.mode==='orbit'){assert.equal(m.wires.length,m.num);assert(m.wires.every(x=>/^M[\d. -]+ L[\d. -]+$/.test(x.path)));}if(n>=6&&m.mode==='orbit'){
    assert(m.endpointErrors.every(x=>x.hub<9&&x.member<9),'wire attaches to measured actual node boundaries '+JSON.stringify(m.endpointErrors));
    assert(m.wires.some(x=>x.job==='turn-0'&&x.direction==='return'&&x.active&&x.kind==='progress'));
    assert(m.wires.some(x=>x.job==='turn-1'&&x.direction==='dispatch'&&x.active));
    assert(!m.wires.some(x=>x.job==='turn-1'&&x.direction==='return'));
    assert(!m.wires.some(x=>['turn-3','turn-5'].includes(x.job)));
    assert(m.wires.some(x=>x.job==='turn-2'&&x.kind==='result'&&!x.active));
    assert(m.wires.some(x=>x.job==='turn-4'&&x.kind==='failure'&&!x.active));
    assert.equal(new Set(m.wires.map(x=>x.member)).size,m.wires.length);assert.equal(m.wires.filter(x=>x.kind==='idle'&&!x.active).length,2);
   }
   if(n===6||n===24)await shot('galaxy-'+w+'-'+n);if(n===6&&w===1280)await closeShot('meeting-card-detail');
   if(n>6){await ev('document.querySelector(".galaxy-stage").focus()');for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
    await wait('document.querySelector(".meeting-galaxy").dataset.page==="'+(Math.ceil(n/6))+'"&&document.querySelector(".galaxy-member[data-selected=true]")?.dataset.member==='+JSON.stringify('role:'+names[n-1])+'','keyboard reaches exact last person');
    assert(await ev('document.querySelector(".meeting-galaxy").dataset.follow==="false"'));
    if(n===12)await wait('!!document.querySelector(".galaxy-member .model-mark[data-model-family=grok][data-model-variant=watermark] img")?.naturalWidth','real Grok watermark across roster page');
    await ev('document.querySelector(".galaxy-stage").focus()');for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'Home',code:'Home',windowsVirtualKeyCode:36});
    await wait('document.querySelector(".meeting-galaxy").dataset.page==="1"&&document.querySelector(".meeting-galaxy").dataset.follow==="true"','naturally selecting the actual active member resumes follow');
   }
  }
  // Real composed surface moves on confirmed active calls only, the measured
  // outer anchor rect never moves and settled/waiting cards stay motionless.
  await nav(1280,800,6);
  const motion=()=>ev('Array.from(document.querySelectorAll(".galaxy-member"),m=>{const b=m.getBoundingClientRect(),s=getComputedStyle(m.querySelector(".galaxy-member-select"));return {id:m.dataset.member,active:m.dataset.active==="true",state:m.dataset.state,animation:s.animationName,transform:s.transform,rect:[b.x,b.y,b.width,b.height]}})');
  const a=await motion();await sleep(420);const b=await motion();
  assert(a.some((x,i)=>x.active&&x.animation==='galaxy-float'&&x.transform!==b[i].transform));
  assert(a.every((x,i)=>JSON.stringify(x.rect)===JSON.stringify(b[i].rect)));
  assert(a.filter(x=>!x.active).every(x=>x.animation==='none'&&x.transform==='none'));
  await ev('document.querySelector(".galaxy-agenda summary").click()');await wait('document.querySelector(".galaxy-agenda .meeting-agenda-body")?.textContent.includes("样例详细议题")','topic is only opened at request');
  await ev('document.querySelector(".galaxy-agenda summary").click()');await wait('!document.querySelector(".galaxy-agenda .meeting-agenda-body")','topic closes completely');
  await ev('document.querySelector(".galaxy-retry-disclosure summary").click()');await wait('!!document.querySelector(".galaxy-retry-disclosure[open] button[aria-label^=重试]")&&!!document.querySelector(".galaxy-retry-disclosure[open] button[aria-label^=跳过]")','failed receipt real actions preserved on node');
  await ev('document.querySelector(".galaxy-retry-disclosure summary").click()');
  await nav(1280,800,6,'archiving');let m=await metrics();assert.equal(m.archiveState,'archiving');assert(m.archiveAnimated&&!m.archiveArrows);await shot('archive-archiving');
  await nav(1280,800,6,'archived',true);await wait('document.querySelector(".galaxy-archive")?.dataset.archiveState==="archived"','verified complete archive');m=await metrics();assert.equal(m.archiveState,'archived');assert(!m.archiveAnimated&&!m.archiveArrows);assert(m.pulseStyle.every(x=>x==='none'));assert((await motion()).every(x=>x.animation==='none'&&x.transform==='none'));assert(m.folder&&m.archiveText.includes('已保存本地')&&!m.download);await shot('archive-complete');
  await ev('document.querySelector(".galaxy-archive-folder").click()');
  await until(()=>folderOpens.length===1,'explicit verified directory action');
  assert.deepEqual(folderOpens[0],{reportSha256:publication.reportSha256,revision:1,round:1});
  for(const [kind,label,folder] of [['conditional','有条件版已保存',true],['protected','正式旧版已保留',true],['missing','本地归档不完整',false],['unavailable','保存状态未核实',false]]){
   await nav(1280,800,6,kind);
   try{await wait('document.querySelector(".galaxy-archive-title small")?.textContent==='+JSON.stringify(label),'publication evidence '+kind);}catch(err){console.error('Archive fixture diagnosis',kind,await ev('document.querySelector(".galaxy-archive")?.innerText'),calls.slice(-12),errors);throw err;}
   const state=await metrics();assert.equal(state.archiveState,'partial');assert.equal(state.folder,folder);assert(!state.download);
   if(kind==='missing')assert(state.archiveText.includes('文件未保存'));
   if(!folder)assert(!await ev('document.querySelector(".galaxy-context")?.textContent.includes("已落盘")'));
   if(kind==='protected')assert(state.archiveText.includes('上版已保存'));
   if(kind==='unavailable')assert(state.archiveText.includes('未核实保存')&&!state.archiveText.includes('已保存本地'));
   await shot('archive-'+kind);
  }
  await nav(1280,800,6);
  await ev('document.querySelector(".galaxy-history>summary").focus()');
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await wait('document.querySelector(".galaxy-history").open&&!!document.querySelector(".galaxy-history .monitor-timeline")','native keyboard opens real timeline');
  await ev('document.querySelector(".galaxy-history>summary").click()');assert(await ev('!document.querySelector(".galaxy-history").open'));
  await ev('document.querySelector(".galaxy-member-select").click()');await wait('location.search.includes("tab=discussion")','actual member record action');
  await nav(1280,800,6);
  await ev('document.querySelector("[data-archive-entry=reports]").click()');await wait('location.search.includes("tab=review")||!!document.querySelector("[data-review-summary]")','actual review navigation');
  await nav(1280,800,6,'archived');
  await ev('document.querySelector("[data-archive-entry=files]").click()');await wait('location.pathname.includes("documents")||document.body.innerText.includes("项目计划书")','actual plan navigation');
  await nav(1280,800,24);
  // The original backend record remains intact; inconsistent status and stale
  // snapshots are explicitly uncertain rather than claiming a live call.
  conflict=true;updates++;
  for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type:'meeting.updated'}})+'\n\n');
  await wait('document.querySelector(".galaxy-member[data-member=\\\"role:离线部署架构师\\\"]")?.textContent.includes("状态待同步")','finished running contradiction is uncertain');
  assert(await ev('!document.querySelector(".galaxy-wire[data-job=turn-0][data-live=true]")'));
  failRead=true;updates++;
  for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type:'meeting.updated'}})+'\n\n');
  await wait('!!document.querySelector("[data-meeting-monitor-state=stale]")','read failure retains explicitly stale record');
  assert(await ev('!document.querySelector(".galaxy-wire[data-live=true]")&&document.querySelector(".galaxy-member[data-member=\\\"role:可视化编排产品负责人\\\"]")?.textContent.includes("状态待同步")'));
  await ev('document.querySelector(".galaxy-history>summary").click()');
  await wait('!!document.querySelector(".galaxy-history .monitor-timeline")','stale history remains available');
  await ev('document.querySelector(".galaxy-history .monitor-view-switch button:last-child")?.click()');
  await wait('document.querySelector(".galaxy-history .monitor-timeline")?.textContent.includes("状态待同步")','timeline shares uncertain state without inventing result');
  await nav(1280,800,24);
  // Fresh real activity on a different roster page never steals manual focus.
  await ev('document.querySelector(".galaxy-stage").focus()');for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  const pinned=await ev('document.querySelector(".meeting-galaxy").dataset.activeMember');
  nextFocus=true;updates++;
  for(const stream of streams)stream.write('data: '+JSON.stringify({runId:id,raw:{type:'meeting.updated'}})+'\n\n');
  await wait('document.querySelector(".galaxy-context").textContent.includes("1 项调用进行中")','actual new activity refresh');
  assert.equal(await ev('document.querySelector(".meeting-galaxy").dataset.activeMember'),pinned);
  await ev('document.querySelector(".galaxy-stage").focus()');for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key:'End',code:'End',windowsVirtualKeyCode:35});
  await wait('document.querySelector(".meeting-galaxy").dataset.page==="4"&&document.querySelector(".meeting-galaxy").dataset.follow==="true"&&document.querySelector(".galaxy-member[data-selected=true]").dataset.member==="role:项目交付质量审核员"','selecting new actual active member resumes following');
  await nav(1280,800,24);
  const styleBefore=(await cmd('Performance.getMetrics')).metrics;
  await ev('(()=>{window.__galaxyFrames=[];window.__galaxyStop=false;let prev=performance.now();const step=t=>{window.__galaxyFrames.push(t-prev);prev=t;if(!window.__galaxyStop)requestAnimationFrame(step)};requestAnimationFrame(step);return true})()');
  for(let i=0;i<24;i++){await ev('document.querySelector(".galaxy-stage").focus()');const key=i%6===0?'End':i%6===1?'Home':i%2?'ArrowRight':'ArrowLeft';for(const type of ['keyDown','keyUp'])await cmd('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:({End:35,Home:36,ArrowRight:39,ArrowLeft:37})[key]});await sleep(30);}
  await sleep(350);const frames=await ev('window.__galaxyStop=true;window.__galaxyFrames.slice(1)');const styleAfter=(await cmd('Performance.getMetrics')).metrics;
  const percentile=(v,p)=>[...v].sort((a,b)=>a-b)[Math.ceil(v.length*p)-1]??0;
  const perf={mode:'headless Chromium, GPU disabled',frames:frames.length,p95:percentile(frames,.95),p99:percentile(frames,.99),over50:frames.filter(x=>x>50).length,counts:Object.fromEntries(['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration','TaskDuration'].map(k=>[k,styleAfter.find(x=>x.name===k).value-styleBefore.find(x=>x.name===k).value]))};
  await writeFile(path.join(out,'performance.json'),JSON.stringify(perf,null,2));console.log('actual 24-role navigation',JSON.stringify(perf));
  // Every recorded model family is rendered by the real business component,
  // not an artificial icon-only layout. At each page validate the original
  // optical mark, the dedicated metadata bay and exact role/model identity.
  allBrandFixture=true;await nav(1280,800,13);
  const allBrands=[];
  for(let page=0;page<3;page++){
   const n=Math.min(6,13-page*6);
   await wait('document.querySelectorAll(".galaxy-member").length==='+n+'&&document.querySelector(".meeting-galaxy").dataset.page==="'+(page+1)+'"','real model catalog page');
   await wait('Array.from(document.querySelectorAll(".galaxy-brand-badge img")).every(e=>e.complete&&e.naturalWidth>0)','original model resources loaded');
   const rows=await metrics();const optics=await ev(opticsExpression('.galaxy-member .galaxy-brand-badge'));
   assertModelMarkOptics(optics);
   const members=rows.roles.slice(1);assert.deepEqual(rows.clipping,[],'actual long role and model names fit the brand row');assert.deepEqual(rows.overlap,[]);
   assert.deepEqual(members.map(x=>x.family),familyOrder.slice(page*6,page*6+n));
   assert(members.every(x=>Math.abs(x.width-26)<.2&&Math.abs(x.height-26)<.2&&Math.abs(x.roleWidth-34)<.2&&Math.abs(x.roleHeight-34)<.2&&x.width<x.roleWidth&&x.height<x.roleHeight&&x.footerGap>=5.5&&!x.overlap&&Math.abs(x.inset.right)<.75));
   for(let i=0;i<n;i++)assert.equal(Boolean(optics[i].source),members[i].family!=='mistral','no unauthorized decorative artwork');
   assert(rows.roles.every(x=>x.glass.includes('radial-gradient')&&x.filter==='none'));
   allBrands.push(...optics);
   await shot('all-brands-page-'+(page+1));await closeShot('all-brands-close-'+(page+1));
   if(page<2){await ev('document.querySelector(".galaxy-pages button:last-child").click()');await sleep(320);}
  }
  assert.equal(allBrands.length,13);
  const known=allBrands.filter(x=>x.source),px=known.map(x=>x.maxInk*x.innerW);
  assert(Math.max(...px)-Math.min(...px)<1.1&&Math.min(...px)>17&&Math.max(...px)<19.5,'equal secondary visible ink size in actual business badges');
  await writeFile(path.join(out,'all-brand-optics.json'),JSON.stringify({marks:allBrands,minVisibleInkPx:Math.min(...px),maxVisibleInkPx:Math.max(...px)},null,2));
  allBrandFixture=false;

 }
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);await writeFile(path.join(out,'measurements.json'),JSON.stringify({results,errors,writes,folderOpens},null,2));console.log(results.map(x=>({w:x.w,n:x.n,mode:x.mode,visible:x.viewportVisible,paths:x.wires.length,archive:x.archivePos})));
}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1500)]);if(cp.exitCode===null)cp.kill();server.closeAllConnections();server.close();
 const p=await realpath(profile);if(path.dirname(p)===temp&&path.basename(p).startsWith('meeting-galaxy-'))await rm(p,{recursive:true,force:true,maxRetries:4,retryDelay:150});
}
