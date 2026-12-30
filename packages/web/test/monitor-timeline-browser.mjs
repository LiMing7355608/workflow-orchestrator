// Real run and meeting history routes, deterministic local six-member receipts, no session data.
// Usage: node packages/web/test/monitor-timeline-browser.mjs <web-dist> <evidence-folder> [baseline]
// CHROMIUM_PATH can override Edge on Windows or Chromium on Linux. No app backend is started.
import assert from 'node:assert/strict';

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
const work = await realpath(os.tmpdir()), profile = await mkdtemp(path.join(work,'workflow-small-timeline-'));
const base = Date.UTC(2026,11,28,8), frozen = base + (149*60+50)*1000;
const iso = minutes => new Date(base + minutes*60000).toISOString();
const specs = [
 ['codex','Codex CLI','gpt-6.2-sol','拆解并确认试运行范围',25,28],
 ['opencode','OpenCode','opencode-go/claude-haiku-5-5','建立试运行范围、接口草案与争议台账',74,84],
 ['opencode','OpenCode','opencode-go/deepseek-v4.1-flash','验证固定种子、时间边界和库存状态候选规则',139,null],
 ['opencode','OpenCode','opencode-go/glm-5.3-flash','实现册件级借还、馆员管理与统计试运行 API',84,138],
 ['opencode','OpenCode','opencode-go/kimi-k3.2-flash','实现馆员界面与驾驶舱交互原型',84,130],
 ['opencode','OpenCode','opencode-go/minimax-m3.1-flash','独立复验原型主路径',29,33]
];
const id='timeline-fixture', meetingId='meeting-timeline-fixture', at=iso(150);
const agentProfile=(agentId,label)=>({id:agentId,label,enabled:true,availability:'ready',launch:{bin:'fixture',args:[],parser:'plain',stdin:true}});
const profiles=[agentProfile('codex','Codex CLI'),agentProfile('opencode','OpenCode')];
const nodes=specs.map(([agentId,agent,model,title,start,finish],i)=>({
  id:'task-'+i,type:'implement',agent,agentId,description:'离线测试轨迹',title, status:finish===null?'running':'completed',
  startedAt:iso(start),...(finish!==null?{finishedAt:iso(finish)}:{}),
  executionModel:{model,reasoning:{mode:'fixed',level:'high',label:'高'}},dependsOn:[],files:[],attempts:1
}));
const run={id,title:'Smart Library OS · 试运行',workspaceRoot:'',summary:'',goal:'离线验收',specVersion:'v1',updatedAt:at,stage:'execute',status:'running',progress:83,nodeCount:6,supervisorEnabled:true,edges:[],nodes,meetingTeam:[],nodeConversations:{},conversation:[],events:[],coordinator:{agentId:'codex',agentLabel:'Codex CLI',model:specs[0][2]}};
const intervals=nodes.map((n,i)=>({id:'call-'+i,nodeId:n.id,runId:id,runTitle:run.title,agentId:n.agentId,agentLabel:n.agent,model:n.executionModel.model,reasoning:n.executionModel.reasoning,title:n.title,description:'',role:'implement',status:n.status,startedAt:n.startedAt,finishedAt:n.finishedAt,observedAt:n.finishedAt??at}));
const roles=['需求与交付工程师','接口兼容性审查员','数据治理与迁移负责人','智慧图书馆服务原型负责人','实现与交互工程师'].map((name,i)=>({name,agentId:specs[i+1][0],model:specs[i+1][2],responsibility:'离线核对',prompt:'核对相关问题',reasoning:'high'}));
const turns=intervals.map((c,i)=>({...c,id:'turn-'+i,runId:meetingId,runTitle:'离线验收会议',role:'meeting',lane:i?roles[i-1].name:'主持人',speakerKind:i?'member':'host',round:1,nodeId:undefined}));
const room={id:meetingId,title:'离线验收会议',agenda:'项目验收',round:1,updatedAt:at,status:'running',host:{agentId:'codex',model:specs[0][2],reasoning:'high'},mode:'auto',roles,revision:1,turns,messages:[],workspaceRoot:'D:/fixture'};
const requests=[],problems=[],external=[],sizes=[],streams=new Set();
const host=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,code=200)=>res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(v));
 requests.push({method:req.method,path:u});
 if(req.method!=='GET')return send({},405);
 if(u==='/api/runs/'+id)return send(run);
 if(u==='/api/runs')return send([run]);
 if(u==='/api/agents/activity')return send({mode:'mock',active:1,intervals});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:1,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u==='/api/meetings/'+meetingId)return send(room);
 if(u==='/api/meetings/'+meetingId+'/archive')return send({status:'pending',files:[]});
 if(u==='/api/meetings')return send([room]);
 if(u==='/api/agents')return send(profiles);
 if(u==='/api/runtime')return send({runner:'mock',workspace:'temp',canPickDirectory:false});
 if(u==='/api/identity')return send({actor:'验收'});
 if(u==='/api/specs')return send([]);
 if(u==='/api/deliveries')return send({items:[],total:0});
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

 const wait=async (test,label)=>until(()=>evaluate(test),label);
 const enter=async()=>{await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});};
 const evalFn=fn=>evaluate('('+fn.toString()+')()');
 const shot=async(name,selector)=>{
  await evaluate('document.fonts.ready.then(()=>true)');await sleep(140);
  await evaluate('document.querySelector('+JSON.stringify(selector)+').scrollIntoView({block:"center",behavior:"instant"})');
  await sleep(180);
  await writeFile(path.join(output,name+'-viewport.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));
  const clip=await evaluate('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:Math.max(0,Math.floor(r.left)),y:Math.max(0,Math.floor(r.top)),width:Math.floor(Math.min(r.right,innerWidth)-Math.max(0,r.left)),height:Math.floor(Math.min(r.bottom,innerHeight)-Math.max(0,r.top)),scale:1};})()');
  assert(clip.width>30&&clip.height>30);await writeFile(path.join(output,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false})).data,'base64'));
 };
 await cmd('Network.enable');await cmd('Page.enable');await cmd('Runtime.enable');
 socket.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method==='Network.requestWillBeSent'){const u=m.params.request.url;if(/^https?:/.test(u)&&!u.startsWith(origin+'/'))external.push(u);}});
 await cmd('Emulation.setTimezoneOverride',{timezoneId:'Asia/Shanghai'});
 await cmd('Page.addScriptToEvaluateOnNewDocument',{source:'Date.now=()=>'+frozen});
 for(const kind of ['run','meeting'])for(const width of [1440,900,390]){
  await cmd('Page.navigate',{url:'about:blank'});await wait('location.href==="about:blank"','fresh page');
  await cmd('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
  await cmd('Page.navigate',{url:origin+(kind==='run'?'/runs/'+id+'?view=monitor':'/meetings/'+meetingId+'?tab=flow')});
  await wait('!!document.querySelector("details.monitor-history>summary")','real history entry '+kind);
  assert.equal(await evaluate('document.querySelector("details.monitor-history").open'),false,'closed by default');
  await evaluate('document.querySelector("details.monitor-history>summary").focus()');await enter();
  await wait('document.querySelector("details.monitor-history").open&&!!document.querySelector(".monitor-timeline select[aria-label=时间图谱范围]")','history opens with Enter');
  await evaluate('(()=>{const el=document.querySelector(".monitor-timeline select[aria-label=时间图谱范围]");el.value="all";el.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await wait('document.querySelectorAll(".monitor-chart-row:not(.monitor-time-scale)").length===6 && document.querySelectorAll(".monitor-span").length===6','six members / receipts');
  await evaluate('document.querySelector(".monitor-timeline").scrollIntoView({block:"center",behavior:"instant"})');
  await sleep(220);
  const m=await evalFn(()=>{
    const all=s=>[...document.querySelectorAll(s)],q=s=>document.querySelector(s),box=e=>e.getBoundingClientRect();
    const rows=all('.monitor-chart-row:not(.monitor-time-scale)'),spans=all('.monitor-span'),chart=q('.monitor-chart'),scroll=q('.monitor-chart-scroll');
    const dates=all('.monitor-time-scale time').map(t=>Date.parse(t.dateTime));const from=Math.min(...dates),to=Math.max(...dates);
    const marks=spans.map(b=>{const row=b.closest('.monitor-track-row'),track=box(row),ink=box(b.firstElementChild),hit=box(b);return {label:b.getAttribute('aria-label'),state:b.dataset.state,trackWidth:track.width,hit:hit.width,height:hit.height,inkWidth:ink.width,inkHeight:ink.height,fromTime:Math.round(from+(ink.left-track.left)/track.width*(to-from)),toTime:Math.round(from+(ink.right-track.left)/track.width*(to-from))};});
    return {rows:rows.length,rowHeights:rows.map(r=>box(r).height),chartHeight:box(chart).height,rail:box(q('.monitor-lane-label')).width,marks,summary:q('.monitor-timeline-summary').innerText,axis:[from,to],viewport:innerWidth,bodyWidth:document.documentElement.scrollWidth,chartScroll:scroll.scrollWidth-scroll.clientWidth,hasClock:!!q('.monitor-now-line')};
  });m.kind=kind;sizes.push(m);
  if(width===1440)await shot(kind+'-six-lanes','.monitor-timeline');
  assert.equal(m.rows,6);assert(m.marks.every(x=>x.hit>=23.9&&x.height>=24));
  assert(m.summary.includes('1 个调用进行中')&&m.summary.includes('5 个调用已返回'),m.summary);
  if(baseline)continue;
  assert(m.rowHeights.every(x=>x<=40)&&m.rail<=144.5&&m.chartHeight<=264,'compact geometry '+JSON.stringify([m.rowHeights,m.rail,m.chartHeight]));
  assert(m.marks.every(x=>x.inkHeight<=18),'light ink with full-height hitboxes');
  assert(m.bodyWidth<=width+1&&m.chartScroll<=1,'no horizontal page or chart scroll at 1×');
  for(const mark of m.marks){
    const row=specs.find(r=>mark.label.includes(r[3]));assert(row,mark.label);
    const t=[new Date(iso(row[4])).valueOf(),row[5]===null?frozen:new Date(iso(row[5])).valueOf()];
    const tolerance=(m.axis[1]-m.axis[0])/mark.trackWidth*1.1;
    assert(Math.abs(mark.fromTime-t[0])<tolerance&&Math.abs(mark.toTime-t[1])<tolerance,'timing within one painted pixel');
  }
  // Use a real mouse event on the 24px target of the shortest receipt.
  const target=await evalFn(()=>{const b=[...document.querySelectorAll('.monitor-span')].sort((a,b)=>a.getBoundingClientRect().width-b.getBoundingClientRect().width)[0];b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});
  await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',...target});
  await wait('document.querySelector(".monitor-tooltip")?.innerText.includes("开始")','hover exposes precise receipt');
  await cmd('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await evaluate('document.querySelector("button.monitor-lane-label").focus()');await enter();
  await wait('!!document.querySelector(".monitor-lane-inspector")','keyboard opens full member identity');
  const detail=await evaluate('document.querySelector(".monitor-lane-inspector").innerText');
  assert(detail.includes('模型 ID：')&&detail.includes('客户端：')&&detail.includes('思考：高'),detail);
  await enter();await wait('!document.querySelector(".monitor-lane-inspector")','close details');
  await evaluate('document.querySelector(".monitor-span").focus()');await enter();
  if(kind==='run'&&!baseline){
    await wait('document.querySelector("[data-flow-dialogue] [data-pm-view=call]")?.getAttribute("aria-pressed")==="true"','keyboard opens the real run receipt directly');
    assert.equal(await evaluate('!!document.querySelector(".monitor-span-selection")'),false);
    await evaluate('document.querySelector("button[aria-label=关闭编排器对话]").click()');
  }else{
  await wait('!!document.querySelector(".monitor-span-selection button")','keyboard opens event receipt');
  const sel=await evaluate('document.querySelector(".monitor-span-selection").innerText');
  assert(sel.includes('开始')&&sel.includes('查看调用日志'),sel);
  }
  await evaluate('document.querySelector("button[aria-label=放大时间轴]").click()');
  await wait('document.querySelector(".monitor-chart-scroll").scrollWidth>document.querySelector(".monitor-chart-scroll").clientWidth','zoom pans only chart');
  await evaluate('document.querySelector("button[aria-label=定位最新时间]").click()');
  await wait('document.querySelector(".monitor-chart-scroll").scrollLeft>0','pan latest');
  await evaluate('[...document.querySelectorAll(".monitor-view-switch button")].find(b=>b.textContent.includes("列表")).click()');
  await wait('document.querySelectorAll(".monitor-event").length===6&&!document.querySelector(".monitor-chart")','accessible six-event list');
  await evaluate('document.querySelector("details.monitor-history>summary").click()');await wait('!document.querySelector("details.monitor-history").open','native disclosure closes');
  await evaluate('document.querySelector("details.monitor-history>summary").click()');
  await wait('!!document.querySelector(".monitor-event")','list stays available on reopen');
  await evaluate('document.querySelector(".monitor-event").click()');
  if(kind!=='run'||baseline) await evaluate('document.querySelector(".monitor-span-selection button").click()');
  await wait(kind==='run'?'document.querySelector("[data-flow-dialogue] [data-pm-view=call]")?.getAttribute("aria-pressed")==="true"':'!!document.querySelector("[data-chat-panel]:not([hidden])")&&new URL(location.href).searchParams.get("tab")==="discussion"','opens the real '+kind+' receipt destination');

 }
 assert.deepEqual(problems,[]);assert.deepEqual(external,[]);assert.equal(requests.filter(x=>x.method!=='GET').length,0);
 await writeFile(path.join(output,'measurements.json'),JSON.stringify({mode:baseline?'before':'after',sizes,problems,external,nonGet:0},null,2));console.log(JSON.stringify(sizes.map(({kind,viewport,chartHeight,rail,rowHeights})=>({kind,viewport,chartHeight,rail,rowHeights}))));

}finally{
 if(socket?.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify({id:1e7,method:'Browser.close'}));}catch{}}
 socket?.close();await Promise.race([dead,sleep(1200)]);if(cp.exitCode===null)cp.kill();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===work&&path.basename(resolved).startsWith('workflow-small-timeline-'))await rm(resolved,{force:true,recursive:true,maxRetries:4,retryDelay:150});
}
