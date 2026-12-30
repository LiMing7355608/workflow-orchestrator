// Offline New Run smoke-test and screenshots. All endpoints below are synthetic; no user records or model calls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../../',import.meta.url)), dist = resolve(root, process.env.NEW_RUN_DIST || 'packages/web/dist');
const output = resolve(root, process.env.NEW_RUN_EVIDENCE || '.tmp/new-run-intake-evidence'), baseline = process.argv.includes('--baseline');
const tag = baseline ? 'before' : 'after', meetingOnly=process.argv.includes('--meeting-only');
await access(join(dist,'index.html'));
await mkdir(output,{recursive:true});
const clients = [['codex','Codex CLI','codex-app-server','gpt-6.3-astra'],['dsh-acp','DeepSeek Harness (ACP)','acp','["deepseek-official","deepseek-v4-flash"]'],['opencode','OpenCode','cli','opencode-go/deepseek-v4.1-flash']];
const agents = clients.map(([id,label,transport,defaultModel])=>({id,label,transport,defaultModel,...(id==='opencode'?{cliModelCatalog:'opencode'}:{}),vendor:'fixture',logo:'/logos/'+id.replace('-acp','')+'.svg',launch:{bin:id,args:[],stdin:true,parser:'plain',modelArgs:['-m','{model}']},capabilities:{streaming:true,structured:true,resume:false,tools:true},availability:'ready',enabled:true,permissionArgs:{default:[],'accept-edits':[],auto:[],'bypass-permissions':[]},session:{derive:'none',resumeArgs:[]},timeoutMs:300000}));
const meetingId='fixture-meeting', report='# 借阅系统项目计划书\n\n## 范围\n实现离线图书登记；续借暂不开放。\n\n| 工作包 | 原计划负责人 |\n|--|--|\n| 录入 | 数据设计顾问 |\n| 验收 | 用户流程顾问 |';
const at='2026-12-27T00:00:00.000Z', sha=createHash('sha256').update(report+'\n').digest('hex');
const meeting={id:meetingId,title:'离线图书登记项目',agenda:'明确借阅范围',workspaceRoot:'D:/projects/workbench',mode:'manual',status:'complete',reportOutcome:'unresolved',reportStale:false,revision:4,updatedAt:at,round:2,report,runHandoff:'trial',needsAdjudication:true,
 host:{agentId:'opencode',model:'meeting-chair-model'},roles:['数据设计顾问','用户流程顾问','部署顾问'].map((name,i)=>({name,agentId:'opencode',model:'meeting-agent-model',positioning:'会议评审',responsibility:name+'讨论职责',prompt:'不应进入执行的角色提示'+i})),turns:[],messages:[],
 focused:{number:2,phase:'delivered',outcome:'unresolved',plan:{summary:'保留待决事项',scope:['离线登记'],tasks:[]}}};
