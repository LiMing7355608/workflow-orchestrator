// Real signed V1 document projection + simulated persisted V2. Browser GET-only fixture.
// Usage: node test/project-plan-versions-browser.mjs <dist> <evidence-dir> <v1-projection.json> <signed-run-projection.json>
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const dist=await realpath(process.argv[2]),out=path.resolve(process.argv[3]);await mkdir(out,{recursive:true});
const v1=JSON.parse(await readFile(process.argv[4],'utf8')),room=v1.room,id=room.id;
const {run}=JSON.parse(await readFile(process.argv[5],'utf8')),node=run.nodes.find(n=>n.action==='merge');
const baseline={runId:run.id,commit:node.integrationCommit,deliveryRevision:node.delivery.revision,generation:1};
const reviewId='cdb9fe65-14da-4dc4-a1cc-53f1c623b244';
const genPlan=(revision)=>{
 const sections=[{id:'target',title:'优化目标',body:'在同一离线图书馆中改进检索、库存与交接。'},
 {id:'changes',title:'关键整改',body:revision===1?'保留离线运行，补充清晰的错误提示。':'保留离线运行，新增导出一致性与断网后恢复。'},
 {id:'architecture',title:'实施边界',body:'不改变原签收范围；保留本地入口、数据库及已验收接口。'},
 ...Array.from({length:8},(_,i)=>({id:'req'+i,title:'迭代验收 '+(i+1),body:'可独立核验的演练用例。'+('分别检查启动、输入、输出、恢复与交付。'.repeat(8))}))];
 const title='Smart Library OS · V2 整改项目计划（演练）',summary='本记录下独立整改稿，原 V1 不变。';
 const markdown='# '+title+'\n\n'+summary+'\n\n'+sections.map(s=>'## '+s.title+'\n\n'+s.body).join('\n\n');
 const sha256=createHash('sha256').update(markdown).digest('hex');
 return {plan:{revision,sha256,title,summary,sections,updatedAt:'2026-12-29T14:00:0'+revision+'Z',source:{kind:'meeting-plan',title:room.title,sha256:v1.sourceReportSha256,reference:'fixture/meeting-handoff.json',verified:true},artifactReady:true,artifactPath:'fixture/iteration-review-plans/'+reviewId+'.md'},markdown};
};
let current=null,artifactBad=false,adopted=[],fail=false;
const requests=[],foreign=[],errors=[],streams=new Set();
const edition=()=> current&&({sourceRunId:run.id,baseline,reviewId,mode:'mock',...current,plan:{...current.plan,artifactReady:!artifactBad},markdown:artifactBad?undefined:current.markdown,dialogueStatus:'ready',adoptions:adopted,versions:[]});
const replyData=()=>({meetingId:id,sources:[{sourceRunId:run.id,baseline,title:run.title}],editions:current?[edition()]:[]});
const host=createServer(async(req,res)=>{
 let u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,s=200)=>res.writeHead(s,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,url:u});if(req.method!=='GET')return send({message:'Browser fixture is read-only'},405);
 if(u==='/api/meetings')return send([{id,title:room.title,status:room.status,reportOutcome:room.reportOutcome,round:room.round,updatedAt:room.updatedAt}]);
 if(u==='/api/meetings/'+id)return send(room);
 if(u==='/api/meetings/'+id+'/iteration-plans')return fail?send({message:'模拟读取失败'},503):send(replyData());
 if(u==='/api/runs')return send([run]);if(u==='/api/runs/'+run.id)return send(run);
 if(u==='/api/runs/'+run.id+'/iteration-review'){
  const r=current&&{id:reviewId,status:'completed',baseline,reviewer:{id:'fixture-route',agentId:'opencode',model:'opencode-go/minimax-m3.1-flash',label:'OpenCode CLI'},mode:'mock',createdAt:'2026-12-29T14:00:00Z',updatedAt:current.plan.updatedAt,suggestions:[],plan:current.plan,dialogue:{sessionId:reviewId,mode:'app-managed',status:'ready',turns:[],requests:[]}};
  return send({baseline,eligible:false,reviewers:[],reviewAgents:[],workspaceRoot:'D:/fixture',review:r,reviews:r?[r]:[]});}
 if(u==='/api/agents')return send([]);if(u==='/api/runtime')return send({runner:'mock',workspace:'git',concurrency:2});
 if(u==='/api/agents/activity')return send({mode:'fixture',active:0,intervals:[]});if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:7,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))return send({},404);
 const file=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),rel=path.relative(dist,file);
 if(rel.startsWith('..')||path.isAbsolute(rel))return send({},404);
 try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(fn,label){let last;for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(75);}throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+host.address().port;
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);assert(exe);
const tmp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(tmp,'workflow-plan-window-'));
const cp=spawn(exe,['--headless=new','--disable-gpu','--disable-sync','--disable-extensions','--disable-background-networking','--no-first-run','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
const dead=new Promise(r=>{cp.once('exit',r);cp.once('error',r);});let sock;
try {
 const port=parseInt(await until(()=>readFile(path.join(profile,'DevToolsActivePort'),'utf8'),'devtools'),10);
 const page=await until(async()=>(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page'),'page');
 sock=new WebSocket(page.webSocketDebuggerUrl);await new Promise((ok,no)=>{sock.addEventListener('open',ok,{once:true});sock.addEventListener('error',no,{once:true});});
 const pending=new Map();let seq=0;sock.addEventListener('message',e=>{const m=JSON.parse(e.data);
  if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text);
  if(m.method==='Network.requestWillBeSent'&&/^https?:/.test(m.params.request.url)&&!m.params.request.url.startsWith(origin+'/'))foreign.push(m.params.request.url);
  if(pending.has(m.id)){const [ok,no]=pending.get(m.id);pending.delete(m.id);m.error?no(Error(m.error.message)):ok(m.result);}});
 const cmd=(method,params={})=>new Promise((ok,no)=>{let n=++seq;pending.set(n,[ok,no]);sock.send(JSON.stringify({id:n,method,params}));});
 const ev=async expression=>{const r=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
 const wait=(q,s)=>until(()=>ev(q),s);const click=async sel=>{const e='document.querySelector('+JSON.stringify(sel)+')';await wait('!!'+e,sel);await ev(e+'.click()');};
 const go=async u=>cmd('Page.navigate',{url:origin+u});
 const size=(width,height)=>cmd('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 const shot=async name=>{await ev('document.fonts.ready.then(()=>true)');await sleep(130);await writeFile(path.join(out,name+'.png'),Buffer.from((await cmd('Page.captureScreenshot',{format:'png'})).data,'base64'));};
 const article='document.querySelector(".plan-layout article")';
 const tab=n=>click('[data-project-plan-version="'+n+'"]');
 const refresh=()=>click('[aria-label="重新读取当前方案版本"]');
 const sameProject=()=>ev('new URLSearchParams(location.search).get("meeting")==='+JSON.stringify(id));
 const mobile=()=>ev('({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,version:document.querySelector(".project-edition-tabs").scrollWidth,reader:document.querySelector(".plan-layout article")?.clientWidth})');
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);await go('/documents');
 await wait('document.querySelectorAll(".docs-rows li").length===1','one original record');await click('.docs-rows a');await wait('!!'+article,'V1 reader');assert(await sameProject());
 await wait('!!document.querySelector("[data-project-plan-version=V2]")||!!document.querySelector("[data-project-plan-version]")','version bar');
 await ev(article+'.scrollTop=390');await sleep(180);const v1Scroll=await ev(article+'.scrollTop');assert(v1Scroll>0);
 const v1Text=await ev(article+'.textContent');const v1Digest=createHash('sha256').update(v1Text).digest('hex');await ev(article+'.scrollTop=390');await shot('01-original-V1-record');
 await tab(2);await wait('document.body.innerText.includes("尚未生成 V2")','honest empty state');assert(await sameProject());await shot('02-no-V2-yet');
 current=genPlan(1);await refresh();await wait('!!'+article+'&&'+article+'.innerText.includes("关键整改")','persisted V2');assert(await sameProject());
 await wait('document.body.innerText.includes("草案 · 待采纳")','draft status');await shot('03-V2-same-record');
 await ev(article+'.scrollTop=310');await sleep(180);const v2Scroll=await ev(article+'.scrollTop');assert(v2Scroll>0);
 await tab(1);await wait('!!'+article,'back V1');await sleep(120);assert.equal(createHash('sha256').update(await ev(article+'.textContent')).digest('hex'),v1Digest);assert(Math.abs(await ev(article+'.scrollTop')-v1Scroll)<8);
 await tab(2);await wait('!!'+article+'&&'+article+'.innerText.includes("关键整改")','return same V2');await sleep(120);assert(Math.abs(await ev(article+'.scrollTop')-v2Scroll)<8);
 await go('/documents?meeting='+id+'&planVersion=2');await wait('!!'+article,'reopen recorded V2');await sleep(130);assert(Math.abs(await ev(article+'.scrollTop')-v2Scroll)<8);
 const key='orchestrator.iteration-composer.v1:'+JSON.stringify([run.id,baseline.commit,baseline.deliveryRevision]);
 await ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify({text:'',reviewerId:'',receiptId:reviewId,picks:{},acceptedPlan:{reviewId,planRevision:1,planSha256:current.plan.sha256}}))+')');await refresh();
 await wait('document.body.innerText.includes("已采纳 · 待导入")','local selected exact version');
 adopted=[{runId:'fixture-v2-run',generation:2,planRevision:1,planSha256:current.plan.sha256,runStatus:'draft'}];await refresh();await wait('document.body.innerText.includes("已导入运行")','actual adoption pointer');
 const old=current.plan.sha256;current=genPlan(2);await refresh();await wait(article+'.innerText.includes("断网后恢复")','newest persisted revision');assert(!await ev('document.querySelector(".project-plan-state").innerText.includes("已导入")'));
 await wait('document.body.innerText.includes("草案 · 待采纳")','old adoption cannot masquerade as current');
 assert.notEqual(current.plan.sha256,old);await ev(article+'.scrollTop=0');await shot('04-latest-V2-revision');
 artifactBad=true;await refresh();await wait('document.body.innerText.includes("尚未通过当前落盘校验")','unverified artifact cannot display');assert(!await ev('!!'+article));artifactBad=false;await refresh();await wait('!!'+article,'verified file restored');
 await size(390,844);await sleep(230);const narrow=await mobile();assert.equal(narrow.width,narrow.scroll);await shot('05-mobile-plan-version');
 await size(1440,900);await go('/documents');await wait('document.querySelectorAll(".docs-rows li").length===1','no duplicate project entries');await click('.docs-rows a');await tab(2);await wait('!!'+article,'reader again');
 await click('a[href*="iterationReview="]');await wait('!!document.querySelector("dialog.iteration-composer[open]")','link opens existing review composer');
 assert.equal(await ev('location.pathname'),'/runs/'+run.id);assert.equal(requests.filter(r=>r.method!=='GET').length,0);assert.deepEqual(errors,[]);assert.deepEqual(foreign,[]);
 const result={pass:true,meetingId:id,runId:run.id,realV1ReportSha256:v1.sourceReportSha256,realV1RenderedSha256:v1Digest,baseline,v1Scroll,v2Scroll,narrow,fixtureRevision:current.plan.revision,actualModelCalls:0,actualPMCalls:0,actualDrafts:0,foreign,errors,checks:['one original document entry, not duplicate project','V1 immutable and V2 empty truthfully before generation','same meeting query on version switch','V2 reads exact persisted plan markdown only','both versions scroll restored','reopened V2 position restored','local exact adoption distinct from imported run','old adoption not applied to revised hash','artifact failure does not show unverified text','version refresh uses only GET','mobile no page overflow','existing iteration wizard opens without model call']};
 await writeFile(path.join(out,'plan-window-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-plan-window-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});}
