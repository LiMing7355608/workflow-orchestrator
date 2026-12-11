
import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm, realpath, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const exe = process.argv[2];

const temp = await mkdtemp(join(tmpdir(), 'workflow-ui-check-'));
const profile = join(temp, 'profile');
const data = join(temp, 'data');
const project = join(temp, 'mock-project');
await Promise.all([mkdir(profile), mkdir(data), mkdir(project)]);

const graphId='run-desktop-design-fixture';
const at=new Date().toISOString();
const shapes=[
 ['core','实现核心状态与动作',[]],['render','实现只读渲染层',[]],
 ['assemble','组装入口与交互',['core','render']],['tests','实现浏览器验收',['core','render']],
 ['review','审查验收结果',['assemble','tests']],['approve','人工验收与发布',['review']],
];
const nodes=Object.fromEntries(shapes.map(([id,title,dependsOn])=>[id,{id,title,dependsOn,description:'桌面视觉回放夹具',type:id==='review'?'review':id==='approve'?'approval':'implement',agentId:id==='review'?'dsh-acp':'claude',attempts:1,maxAttempts:2,files:[]}]));
await writeFile(join(data,'events.jsonl'),[
 {type:'run.created',at,runId:graphId,run:{id:graphId,title:'桌面视觉验收 · 并行任务与汇流',summary:'',goal:'验证并行走线、单向箭头和依赖汇流',specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:Object.keys(nodes),nodes}},
 ...Object.keys(nodes).map(nodeId=>({type:'node.completed',at,runId:graphId,nodeId})),
 {type:'run.completed',at,runId:graphId},
].map(event=>JSON.stringify(event)+'\n').join(''));

