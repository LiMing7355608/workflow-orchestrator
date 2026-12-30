/** Isolated real renderer, synthetic project only. Run after web build; no agent, login or project directory is opened. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {access,mkdir,mkdtemp,readFile,writeFile,realpath,rm} from 'node:fs/promises';
import {basename,dirname,extname,isAbsolute,join,relative,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';

const root=fileURLToPath(new URL('../../../',import.meta.url)),dist=resolve(root,process.env.DOCS_DIST||'packages/web/dist');
const output=resolve(root,process.env.DOCS_QA_OUT||'.tmp/project-documents-qa'),before=process.argv.includes('--baseline'),tag=before?'before':'after';
await access(join(dist,'index.html'));await mkdir(output,{recursive:true});
const id='library-circulation', title='溪谷图书馆 · 借阅服务', report=[
 '# 借阅服务项目计划书','> 交付判定：读者可检索藏书、登记借还。首期离线运行；续借上限仍待确认。',
 '## 1. 为什么做这个项目','纸质台账查找缓慢。第一版先解决柜台最常见的三个动作：查一本书、办理借出、确认归还。',
 '### 首期范围','| 场景 | 交付能力 |\n| --- | --- |\n| 柜台借出 | 校验可借状态并登记到期日 |\n| 归还入库 | 归还后立即更新可借数量 |',
 '## 2. 用户流程','1. 读者按书名或作者找书。\n2. 工作人员确认书号和借阅人。\n3. 完成借出后显示到期日。',
 '## 3. 里程碑与分工','- 第一周：建立目录与借阅记录。\n- 第二周：连接工作台，走通借还全流程。',
 '## 4. 验收与待决事项','同一本已借出的书不能再次借出。跨日归还后按正确日期结清，离线重启后记录保持一致。',
 '### 待决事项','请确认续借天数，确认之前不开放自动续借。'
].join('\n\n');
const summary={id,title,round:2,updatedAt:'2026-12-20T08:30:00Z',status:'complete',reportOutcome:'unresolved',reportStale:false,hasProposal:true};
const room={...summary,agenda:'线下借阅服务',workspaceRoot:'D:/demo/library',mode:'manual',host:{agentId:'codex',model:'test'},roles:[{id:'a',name:'产品',agentId:'codex',model:'test',perspective:'产品'}],revision:1,turns:[],messages:[],report};
// One source of truth for the technical plan and its user-facing edition. No writes reach a model.
room.runHandoff='trial';
room.focused={number:2,revision:1,phase:'delivered',reviewers:[],reviews:[],checks:[],investigations:[],evidence:[],issues:[],warnings:[],openIssueIds:[],outcome:'unresolved',plan:{summary:'办理柜台借还',tasks:[{id:'T1',title:'登记借阅',stage:'首期',owner:'前端',objective:'保存借阅记录',steps:['扫描借阅证'],dependsOn:[],artifacts:['借阅单'],acceptance:[{procedure:'查询',expected:'展示借阅单'}],state:'ready',issueIds:[]}]}};
room.humanBrief={version:1,meetingId:id,revision:1,round:2,mode:'chair',reportSha256:'a'.repeat(64),markdown:report};
const technical=report+'\n\n## 执行附录\n\n技术规格快照 v2。';
room.report=technical;room.humanBrief.reportSha256=createHash('sha256').update(technical+'\n').digest('hex');
const pin={runId:'run1',nodeId:'readme',commit:'a'.repeat(40),revision:'v1'};
const note='# 柜台操作指南\n\n## 借出\n\n确认读者和书目。\n\n## 归还\n\n核对书号后确认。',pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pp8AAAAASUVORK5CYII=';
const manifest={...pin,runTitle:title,nodeTitle:'柜台交付',at:summary.updatedAt,fileCount:4,removedCount:0,evidence:'passed',files:[{path:'docs/guide.md',bytes:Buffer.byteLength(note),kind:'text'},{path:'visual/chart.png',bytes:Buffer.from(pixel,'base64').length,kind:'image'},{path:'src/app.ts',bytes:1,kind:'text'},{path:'private.env',bytes:5,kind:'restricted'}],removed:[],previewable:false,runner:'real'};
const calls=[],writes=[];const mime={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.html':'text/html; charset=utf-8','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1'),p=url.pathname;const json=(v,status=200)=>res.writeHead(status,{'content-type':'application/json;charset=utf-8'}).end(JSON.stringify(v));
 if(req.method!=='GET'){writes.push(p);return json({},405);}
 // Static audit fixture: 204 tells native EventSource not to retry. It cannot deliver live events.
 if(p==='/events'){res.writeHead(204);res.end();return;}
 if(p.startsWith('/api/'))calls.push(p+url.search);
 if(p==='/api/runtime')return json({runner:'real',workspace:'git',canPickDirectory:false});
 if(p==='/api/meetings')return json([summary]);
 if(p==='/api/meetings/'+id)return json(room);
 if(p==='/api/meetings/'+id+'/report')return res.writeHead(200,{'content-type':'text/markdown; charset=utf-8'}).end(report+'\n');
 if(p==='/api/deliveries')return json({items:[manifest],total:1,frozenCount:0,unavailableCount:0,runner:'real'});
 if(p==='/api/runs/run1/nodes/readme/published-files'||p==='/api/runs/run1/nodes/readme/published-files/content'){
  if(url.searchParams.get('expectedCommit')!==pin.commit||url.searchParams.get('expectedRevision')!==pin.revision)return json({},409);
  if(!p.endsWith('/content'))return json(manifest);const f=manifest.files.find(i=>i.path===url.searchParams.get('path'));
  if(f?.kind==='image')return json({...pin,...f,dataUrl:'data:image/png;base64,'+pixel});
  return f?.path==='docs/guide.md'?json({...pin,...f,text:note}):json({},403);}
 if(p==='/api/runs')return json([{id:'run1',title:'柜台演示',goal:'可运行的借还规格',summary:'柜台规格',status:'completed',stage:'completed',nodeCount:1,progress:100,specVersion:'v1',updatedAt:summary.updatedAt}]);
 if(p==='/api/runs/run1/plan-files/spec.md')return res.writeHead(200,{'content-type':'text/markdown;charset=utf-8'}).end(note);
 if(['/api/specs','/api/agents'].includes(p))return json([]);
 if(p==='/api/identity')return json({actor:'验收'});if(p.startsWith('/api/'))return json({},404);
 const filename=extname(p)?resolve(dist,'.'+decodeURIComponent(p)):join(dist,'index.html'),rel=relative(dist,filename);
 if(rel.startsWith('..')||isAbsolute(rel))return json({},404);
 try{const data=await readFile(filename);res.writeHead(200,{'content-type':mime[extname(filename)]||'application/octet-stream'}).end(data);}catch{return json({},404);}
});
const origin=await new Promise(ok=>server.listen(0,'127.0.0.1',()=>ok('http://127.0.0.1:'+server.address().port)));
const temp=await realpath(tmpdir()),profile=await mkdtemp(join(temp,'workflow-docs-'));
const exe=process.env.BROWSER_PATH||(process.platform==='win32'?join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'):'chromium');
const child=spawn(exe,['--headless=new','--no-first-run','--disable-gpu','--disable-sync','--disable-extensions','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const exit=new Promise(ok=>child.once('exit',ok));let ws,cdp,real;
const until=async(fn,name)=>{let last;for(let i=0;i<100;i++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(75);}throw Error('Timeout: '+name+' '+(last?.message||''));};
const metrics={};
try{
 const port=Number((await until(()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),'Edge')).split(/\s+/)[0]);
 const tab=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'isolated tab');
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise((ok,fail)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',fail,{once:true});});
 let seq=0;const pending=new Map(),errors=[];
 ws.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
  if(!m.id)return;const cb=pending.get(m.id);if(cb){pending.delete(m.id);clearTimeout(cb.timer);m.error?cb.fail(Error(m.error.message)):cb.ok(m.result);}});
 cdp=(method,params={})=>new Promise((ok,fail)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);fail(Error(method+' timeout'));},15000);pending.set(id,{ok,fail,timer});ws.send(JSON.stringify({id,method,params}));});
 const ev=async exp=>{const o=await cdp('Runtime.evaluate',{expression:exp,returnByValue:true,awaitPromise:true});if(o.exceptionDetails)throw Error(o.exceptionDetails.exception?.description||o.exceptionDetails.text);return o.result.value;};
 const wait=async expr=>{try{return await until(()=>ev(expr),expr);}catch(e){console.error(await ev('({url:location.pathname+location.search,focus:document.activeElement?.outerHTML?.slice(0,300),body:document.body.innerText.slice(0,1500)})'), errors);throw e;}};
 const click=async sel=>{const expr='document.querySelector('+JSON.stringify(sel)+')';await wait('!!'+expr);await ev(expr+'.click()');};
 const go=async path=>{try{await cdp('Page.navigate',{url:origin+path});}catch(e){throw Error('Navigation '+path+': '+e.message);}};
 const button=text=>'[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(text)+')';
 const shot=async(name)=>{await ev('document.fonts.ready.then(()=>true)');await sleep(150);await writeFile(join(output,tag+'-'+name+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));};
 const mt=(label)=>ev('(()=>{const top=document.querySelector(".studio-topbar"),editor=document.querySelector(".plan-layout article");return {crumb:top?.offsetHeight,reader:editor?.clientHeight,readerTop:editor&&Math.round(editor.getBoundingClientRect().top),overflow:Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth)}})()').then(n=>metrics[label]=n);
 await cdp('Page.enable');await cdp('Runtime.enable');
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"window.orchestratorDesktop={isDesktop:true,windowChrome:'windows-overlay'};"});
 await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 const visibleMetrics=()=>ev('(()=>{const a=document.querySelector(".plan-layout article"),b=a.querySelector(".markdown-body"),s=getComputedStyle(b),c=a.getBoundingClientRect(),d=b.getBoundingClientRect();return {articleWidth:a.clientWidth,bodyWidth:Math.round(d.width),padLeft:Math.round(d.left-c.left),padRight:Math.round(c.right-d.right),font:s.fontSize,lineHeight:s.lineHeight,readerHeight:a.clientHeight,overflowX:document.documentElement.scrollWidth-document.documentElement.clientWidth};})()');
 const enterpriseMode=process.argv.includes('--enterprise-plan');const customerMode=enterpriseMode||process.argv.includes('--customer-plan');
 if(customerMode){
  const {startDocumentFixture}=await import('./project-documents-real-fixture.mjs');
  const {checkCustomerPlan,oldBuildFactory}=await import('./customer-plan-browser-case.mjs');
  real=await startDocumentFixture(dist,{enterprise:enterpriseMode,buildApp:await oldBuildFactory(before?process.env.DOCS_BASE_SERVER:undefined)});
  const check=enterpriseMode?(await import('./enterprise-plan-browser-case.mjs')).checkEnterprisePlan:checkCustomerPlan;
  await check({fixture:real,cdp,ev,button,wait,shot,until,output,profile,before,metrics});
 }else{
 const sizes=[[1920,1080],[1280,800],[900,760],[390,844]];
 for(const [width,height] of sizes){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await go('/documents?meeting='+id);await wait('!!document.querySelector(".plan-layout article h1")');await shot('reader-'+width);metrics['reader-'+width]=await visibleMetrics();assert.equal(metrics['reader-'+width].overflowX,0);
 }
 await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
 if(before){await go('/meetings/'+id+'?tab=plan');await wait('!!document.querySelector(".plan-layout article h1")');await shot('meeting');await mt('meeting');}
 if(!before){
  await go('/meetings/'+id+'?tab=plan');await wait('location.pathname==="/documents" && !!document.querySelector(".plan-layout article h1")');
  await shot('reader');await mt('reader');assert.equal(metrics.reader.overflow,0);assert(metrics.reader.reader>500);
  assert(metrics['reader-1920'].bodyWidth>850);assert(metrics['reader-1280'].bodyWidth>650);
  await wait('!!document.querySelector(".plan-roadmap summary") && !document.querySelector("[aria-label=计划书版本]")');
  await ev('document.querySelector(".plan-roadmap summary").click()');
  assert(await ev('document.querySelector(".plan-roadmap").innerText.includes("展示借阅单")'));

await wait('!!document.querySelector(".plan-layout nav .outline-link") && !document.querySelector(".plan-layout article").textContent.includes("技术规格快照 v2")');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:520,deviceScaleFactor:1,mobile:false});
  const sectionSelector='.outline-toggle[aria-label^="展开：4."]';await click(sectionSelector);
  const dest='[...document.querySelectorAll(".outline-link")].find(b=>b.textContent==="待决事项")';
  await ev(dest+'.click()');await wait('document.querySelector(".plan-layout article").scrollTop>0');
  await wait('document.querySelector(".outline-link[aria-current]")?.textContent==="待决事项"');
  await ev('document.querySelector(".plan-layout article").scrollTop=0');await wait('document.querySelector(".outline-link[aria-current]")?.textContent.includes("项目计划书")');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await ev(button('源文')+'.click()');await wait('document.querySelector(".plan-plain pre")?.textContent.includes("## 1.")');
  await ev(button('返回阅读')+'.click()');await wait('!!document.querySelector(".plan-layout h1")');
  const downloads=join(profile,'fixture-downloads');await mkdir(downloads);await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});await ev(button('下载阅读版')+'.click()');
  const html=await until(()=>readFile(join(downloads,'project-plan-reader.html'),'utf8'),'offline HTML');assert(html.includes('借阅服务项目计划书'));assert(html.includes('<table>'));assert(!html.includes('<script'));assert(!html.includes('D:/demo'));assert(html.includes('存在待决事项'));assert(!html.includes('studio-sidebar'));
  await writeFile(join(output,'project-plan-reader.html'), html);
  await click('.docs-tabs a[href*="specs"]');await wait('!!document.querySelector(".docs-rows a")');await click('.docs-rows a');await wait('document.querySelector(".plan-layout h1")?.textContent==="柜台操作指南"');
  await click('.docs-tabs a[href*="files"]');await wait('!!document.querySelector(".docs-rows a")');await click('.docs-rows a');
  await wait('document.body.innerText.includes("2 个文档和图片")');assert(!await ev('document.body.innerText.includes("private.env")'));
  await click('a[href*="guide.md"]');await wait('document.querySelector(".plan-layout h1")?.textContent==="柜台操作指南"');
  await click('.docs-breadcrumb a');await wait('!!document.querySelector("a[href*=chart]")');await click('a[href*=chart]');
  await wait('document.querySelector(".docs-image img")?.naturalWidth===1');
  await go('/documents?tab=files&runId=run1&nodeId=readme&expectedRevision=v1&expectedCommit='+('b'.repeat(40)));await wait('document.body.innerText.includes("过期")');
  await go('/documents?demo=1');await wait('document.body.innerText.includes("示例回放不读取")');
  await go('/documents?meeting='+id);await wait('!!document.querySelector(".plan-layout h1")');
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});await wait('!document.querySelector(".plan-layout nav")');
  await shot('mobile');await mt('mobile');assert.equal(metrics.mobile.overflow,0);
  await ev(button('目录')+'.click()');await wait('!!document.querySelector(".plan-layout nav")');
  await ev('document.querySelector(".plan-layout nav .outline-link").focus()');await wait('document.activeElement?.matches(".plan-layout nav button")');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',text:'\r',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});
  await wait('!document.querySelector(".plan-layout nav") && document.activeElement.matches(".plan-layout :is(h1,h2,h3,h4,h5,h6)")');
  await go('/documents?meeting='+id); await wait('!!document.querySelector(".reader-tools a[href^=\\"/new?\\"]")');
  const getRunLink='document.querySelector(\'.reader-tools a[href^="/new?"]\')';
  const originalPin=await ev(getRunLink+'.getAttribute("href")');
  assert.equal(new URL(originalPin,origin).searchParams.get('docMode'),'trial');assert.equal(await ev(getRunLink+'.textContent'),'用此规格试运行');
  await ev(getRunLink+'.click()');await wait('document.querySelector("[aria-label=已带入的会议规格]")?.textContent.includes("技术规格快照 v2")');
  assert(await ev('document.body.innerText.includes("当前计划含待确认条件")'));assert(!await ev('document.querySelector("[aria-label=已带入的会议规格]").textContent==="用户计划书"'));
  room.report=technical+' 变动';await go(originalPin);await wait('document.body.innerText.includes("计划书版本或交付条件已变化")');assert(!await ev('!!document.querySelector("[aria-label=已带入的会议规格]")'));room.report=technical;
  room.updatedAt='2026-12-20T09:01:00Z';await go(originalPin);await wait('document.body.innerText.includes("计划书版本或交付条件已变化")');assert(!await ev('!!document.querySelector("[aria-label=已带入的会议规格]")'));
  room.runHandoff='confirmed';room.reportOutcome='converged';room.focused.outcome='converged';
  await go('/documents?meeting='+id);await wait('document.querySelector(\'.reader-tools a[href^="/new?"]\')?.textContent==="用此规格运行"');await ev(getRunLink+'.click()');
  await wait('document.querySelector("[aria-label=已带入的会议规格]")?.textContent.includes("技术规格快照 v2")');assert(!await ev('document.body.innerText.includes("当前计划含待确认条件")'));
  room.reportStale=true;
  await go('/documents?meeting='+id);await wait('!!document.querySelector(".reader-tools button:disabled")');assert(!await ev('!!'+getRunLink));room.reportStale=false;
  const brief=room.humanBrief;delete room.humanBrief;await go('/documents?meeting='+id);await wait('document.body.innerText.includes("历史交付原文")');assert(!await ev('!!document.querySelector("[aria-label=计划书版本]")'));room.humanBrief=brief;
  const originalPlan=room.focused.plan; delete room.focused.plan; delete room.humanBrief; await go('/documents?meeting='+id); await wait('document.body.innerText.includes("本轮未形成有效计划")');assert(!await ev('!!'+getRunLink));room.focused.plan=originalPlan;room.humanBrief=brief;
  await go('/documents?meeting='+id+'&meeting=another');await wait('document.body.innerText.includes("无法确定文档")');
  if(process.argv.includes('--real')){
   const {startDocumentFixture}=await import('./project-documents-real-fixture.mjs');
   real=await startDocumentFixture(dist); const {origin:actual,id:meeting,sha,techMarker,chairGoal}=real;
   await cdp('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false});
   await cdp('Page.navigate',{url:actual+'/documents?meeting='+meeting});await wait('document.querySelector(".plan-layout article")?.textContent.includes('+JSON.stringify(chairGoal)+')');
   assert(await ev('document.querySelectorAll(".brief-work-table tbody tr").length===4'));
   assert(!await ev('document.querySelector(".plan-layout article").innerText.includes('+JSON.stringify(techMarker)+')'));await shot('actual-server-reader');
   await ev(button('源文')+'.click()');await wait('document.querySelector(".plan-layout article")?.textContent.includes('+JSON.stringify(techMarker)+')');
   await ev(button('原文件')+'.click()'); const exported=await until(()=>readFile(join(downloads,'execution-spec.md')),'pinned original download');assert.equal(createHash('sha256').update(exported).digest('hex'),sha);
   const href=await ev(getRunLink+'.getAttribute("href")');assert.equal(new URL(href,actual).searchParams.get('docHash'),sha);assert.equal(new URL(href,actual).searchParams.get('meeting'),meeting);
   await ev(getRunLink+'.click()');await wait('document.querySelector("[aria-label=已带入的会议规格]")?.textContent.includes('+JSON.stringify(techMarker)+')');assert(!await ev('document.querySelector("[aria-label=已带入的会议规格]").textContent.includes('+JSON.stringify(chairGoal)+')'));
   assert(await ev('[...document.querySelectorAll("button")].some(b=>b.textContent.includes("确认规格并开始拆解")&&b.disabled)'));assert.deepEqual(real.runIds(),real.initialRuns);assert.equal(real.calls.length,real.initialCalls);assert.deepEqual(real.requests,[]);
   metrics.realServer={renderedChair:true,technicalStepsOnlyInSpec:true,correctDigest:true,staleHash:409,modeMismatch:409,newRuns:real.runIds().length-real.initialRuns.length,browserWrites:real.requests.length,transport:real.calls};
   await cdp('Page.navigate',{url:'about:blank'});
  }
  assert(!calls.some(s=>s.includes('private.env')||s.includes('src%2Fapp.ts')));assert.deepEqual(writes,[]);
 }
 }
 assert.deepEqual(errors,[]);await writeFile(join(output,tag+'-metrics.json'),JSON.stringify(metrics,null,2));console.log(tag,JSON.stringify(metrics));
}finally{
 if(ws?.readyState===1&&cdp)await cdp('Browser.close').catch(()=>{});ws?.close();await Promise.race([exit,sleep(1200)]);
 if(child.exitCode===null&&child.signalCode===null)child.kill();server.closeAllConnections();server.close();
 if(real)await real.close();
 const dir=await realpath(profile).catch(()=>null);if(dir&&dirname(dir)===temp&&basename(dir).startsWith('workflow-docs-'))await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