const meetingLink='/new?meeting='+meetingId;
const pinnedLink='/new?'+new URLSearchParams({meeting:meetingId,docRevision:'4',docRound:'2',docAt:at,docMode:'trial',docHash:sha});
const posts = [], modelQueries = []; let blocked=false, refuseCreate=false;
let preferences={plan:{agentId:'codex',models:{}}};
const server=createServer(async(req,res)=>{
  const p=new URL(req.url,'http://127.0.0.1').pathname;
  const json=(data,status=200)=>res.writeHead(status,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
  if(p==='/api/runtime')return json({runner:'real',workspace:'git',defaultWorkspaceRoot:'D:/projects/workbench',canPickDirectory:true});
  if(p==='/api/agents')return json(agents);
  if(p==='/api/new-run/agents'){
    if(req.method==='POST'){
      let body='';for await(const c of req)body+=c;const {role,agentId,model}=JSON.parse(body);
      const models={...preferences[role]?.models};
      if(model==='')delete models[agentId];else if(model!==undefined)models[agentId]=model;
      preferences={...preferences,[role]:{agentId,models}};
    }
    return json(preferences);
  }
  if(/^\/api\/agents\/[^/]+\/models$/.test(p)){
    const agentId=decodeURIComponent(p.split('/')[3]),model=agents.find(a=>a.id===agentId)?.defaultModel;
    modelQueries.push({agentId,params:Object.fromEntries(new URL(req.url,'http://127.0.0.1').searchParams)});
    return json({models:[{id:model,name:model,reasoning:{levels:[{id:'high',label:'高'},{id:'max',label:'最高'}]}}],defaultModel:model,selectedModel:model,source:'fixture',checkedAt:'2026-01-01T00:00:00Z'});
  }
  if(p==='/api/workspace/readiness')return json({checks:[{label:'目录',status:blocked?'blocked':'observed',detail:blocked?'此目录不可写':'可读取'}]});
  if(p==='/api/runs'&&req.method==='POST'){let body='';for await(const c of req)body+=c;posts.push(JSON.parse(body));return refuseCreate?json({error:'workspace_not_found',message:'隔离测试：项目目录不可访问'},400):json({id:'smoke-run'},201);}
  if(p==='/api/runs/smoke-run')return json({},404);
  if(p==='/api/workflow-templates')return json([{id:'fixture-template',name:'隔离模板',nodeCount:1}]);
  if(p==='/api/workflow-templates/fixture-template')return json({id:'fixture-template',name:'隔离模板',revision:'a'.repeat(64),nodeCount:1,nodes:[{id:'verify',type:'implement',rank:1,title:'隔离任务',dependsOn:[],acceptance:['可验证'],deliverables:[]}]});
  if(['/api/runs','/api/specs','/api/meetings'].includes(p))return json([]);
  if(p==='/api/meetings/'+meetingId)return json(meeting);
  if(p==='/api/identity')return json({actor:'测试用户'});
  if(p==='/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write(': fixture\n\n');return;}
  if(p.startsWith('/api/'))return json({},404);
  const file=extname(p)?resolve(dist,'.'+decodeURIComponent(p)):join(dist,'index.html'), rel=relative(dist,file);
  if(rel.startsWith('..')||isAbsolute(rel))return res.writeHead(404).end();
  try {const bytes=await readFile(file);res.writeHead(200,{'content-type':({'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.html':'text/html; charset=utf-8'})[extname(file)]||'application/octet-stream'}).end(bytes);}
  catch {res.writeHead(404).end();}
});
const edge=process.env.BROWSER_PATH || (process.platform==='win32'?join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'):'chromium');
const temp=await realpath(tmpdir()),profile=await mkdtemp(join(temp,'workflow-new-run-'));
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const origin='http://127.0.0.1:'+server.address().port;
const proc=spawn(edge,['--headless=new','--disable-gpu','--hide-scrollbars','--no-first-run','--disable-sync','--disable-extensions','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const exit=new Promise(ok=>proc.once('exit',ok));let ws,closeBrowser;const results={};
const until=async(fn,msg)=>{let e;for(let i=0;i<120;i++){try{const val=await fn();if(val)return val;}catch(err){e=err;}await sleep(100);}throw Error(msg+' '+(e?.message||''));};
try{
 const port=Number((await until(()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),'debug port')).split(/\s+/)[0]);
 const tab=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'page');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,fail)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',fail,{once:true});});
 let seq=0;const waiting=new Map(),errors=[];
 ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id){const w=waiting.get(m.id);if(w){clearTimeout(w.timer);waiting.delete(m.id);m.error?w.fail(Error(m.error.message)):w.ok(m.result);}}if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});
 const cdp=(method,params={})=>new Promise((ok,fail)=>{const id=++seq;const timer=setTimeout(()=>{waiting.delete(id);fail(Error(method+' timed out'));},6500);waiting.set(id,{ok,fail,timer});ws.send(JSON.stringify({id,method,params}));});
 closeBrowser=()=>cdp('Browser.close');
 const ev=async expression=>{const o=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(o.exceptionDetails)throw Error(o.result.description||o.exceptionDetails.text);return o.result.value;};
 const wait=(expr)=>until(()=>ev(expr),expr).catch(async e=>{console.error(await ev("({url:location.href,body:document.body.innerText.slice(0,2200),path:document.querySelector('[data-new-run-destination]')?.value,html:document.body.outerHTML.slice(0,650)})"), errors);throw e;});
 const el=selector=>'document.querySelector('+JSON.stringify(selector)+')';
 const visible=expr=>'(()=>{const n=('+expr+');return n && n.checkVisibility() && n.getBoundingClientRect().width>0})()';
 const click=async selector=>{const n=el(selector);await wait(visible(n)+' && !'+n+'.disabled');await ev(n+'.click()');};
 const named=(str,scope='body')=>'[...'+el(scope)+'.querySelectorAll("button")].find(n=>n.textContent.trim()==='+JSON.stringify(str)+' && n.checkVisibility() && !n.disabled)';
 const textButton=async (str,scope)=>{const n=named(str,scope);await wait('Boolean('+n+')');await ev('('+n+').click()');};
 const field=async (sel,val)=>{const n=el(sel);await wait(visible(n));await ev('(()=>{const n='+n+';Object.getOwnPropertyDescriptor(Object.getPrototypeOf(n),"value").set.call(n,'+JSON.stringify(val)+');n.dispatchEvent(new Event(n.tagName==="SELECT"?"change":"input",{bubbles:true}));})()');};
 const key=async k=>{for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:k,text:type==='keyDown'?(k==='Enter'?'\r':' '):undefined,code:k===' '?'Space':k,windowsVirtualKeyCode:k===' '?32:13,nativeVirtualKeyCode:k===' '?32:13});};
 await cdp('Page.enable');await cdp('Runtime.enable');

 if(meetingOnly){
   await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
   await cdp('Page.navigate',{url:origin+meetingLink});
   const directReady=el('[data-new-run-goal]')+'.innerText.includes("借阅系统项目计划书")';
   await wait(directReady);await wait(el('[data-model-grant-editor]')+'!==null');await ev('document.fonts.ready.then(()=>true)');await sleep(150);
   const snapshot=()=>ev('(()=>({rolePreview:document.querySelectorAll("[data-meeting-team]").length,grants:document.querySelectorAll("[data-grant-slot]").length,goal:document.querySelector("[data-new-run-goal]")?.innerText,width:document.documentElement.scrollWidth,pm:document.querySelector("[data-pm-selection] select")?.value}))()');
   const direct=await snapshot();results.meeting=direct;
   await writeFile(join(output,tag+'-meeting-1440.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
   if(baseline){assert.equal(direct.rolePreview,1);}
   else {
     assert.equal(direct.rolePreview,0);assert.equal(direct.grants,0);assert.equal(posts.length,0);assert.equal(direct.pm,'codex');
     assert(direct.goal.includes('数据设计顾问'),'original plan owner still readable');assert(!direct.goal.includes('不应进入执行的角色提示'));
     assert(await ev('Boolean('+el('[data-new-run-intake]')+'.querySelector("button:disabled"))'));
     assert(!(await ev('Boolean('+named('开始试运行任务拆解')+')')),'meeting cannot authorize a blank execution');
     await ev(el('[data-new-run-grants]')+'.open=true');
     const grant=async(role,label,agentId,model)=>{
       const s='[data-grant-role="'+role+'"]';if(!await ev(visible(el(s+' select'))))await click(s+' [data-grant-add]');
       await field(s+' select',agentId);const trigger=el(s+' button[aria-labelledby]');
       await wait(visible(trigger));if(await ev(trigger+'.getAttribute("aria-expanded")!=="true"'))await ev(trigger+'.click()');
       const option='[...'+el(s)+'.querySelectorAll("button[data-model-option]")].find(n=>n.title==='+JSON.stringify(model)+')';
       await wait('(()=>{const n=('+option+');if(!n||!n.checkVisibility()||n.disabled)return false;n.click();return true;})()');
       await field(s+' select[aria-label$="思考深度"]','max');await textButton('加入'+label+'库',s);
     };
     await grant('implement','实现','dsh-acp',clients[1][3]);await grant('review','审查','opencode',clients[2][3]);
     assert.equal(posts.length,0);
     // Real same-page navigation changes the plan pin. An existing manual authorization
     // stays in that run form, never resets to the meeting's chair/model/roster.
     await ev('history.pushState(history.state,"",'+JSON.stringify(pinnedLink)+');window.dispatchEvent(new PopStateEvent("popstate",{state:history.state}));true');
     await wait('location.search.includes("docHash")&&'+directReady);
     await wait('document.querySelectorAll("[data-grant-slot]").length===2');
     assert.equal((await snapshot()).pm,'codex');
     await wait('Boolean('+named('开始试运行任务拆解')+')');assert.equal(posts.length,0);
     refuseCreate=true;await textButton('开始试运行任务拆解');await until(()=>posts.length===1,'explicit submission only');
     const checkPost=(payload)=>{
       assert.equal(payload.sourceMeetingId,meetingId);assert.equal(payload.sourceMeetingRevision,4);assert.equal(payload.sourceMeetingRound,2);
       assert.equal(payload.sourceMeetingUpdatedAt,at);assert.equal(payload.sourceMeetingReportSha256,sha);assert.equal(payload.sourceMeetingTrial,true);
       assert.equal(payload.requireApplication,true);assert.equal(payload.artifactGate,'nonempty-files-v1');assert.equal(payload.goal,report);assert.equal(payload.plannerAgentId,'codex');
       assert.deepEqual(payload.modelGrants,{implement:[{agentId:'dsh-acp',model:clients[1][3],reasoning:'max'}],review:[{agentId:'opencode',model:clients[2][3],reasoning:'max'}]});
       assert(!JSON.stringify(payload).includes('meeting-agent-model'));assert(!JSON.stringify(payload).includes('meeting-chair-model'));
       assert(!('meetingTeam' in payload));assert(!('meetingRoleId' in payload));
     };
     checkPost(posts[0]);
     await cdp('Page.navigate',{url:origin+pinnedLink.replace(sha,'f'.repeat(64))});
     await wait('document.body.innerText.includes("计划书版本或交付条件已变化")');
     assert.equal(posts.length,1);assert.equal(await ev('document.querySelectorAll("[data-model-grant-editor]").length'),0);
     await cdp('Page.navigate',{url:origin+meetingLink+'&spec=other'});
     await wait('document.body.innerText.includes("计划书版本或交付条件已变化")');assert.equal(posts.length,1);
     results.explicitSubmission=true;results.manualGrantsPreserved=true;results.staleBlocked=true;
   }
 }else {

 await cdp('Page.navigate',{url:origin+'/new'});
 const ready='[data-new-run-intake]';await wait(el('[data-new-run-destination]')+'?.value==="D:/projects/workbench"');await wait(el('[data-model-grant-editor]')+' !== null');await ev('document.fonts.ready.then(()=>true)');
 for(const [w,h] of [[1440,960],[920,900],[390,844]]){
  await cdp('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});await sleep(130);
  const layout=await ev(`(()=>{const host=document.querySelector('[data-new-run-intake]'),it=document.createTreeWalker(host,NodeFilter.SHOW_TEXT),root=host.getBoundingClientRect();let count=0,inView=0,node;while(node=it.nextNode()){const s=node.textContent.replace(/\\s/g,'');if(!s||node.parentElement.closest('script,style,.sr-only,option'))continue;const range=new Range();range.selectNodeContents(node);const box=range.getBoundingClientRect();if(box.width>0&&box.height>0){count+=s.length;if(box.bottom>0&&box.top<innerHeight)inView+=s.length;}} const b=[...host.querySelectorAll('button')].find(b=>b.textContent.trim()==='开始规格访谈');return {characters:count,onScreen:inView,formHeight:Math.round(root.height),startActionTop:Math.round(b.getBoundingClientRect().top),intakeWidth:Math.round(root.width),overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),nativeOverflow:host.scrollWidth-host.clientWidth};})()`);
  results[w]=layout;
  if(!baseline)assert.equal(layout.nativeOverflow,0, 'new run overflows at '+w);
  await writeFile(join(output,`${tag}-${w}.png`),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
 }
 if(!baseline){
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
  // Native disclosure works with keyboard. No server write until the explicit submit.
  await ev(el('[data-new-run-settings] > summary')+'.focus()');await wait('document.activeElement === '+el('[data-new-run-settings] > summary'));await key('Enter');await wait(el('[data-new-run-settings]')+'.open');
  await ev(el('[data-new-run-settings] > summary')+'.focus()');await key(' ');await wait('!'+el('[data-new-run-settings]')+'.open');
  const canStart=()=>ev('Boolean('+named('开始拆解')+')');
  const focus=async(sel)=>wait('document.activeElement.matches('+JSON.stringify(sel)+')');
  const locate=()=>textButton('去处理');
  const chooseModel=async(scope,model)=>{
    const trigger=el(scope+' button[aria-labelledby]');await wait(visible(trigger));await ev(trigger+'.focus()');
    await wait('document.activeElement==='+trigger);if(!await ev(trigger+'.getAttribute("aria-expanded")==="true"'))await ev(trigger+'.click()');
    const option='[...'+el(scope)+'.querySelectorAll("button[data-model-option]")].find(n=>n.title==='+JSON.stringify(model)+')';
    await wait('(()=>{const n=('+option+');if(!n||!n.checkVisibility()||n.disabled)return false;n.click();return true;})()');
  };
  await textButton('直接使用规格');assert(!await canStart());await locate();await focus('[data-new-run-goal] textarea');
  await field('[data-new-run-goal] textarea','整理本地项目的测试说明');
  await field('[data-new-run-destination]','relative/invalid');assert(!await canStart());
  await locate();await focus('[data-new-run-destination]');
  assert(await ev(el('[data-new-run-destination]')+'.getAttribute("aria-invalid")==="true"'));
  await field('[data-new-run-destination]','D:/projects/workbench');
  assert(!await canStart());await locate();await wait(el('[data-new-run-grants]')+'.open');
  await focus('[data-grant-role="implement"] select, [data-grant-role="implement"] [data-grant-add]');
  const grant=async(role,label,agentId,model)=>{
    const s='[data-grant-role="'+role+'"]';if(!await ev(visible(el(s+' select'))))await click(s+' [data-grant-add]');
    await field(s+' select',agentId);await chooseModel(s,model);
    const depth=s+' select[aria-label$="思考深度"]';await field(depth,'max');await textButton('加入'+label+'库',s);
  };
  await grant('implement','实现','dsh-acp',clients[1][3]);
  assert(!await canStart());await locate();await focus('[data-grant-role="review"] select, [data-grant-role="review"] [data-grant-add]');
  await grant('review','审查','opencode',clients[2][3]);assert(await canStart());
  await grant('implement','实现','opencode',clients[2][3]);
  await click('[data-new-run-grants] > summary');
  await click('[data-new-run-templates] > summary');await field('[data-new-run-templates] select','fixture-template');
  await wait('document.body.innerText.includes("复用模板时，实现和审查各保留一组模型。") || document.body.innerText.includes("隔离任务")');
  await field('[data-new-run-destination]','D:/projects/workbench');await wait('document.body.innerText.includes("复用模板时，实现和审查各保留一组模型。")');
  assert(!await ev('Boolean('+named('创建模板草案')+')'));await locate();
  await focus('[data-grant-role="implement"] [data-grant-slot="I2"] button[aria-label^="移除"]');
  await click('[data-grant-role="implement"] [data-grant-slot="I2"] button[aria-label^="移除"]');
  await wait('Boolean('+named('创建模板草案')+')');
  await field('[data-new-run-templates] select','');await wait('location.search===""');await wait('Boolean('+named('开始拆解')+')');
  assert(modelQueries.some(q=>q.agentId==='dsh-acp'&&Object.values(q.params).includes('D:/projects/workbench')));
  assert(modelQueries.some(q=>q.agentId==='dsh-acp'&&Object.values(q.params).includes(clients[1][3])));
  assert(modelQueries.some(q=>q.agentId==='opencode'&&Object.values(q.params).includes('D:/projects/workbench')));
  await click('[data-new-run-models] > summary');await chooseModel('[data-new-run-models]',clients[0][3]);
  await field('[data-new-run-models] select[aria-label$="思考深度"]','high');
  await click('[data-new-run-cases] > summary');await textButton('添加用例');await click('[data-new-run-cases] > summary');
  assert(!await canStart());await locate();await wait(el('[data-new-run-cases]')+'.open');
  await focus('[data-acceptance-case] input:not([type=checkbox])');
  await field('[data-acceptance-case] input[placeholder="例如 200 + 10%"]','基本检查');
  await field('[data-acceptance-case] input[placeholder="checks/result.json"]','checks/result.json');
  await field('[data-acceptance-case] input[placeholder="result"]','result');
  await field('[data-acceptance-case] input[maxlength="512"]','true');await click('[data-new-run-cases] > summary');assert(await canStart());
  blocked=true;await textButton('检查环境');await wait('document.body.innerText.includes("此目录不可写")');
  assert(!await canStart());assert.equal(posts.length,0);blocked=false;await textButton('重新检查');await wait('Boolean('+named('开始拆解')+')');
  refuseCreate=true;await textButton('开始拆解');await until(()=>posts.length===1,'rejected submit POST');
  await wait('document.body.innerText.includes("隔离测试：项目目录不可访问")');
  await focus('[data-new-run-goal] [role="alert"][tabindex="-1"]');
  refuseCreate=false;await textButton('开始拆解');await until(()=>posts.length===2,'successful submit POST');
  await wait('location.pathname==="/runs/smoke-run"');
  for(const payload of posts){
    assert.equal(payload.supervisorEnabled,true);assert.equal(payload.reviewPlan,true);assert.equal(payload.plannerAgentId,'codex');assert.equal(payload.concurrency,2);
    assert.equal(payload.workspaceRoot,'D:/projects/workbench');assert.deepEqual(payload.roleModels,{plan:clients[0][3]});assert.deepEqual(payload.roleReasoning,{plan:'high'});
    assert.deepEqual(payload.modelGrants,{implement:[{agentId:'dsh-acp',model:clients[1][3],reasoning:'max'}],review:[{agentId:'opencode',model:clients[2][3],reasoning:'max'}]});
    assert.equal(payload.artifactGate,'nonempty-files-v1');assert.deepEqual(payload.acceptanceCases,[{scenario:'基本检查',path:'checks/result.json',field:'result',equals:true,blocking:true}]);
  }
 }
 }
 assert.deepEqual(errors,[]);await writeFile(join(output,tag+'.json'),JSON.stringify(results,null,2));console.log(tag,JSON.stringify(results));
}finally{
 if(ws?.readyState===1 && closeBrowser)await closeBrowser().catch(()=>{});
 ws?.close();await Promise.race([exit,sleep(1000)]);if(proc.exitCode===null&&proc.signalCode===null)proc.kill();server.closeAllConnections();server.close();
 const dir=await realpath(profile).catch(()=>null);if(dir&&dirname(dir)===temp&&basename(dir).startsWith('workflow-new-run-'))await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150}).catch(()=>{});
}