const e = spawn(exe, ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], {
  cwd: dirname(exe), windowsHide: true, stdio: 'ignore',
  env: {...process.env, AGENT_DATA_DIR:data, AGENT_TARGET_DIR:project, AGENT_RUNNER:'mock', AGENT_WORKSPACE:'temp'}
});
let ws; let browserServer;
const until = async (op, label, timeout = 18000) => {
  const deadline = Date.now() + timeout; let err;
  do { try { const value = await op(); if(value) return value; } catch (nested) {err=nested;} await sleep(125); }
  while(Date.now() < deadline);
  throw Error(label + (err ? ': '+err.message : ''));
};
try {
  const running = await until(async () => JSON.parse(await readFile(join(data,'running.json'),'utf8')), 'desktop backend did not start');
  browserServer = running.pid;
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const base = running.url;
  const debug = await until(async () => (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\s+/)[0], 'desktop DevTools did not start');
  assert.match(debug, /^\d+$/);
  const tabs = await until(async () => (await (await fetch('http://127.0.0.1:'+debug+'/json/list')).json()).find(x=>x.type==='page'&&x.url.startsWith(base)), 'window did not open');
  ws = new WebSocket(tabs.webSocketDebuggerUrl);
  await new Promise((ok, bad) => {ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',bad,{once:true});});
  let id=0; const tasks=new Map(); const errors=[];
  ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.id&&tasks.has(msg.id)){const pair=tasks.get(msg.id);tasks.delete(msg.id);msg.error?pair[1](Error(msg.error.message)):pair[0](msg.result);} if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text);});
  const cdp=(method,params={})=>new Promise((ok,bad)=>{const n=++id;tasks.set(n,[ok,bad]);ws.send(JSON.stringify({id:n,method,params}));});
  await cdp('Runtime.enable'); await cdp('Page.enable');
  const evaluate=async(expression)=>{const x=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description??x.exceptionDetails.text);return x.result.value;};
  const click=async(selector)=>await evaluate('(()=>{const x=document.querySelector('+JSON.stringify(selector)+');if(!x)return false;x.click();return true;})()');
  const has=(selector)=>evaluate('Boolean(document.querySelector('+JSON.stringify(selector)+'))');
  const hasText=(str)=>evaluate('document.body.innerText.includes('+JSON.stringify(str)+')');
  const viewport=async(width,height=910)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  const screenshot=async()=>{if(!process.argv[4])return; const pic=await cdp('Page.captureScreenshot',{format:'jpeg',quality:78});await writeFile(process.argv[4],Buffer.from(pic.data,'base64'));};
  const noOverflow=()=>evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2');
  await until(()=>has('main#workspace-content'),'app did not render');
  const response=await fetch(base+'/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'本地视觉验收 · 多 Agent 协作',goal:'实现本地桌面任务清单并添加验收检查',workspaceRoot:project})});
  if(response.status!==201)throw Error('mock workflow create failed: '+response.status+' '+(await response.text()).slice(0,450));
  const run=await response.json();
  const route=base+'/runs/'+run.id+'?view=monitor';
  await cdp('Page.navigate',{url:route});
  await until(()=>has('.monitor-timeline'),'monitor did not render');
  await until(()=>has('.monitor-span,.monitor-event'),'mock activity was not displayed');

const output = process.argv[3];
if (!output) throw Error('Specify screenshot output directory');
await mkdir(output,{recursive:true});

const post=async (path,body)=>{const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error(path+' '+r.status+' '+(await r.text()).slice(0,350));return r.json();};
const catalogue=await(await fetch(base+'/api/agents')).json();
const profileId=(Array.isArray(catalogue)?catalogue:catalogue.agents??[])[0]?.id;
assert(profileId,'mock agent catalogue empty');
const member=(name,responsibility)=>({agentId:profileId,name,responsibility,prompt:responsibility});
const room=await post('/api/meetings',{workspaceRoot:project,title:'验收规则评审',agenda:'明确订单校验的可重复执行标准，并核对交付证据。',mode:'manual',host:{agentId:profileId},roles:[member('产品经理','明确验收范围'),member('审查员','复核证据')]});
const cases=[['graph-parallel','/runs/'+graphId+'?view=graph','.workflow-rail-spine'],['meeting-room','/meetings/'+room.id,'.meeting-shell'],

 ['home','/','.entry-stat-grid'], ['new','/new','.studio-page'], ['meetings','/meetings','.studio-page h1'],
 ['proposals','/proposals','.studio-page h1'], ['records','/runs','.studio-page h1'],
 ['agents','/agents','.studio-page h1'], ['settings','/settings','.studio-page h1'],
 ['graph','/runs/'+run.id+'?view=graph','.react-flow__node, .workflow-node'], ['plan','/runs/'+run.id+'?view=plan','[id="run-panel-plan"]'],
 ['board','/runs/'+run.id+'?view=board','[id="run-panel-board"]'], ['events','/runs/'+run.id+'?view=events','[id="run-panel-events"]'],
 ['monitor','/runs/'+run.id+'?view=monitor','.monitor-topology']
];
const failures=[];
for(const [name,path,selector] of cases) {
 try {
  await cdp('Page.navigate',{url:base+path});
  await until(async()=>await has(selector)&&await evaluate('document.readyState === "complete"'),name+' failed to render',8000);
  for(const width of [1440,1100,900]) {
   await viewport(width,960);
   await sleep(width===1440?425:180);
   assert(await noOverflow(),name+' page overflow at '+width);
   assert(await evaluate('document.querySelector("main")?.scrollWidth <= document.querySelector("main")?.clientWidth + 2'),name+' workspace overflow at '+width);
   if (name==='monitor' && process.argv.includes('after') && width===900) {
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-outlet-port")).every(x => getComputedStyle(x).display === "none")'));
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-outlet-jump")).some(x => getComputedStyle(x).display !== "none")'));
     assert(await evaluate('Array.from(document.querySelectorAll(".monitor-connection")).every(x=> !["files", "reports"].includes(x.dataset.link))'));
   }
   if(width===1440 || width===900 && ['graph','monitor','meetings'].includes(name)){
    const pic=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(output,name+'-'+width+'.png'),Buffer.from(pic.data,'base64'));
   }
  }

  if (name==='monitor' && process.argv.includes('after')) {
    assert(await has('.monitor-metric-strip'));
    assert(await evaluate('document.querySelector(".monitor-metric-strip").textContent.includes("Token 已上报小计")'));
    for(const feature of ['prefers-reduced-transparency','prefers-reduced-motion']){
      await cdp('Emulation.setEmulatedMedia',{features:[{name:feature,value:'reduce'}]});
      assert(await evaluate('matchMedia('+JSON.stringify('('+feature+': reduce)')+').matches'));
      if(feature==='prefers-reduced-transparency')assert.equal(await evaluate('getComputedStyle(document.querySelector(".run-view-bar")).backdropFilter'),'none');
    }
    await cdp('Emulation.setEmulatedMedia',{features:[]});
  }

  if(name==='graph' || name==='graph-parallel'){
    const initial=await evaluate('document.querySelectorAll(".react-flow__node").length');
    assert(initial>0);
    if(name==='graph-parallel'){
      assert.equal(initial,6);
      assert(await has('.workflow-rail-spine'));
    }
    await click('[aria-label="缩小编排图"]');
    assert(await has('.react-flow__node'));
  }
  if(name==='new'){
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"k",ctrlKey:true,bubbles:true,cancelable:true}))');
    await until(()=>has('dialog.studio-quick-dialog[open]'),'quick jump did not open',5000);
    await click('[aria-label="关闭快速跳转"]');
    assert.equal(await has('dialog.studio-quick-dialog[open]'),false);
  }

  if (name==='meeting-room') {
    const review=await evaluate('Array.from(document.querySelectorAll("[role=tab]")).find(el=>el.textContent.includes("方案与复核"))?.id');
    assert(review); await evaluate('document.getElementById('+JSON.stringify(review)+').click()');
    await until(()=>evaluate('document.getElementById('+JSON.stringify(review)+').getAttribute("aria-selected")==="true"'),'meeting tab not selected');
  }
  console.log('UI_PAGE_OK',name);
 } catch(err) { failures.push(err.message); }
}
console.log('PAGE_ERRORS',JSON.stringify(failures),JSON.stringify(errors));
if(failures.length||errors.length)process.exitCode=1;

  console.log('DESKTOP_UI_SMOKE_OK');
} finally {
  ws?.close();
  if(e.exitCode===null)e.kill();

  await sleep(550);
  for(const pid of [browserServer]) if(Number.isInteger(pid)) {
    try {process.kill(pid);}catch{}
  }
  const abs = await realpath(temp), baseTemp = await realpath(tmpdir());
  if(dirname(abs).toLowerCase()===baseTemp.toLowerCase() && /^workflow-ui-check-[a-z\d]+$/i.test(abs.slice(baseTemp.length+1))) await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:200}).catch(()=>{});
}
