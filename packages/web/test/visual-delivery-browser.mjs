// Normal production interface + real loopback API, isolated TEMP repository and mock runner.
// Usage (Node 22+): node test/visual-delivery-browser.mjs <absolute-browser> [evidence-directory]
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
const browser=process.argv[2]??'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
assert(isAbsolute(browser));
const temp=await realpath(await mkdtemp(join(tmpdir(),'visual-accept-'))),profile=join(temp,'browser'),root=join(temp,'source');
const out=process.argv[3]?resolve(process.argv[3]):undefined;
if(out)await mkdir(out,{recursive:true});
process.env.AGENT_RUNNER='mock';process.env.AGENT_WORKSPACE='temp';
process.env.AGENT_DATA_DIR=join(temp,'data');process.env.AGENT_TARGET_DIR=root;
process.env.GIT_CONFIG_NOSYSTEM='1';process.env.GIT_CONFIG_GLOBAL=join(temp,'isolated.gitconfig');
process.env.AGENT_WORKTREE_DIR=join(temp,'work');process.env.AGENT_ARTIFACT_DIR=join(temp,'artifacts');
const require=createRequire(new URL('../../server/package.json',import.meta.url));
const {tsImport}=require('tsx/esm/api');
const {newSupervisorFacts,runSettlementEvent}=await import(new URL('../../core/dist/index.js',import.meta.url));
const {buildApp}=await tsImport('../../server/src/app.ts',import.meta.url);
const {visualDimensions}=await tsImport('../../server/src/visual-evidence.ts',import.meta.url);
const trace=(step)=>{if(process.env.TRACE_VISUAL_E2E==='1')console.log('[visual-check] '+step);};
trace('load isolated service');const ctx=await buildApp({logPath:join(temp,'data','events.jsonl'),logger:false,webRoot:fileURLToPath(new URL('../dist/',import.meta.url))});
let owner,control,page;
async function socket(url){
  const ws=new WebSocket(url);await once(ws,'open',{signal:AbortSignal.timeout(8000)});
  let id=0;const wait=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&wait.has(m.id)){const [ok,no,t]=wait.get(m.id);clearTimeout(t);wait.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
  ws.addEventListener('close',()=>{for(const [,no,t] of wait.values()){clearTimeout(t);no(Error('Browser disconnected'));}wait.clear();});
  return {ws,send(method,params={}){return new Promise((ok,no)=>{const index=++id,t=setTimeout(()=>{wait.delete(index);no(Error('Browser timeout: '+method));},12000);wait.set(index,[ok,no,t]);ws.send(JSON.stringify({id:index,method,params}));});}};
}
const evalPage=async(expression)=>{const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value;};
async function waitFor(expr,ms=14000){const end=Date.now()+ms;while(Date.now()<end){if(await evalPage(expr).catch(()=>false))return;await sleep(100);}throw Error('Timeout: '+expr+'; page: '+(await evalPage('document.body.innerText')).slice(-1200));}
const shot=async(format='png')=>Buffer.from((await page.send('Page.captureScreenshot',{format,captureBeyondViewport:false})).data,'base64');
async function navigate(url){await page.send('Page.navigate',{url});await waitFor('document.readyState==="complete"');}
async function metrics(width,height){await page.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});}
const html=(b)=>'<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}html{scrollbar-width:none}body{font:15px "Microsoft YaHei",system-ui;margin:0;background:'+(b?'#e8f0e8':'#f6ede4')+';color:#20332f;padding:16px 32px}header{display:flex;justify-content:space-between;align-items:center;padding-bottom:14px;border-bottom:1px solid #264b402e}header b{letter-spacing:3px}.hint{font-size:12px;color:#536961}main{display:grid;grid-template-columns:'+(b?'38% 1fr':'1fr 38%')+';gap:18px;margin:20px 0}section,.stats{background:#fffdf5;border:1px solid #c9d1bb;border-radius:18px;padding:22px}.hero{background:'+(b?'#315b48':'#254941')+';color:#fff6df;position:relative;overflow:hidden;display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;height:240px}.hero:after{content:"";position:absolute;width:230px;height:230px;border:35px solid #afc89d44;border-radius:50%;right:-25%;bottom:-63%}small{font-size:12px;letter-spacing:.07em}h1{font-size:40px;line-height:1.15;margin:10px 0;letter-spacing:-.05em}h2{font-size:20px;margin:4px 0 16px}.stop{border-top:1px solid #d9dfd3;padding:12px 0;display:flex;justify-content:space-between}strong{font-size:26px}.stats{display:flex;justify-content:space-between;padding:12px 22px}.stats div{display:grid;gap:2px}.pill{font-size:12px;background:#e2b882;color:#243b32;border-radius:20px;padding:4px 10px}</style><header><b>山野手记 / FIELDNOTES</b><span class=hint>周末行程 · 本地演示样本</span></header><main>'
+(b?'':'<section class=hero><small>FIELD GUIDE / 012</small><h1>在溪谷<br>慢走一天</h1><span class=pill>周六 · 出发</span></section>')+'<section><small>ITINERARY</small><h2>今日路线</h2><div class=stop><b>清晨 · 石桥</b><small>08:20</small></div><div class=stop><b>午后 · 茶园</b><small>12:30</small></div><div class=stop><b>黄昏 · 河湾</b><small>16:45</small></div></section>'+(b?'<section class=hero><small>ROUTE STUDY / 02</small><h1>溪边的<br>慢生活</h1><span class=pill>沿河 · 徒步</span></section>':'')+'</main><div class=stats><div><small>里程</small><strong>8.2 km</strong></div><div><small>步行时间</small><strong>3.4 h</strong></div><div><small>停靠点</small><strong>03</strong></div></div>';
try{
  trace('start isolated browser');await mkdir(profile);await mkdir(root);
  const origin=await ctx.app.listen({port:0,host:'127.0.0.1'});
  owner=spawn(browser,['--headless=new','--disable-gpu','--disable-background-networking','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
  let lines=[];const until=Date.now()+20000;
  while(!lines.length&&Date.now()<until){await sleep(100);lines=(await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(()=>'' )).trim().split(/\s+/).filter(Boolean);}
  assert.match(lines[0]??'',/^\d+$/);
  control=await socket('ws://127.0.0.1:'+lines[0]+lines[1]);
  const targets=await (await fetch('http://127.0.0.1:'+lines[0]+'/json/list')).json();
  page=await socket(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await page.send('Page.enable');await page.send('Runtime.enable');await page.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  trace('capture two fixture layouts');await metrics(780,440);
  const paths=['visuals/captures/A-riverside-weekend.png','visuals/concepts/B-route-first.webp'];
  const files=[];
  for(const [index,path] of paths.entries()){
    await navigate('data:text/html;charset=utf-8,'+encodeURIComponent(html(index)));
    await waitFor('document.querySelectorAll(".stop").length===3');
    await evalPage('document.fonts.ready.then(()=>true)');await sleep(120);
    const data=await shot(index?'webp':'png');assert(data.length>5000);
    assert.deepEqual(visualDimensions(data,index?'image/webp':'image/png'),[780,440]);
    assert.deepEqual(visualDimensions(await shot('jpeg'),'image/jpeg'),[780,440]);await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),data);files.push({path,bytes:data.length});
  }
  const longName='fieldnotes-layout-reference-'+('s'.repeat(54));
  const qaFiles=[];
  for(const [path,src] of [['visuals/captures/earlier/'+longName+'.png',paths[0]],['visuals/concepts/later/'+longName+'.webp',paths[1]],['visuals/demos/unavailable.png',null]]){
    const data=src?await readFile(join(root,src)):Buffer.from('Unavailable preview fixture, not an image.');
    await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),data);qaFiles.push({path,bytes:data.length});
  }
  const git=(...args)=>execFileSync('git',['-c','user.name=Visual review fixture','-c','user.email=fixture@example.test',...args],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  await writeFile(join(root,'README.md'),'Fixture notes only.');
  git('init','-q');git('add','.');git('commit','-qm','review candidates');
  const id='visual-accept',nodeId='weekend-design',at=new Date().toISOString(),commit=git('rev-parse','HEAD'),revision='v1.0.0';
  git('update-ref','refs/orchestrator/published/'+id+'/'+nodeId+'/commit',commit);
  git('update-ref','refs/orchestrator/published/'+id+'/notes/commit',commit);
  git('update-ref','refs/orchestrator/published/'+id+'/readability/commit',commit);
  await ctx.store.registerProjectRun(id,root);
  await ctx.store.emit({type:'run.created',runId:id,at,run:{id,workspaceRoot:root,title:'山野手记 · 两种行程布局（演示样本）',goal:'Compare two design layouts',summary:'',stage:'execute',createdAt:at,frozenAt:at,specVersion:'1',supervisor:newSupervisorFacts(),
    nodes:{[nodeId]:{id:nodeId,type:'implement',title:'行程首页视觉方向',description:'',dependsOn:[],attempts:1,maxAttempts:2,files:paths,deliverables:paths.map(path=>({path})),finishedAt:at,publishedCommit:commit,
      delivery:{storage:'project',revision,fileCount:files.length,files,removed:[]}},
      readability:{id:'readability',type:'implement',title:'长文件名与失效图片（验收样本）',description:'',dependsOn:[],attempts:1,maxAttempts:2,files:qaFiles.map(f=>f.path),deliverables:qaFiles.map(f=>({path:f.path})),finishedAt:at,publishedCommit:commit,
        delivery:{storage:'project',revision,fileCount:qaFiles.length,files:qaFiles,removed:[]}},
      notes:{id:'notes',type:'implement',title:'交付说明',description:'',dependsOn:[],attempts:1,maxAttempts:2,files:['README.md'],deliverables:[{path:'README.md'}],finishedAt:at,publishedCommit:commit,
        delivery:{storage:'project',revision,fileCount:1,files:[{path:'README.md',bytes:Buffer.byteLength('Fixture notes only.')}],removed:[]}}},nodeOrder:[nodeId,'readability','notes']}});
  trace('review committed captures in production interface');await metrics(1440,1060);
  const review=origin+'/preview?'+new URLSearchParams({runId:id,visual:'1',nodeId,expectedCommit:commit,expectedRevision:revision});
  await navigate(review);await waitFor('document.querySelectorAll(".vr-photo img").length===2&&[...document.querySelectorAll(".vr-photo img")].every(e=>e.complete&&e.naturalWidth===780)');
  await evalPage('document.fonts.ready.then(()=>true)');await sleep(200);
  const buttons=(selector,text)=>'Array.from(document.querySelectorAll('+JSON.stringify(selector)+')).find(e=>e.textContent.includes('+JSON.stringify(text)+')).click()';
  await evalPage(buttons('.vr-card:nth-child(2) .vr-actions button','选作参考'));
  await waitFor('document.querySelector(".vr-card:nth-child(2)").dataset.chosen==="true"');
  if(out)await writeFile(join(out,'visual-review-gallery.png'),await shot());
  if(out){await metrics(390,844);await evalPage('document.querySelector(".visual-review").scrollIntoView({block:"start",behavior:"instant"});window.scrollBy(0,-54)');await sleep(120);await writeFile(join(out,'visual-review-mobile.png'),await shot());await metrics(1440,1060);await evalPage('window.scrollTo(0,0)');}
  await evalPage(buttons('.vr-card:nth-child(1) .vr-actions button','加入对照'));await evalPage(buttons('.vr-card:nth-child(2) .vr-actions button','加入对照'));
  await evalPage(buttons('.vr-compare button','查看对照'));await waitFor('document.querySelector(".vr-dialog")?.open&&document.querySelectorAll(".vr-lightbox img").length===2');
  await sleep(100);if(out)await writeFile(join(out,'visual-review-compare.png'),await shot());
  await evalPage('document.querySelector(".vr-dialog-head button").click()');
  await evalPage(buttons('.vr-response button','发给编排器'));
  await waitFor('document.querySelector(".vr-history")?.innerText.includes("B route first")');
  assert(ctx.store.history.some(e=>e.type==='orchestrator.message'&&e.feedbackNodeId===nodeId&&e.visualChoice?.path===paths[1]&&e.visualChoice.intent==='preference'));
  assert(!ctx.store.snapshot.runs[id].completedAt);
  await navigate(review);await waitFor('document.querySelector(".vr-history")?.innerText.includes("B route first")');
  await evalPage('document.querySelector(".vr-history a").click()');await waitFor('Boolean(document.querySelector("[data-flow-dialogue]"))');
  await navigate(review.replace('nodeId='+nodeId,'nodeId=notes'));await waitFor('document.querySelector(".vr-empty")?.innerText.includes("没有可预览的图片") && !document.querySelector(".vr-grid img")');
  trace('compact, keyboard and error paths');await metrics(390,844);
  await page.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await navigate(review.replace('nodeId='+nodeId,'nodeId=readability'));
  await waitFor('document.querySelectorAll(".vr-card").length===3 && document.querySelectorAll(".vr-card .vr-photo:enabled").length===2 && [...document.querySelectorAll(".vr-photo")].some(b=>b.innerText.includes("解码失败"))');
  const card=(i)=>'.vr-card:nth-child('+i+')';
  assert.equal(await evalPage('document.querySelectorAll(".vr-origin").length'),2);
  assert.deepEqual(await evalPage('Array.from(document.querySelectorAll(".vr-origin"),e=>e.textContent)'),['visuals/captures/earlier/','visuals/concepts/later/']);
  assert(await evalPage('[...document.querySelectorAll(".vr-photo:enabled,.vr-actions button:enabled")].every(e=>e.getAttribute("aria-label")?.includes("/"))'));
  assert(await evalPage('[...document.querySelectorAll(".vr-card:nth-child(3) button")].every(b=>b.disabled)'));
  await evalPage(buttons(card(1)+' .vr-actions button','选作参考'));
  await waitFor('document.querySelector(".vr-response small").innerText.includes("earlier/")');
  await evalPage(buttons(card(1)+' .vr-actions button','已选作参考'));await waitFor('document.querySelector(".vr-response button")?.disabled');
  await evalPage(buttons(card(1)+' .vr-actions button','选作参考'));
  assert(await evalPage('document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector(".visual-review").scrollWidth<=document.querySelector(".visual-review").clientWidth+1'));
  await page.send('Accessibility.enable');
  const ax=(await page.send('Accessibility.getFullAXTree')).nodes;
  assert(ax.some(n=>n.name?.value==='选作参考：'+qaFiles[0].path && n.properties?.some(p=>p.name==='pressed' && String(p.value?.value)==='true')));
  assert(ax.some(n=>n.name?.value==='加入对照：unavailable' && n.properties?.some(p=>p.name==='disabled' && p.value?.value===true)));
  if(out){await evalPage('document.querySelector(".vr-grid").scrollIntoView({block:"start",behavior:"instant"})');await writeFile(join(out,'visual-review-narrow.png'),await shot());}
  const key=async(key,code,windowsVirtualKeyCode)=>{for(const type of ['keyDown','keyUp'])await page.send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode,...(type==='keyDown'&&key==='Enter'?{text:'\r'}:{})});};
  await evalPage('document.querySelector(".vr-photo").focus()');assert(await evalPage('document.hasFocus() && document.activeElement===document.querySelector(".vr-photo")'));
  await key('Enter','Enter',13);trace('keyboard activated: '+await evalPage('JSON.stringify([!!document.querySelector(".vr-dialog")?.open,document.activeElement?.tagName,document.activeElement?.getAttribute("aria-label")])'));
  await waitFor('document.querySelector(".vr-dialog")?.open && document.activeElement===document.querySelector(".vr-dialog-head button")');
  assert(await evalPage('document.querySelector(".vr-dialog").scrollWidth<=document.querySelector(".vr-dialog").clientWidth+1'));
  await key('Escape','Escape',27);await waitFor('!document.querySelector(".vr-dialog") && document.activeElement===document.querySelector(".vr-photo")');
  await evalPage(buttons(card(1)+' .vr-actions button','加入对照'));await evalPage(buttons(card(2)+' .vr-actions button','加入对照'));
  await evalPage(buttons('.vr-compare button','查看对照'));
  await waitFor('document.querySelector(".vr-dialog")?.open && document.querySelectorAll(".vr-dialog figure").length===2');
  assert(await evalPage('document.querySelectorAll(".vr-dialog figure")[1].getBoundingClientRect().top>=document.querySelectorAll(".vr-dialog figure")[0].getBoundingClientRect().bottom-1 && document.querySelector(".vr-dialog").scrollWidth<=document.querySelector(".vr-dialog").clientWidth+1'));
  await key('Escape','Escape',27);await waitFor('!document.querySelector(".vr-dialog")');
  const version=(await (await fetch(origin+'/api/runs/'+id+'/nodes/readability/visual-review?'+new URLSearchParams({expectedCommit:commit,expectedRevision:revision}))).json()).graphVersion;
  // A second client signs the isolated fixture while this user is still looking at the old graph.
  assert(Number.isSafeInteger(version)&&version>0);
  const settlement=runSettlementEvent(ctx.store.snapshot.runs[id],new Date().toISOString());assert(settlement);await ctx.store.emit(settlement);
  const sign=await ctx.app.inject({method:'POST',url:'/api/runs/'+id+'/supervisor/commands',payload:{requestId:'visual-fixture-sign',expectedGraphVersion:version,command:{kind:'confirm',deliveryVersion:'1'}}});
  assert.equal(sign.statusCode,200,sign.body);const signedAt=ctx.store.snapshot.runs[id].completedAt;assert(signedAt);
  // Observe the request and status only. Its body and the returned response are unchanged.
  await evalPage(`(()=>{const original=window.fetch;window.fetch=async(url,options)=>{if(String(url).endsWith('/messages') && options?.method==='POST'){window.fetch=original;window.__qaVisualPost=JSON.parse(options.body);const response=await original(url,options);window.__qaVisualStatus=response.status;return response;}return original(url,options);};})()`);
  await evalPage(buttons('.vr-response button','发给编排器'));
  await waitFor('document.querySelector(".vr-feedback")?.innerText.includes("重新核对")&&document.querySelector(".vr-response button")?.disabled && document.querySelectorAll(".vr-card[data-chosen=true]").length===0');
  assert.equal(await evalPage('window.__qaVisualStatus'),409);
  assert.equal(await evalPage('window.__qaVisualPost.expectedGraphVersion'),version);
  assert.equal(await evalPage('window.__qaVisualPost.visualChoice.path'),qaFiles[0].path);
  assert(!ctx.store.history.some(e=>e.type==='orchestrator.message'&&e.feedbackNodeId==='readability'));
  await waitFor('document.querySelector(".vr-response label").innerText.includes("新修订") && !document.querySelector(".vr-card .vr-actions button").disabled');
  await evalPage(buttons(card(1)+' .vr-actions button','选作参考'));await evalPage(buttons('.vr-response button','发给编排器'));
  await waitFor('document.querySelector(".vr-feedback")?.innerText.includes("新修订提议已记录")');
  assert.equal(ctx.store.snapshot.runs[id].completedAt,signedAt);
  assert(ctx.store.history.some(e=>e.type==='orchestrator.message'&&e.feedbackNodeId==='readability'&&e.visualChoice?.intent==='revision-proposal'));
  console.log('PASS: responsive 390px, duplicate/long filenames, bad image blocks all actions, accessibility tree, keyboard modal open/Escape/focus return, comparison stacking and bounds, real signoff conflict (409), fresh revision proposal without reopening the accepted graph.');
  console.log('PASS: text-only empty state, isolated normal UI, two genuine browser-captured fixture bitmaps, immutable gallery, comparison, PM selection, reload, PM dialogue. '+(out??''));
} finally{
  trace('close isolated browser/service');page?.ws.close();if(control){await control.send('Browser.close').catch(()=>{});control.ws.close();}else owner?.kill();
  ctx.app.server.closeAllConnections?.();await ctx.app.close();await sleep(400);await rm(temp,{recursive:true,force:true,maxRetries:6,retryDelay:250});
}
