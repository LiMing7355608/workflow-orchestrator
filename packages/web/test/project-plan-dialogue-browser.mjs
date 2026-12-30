// Same project reader/wizard browser replay; only local simulated dialogue POSTs.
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

run.sourceMeetingId=id;

const second='6f4c1053-b496-4d4b-ae46-c99b6b84e29d';
const states=new Map([reviewId,second].map((key,index)=>[key,{...genPlan(1),turns:[{id:key+'-initial',role:'assistant',text:index?'另一份独立审查演练记录':'已生成完整V2整改方案（演练），请继续提出反馈。',at:'2026-12-29T14:00:00Z'}],requests:[],status:'ready'}]));
const requests=[],foreign=[],errors=[],streams=new Set();let simulations=0,drop=false,failNext=false,advanceOnProjectRead=false;
const model={id:'fixture-route',agentId:'opencode',model:'opencode-go/minimax-m3.1-flash',label:'OpenCode CLI'};
function edition(key){
 const s=states.get(key);return {sourceRunId:run.id,baseline,reviewId:key,mode:'mock',plan:s.plan,markdown:s.markdown,dialogueStatus:s.status,adoptions:[],versions:[]};
}
function receipt(key){
 const s=states.get(key);return {id:key,status:'completed',baseline,reviewer:model,mode:'mock',createdAt:'2026-12-29T14:00:00Z',updatedAt:s.plan.updatedAt,suggestions:[],plan:s.plan,dialogue:{sessionId:key,mode:'app-managed',status:s.status,error:s.error,turns:s.turns,requests:s.requests}};
}
const team={plannerAgentId:'opencode',planModel:'fixture/pm',modelGrants:{implement:[{agentId:'opencode',model:'fixture/implementation'}],review:[{agentId:'opencode',model:'fixture/reviewer'}]},concurrency:2};
const view=()=>({baseline,eligible:true,reviewers:[model],reviewAgents:[{agentId:'opencode',label:'OpenCode CLI'}],workspaceRoot:'D:/fixture',previousTeam:team,review:receipt(reviewId),reviews:[receipt(reviewId),receipt(second)]});
const replyData=()=>({meetingId:id,sources:[{sourceRunId:run.id,baseline,title:run.title}],editions:[edition(reviewId),edition(second)]});
const host=createServer(async(req,res)=>{
 let u=new URL(req.url,'http://127.0.0.1').pathname;
 const send=(v,s=200)=>res.writeHead(s,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(v));
 requests.push({method:req.method,url:u});
 if(u==='/api/runs/'+run.id+'/iteration-review/dialogue'&&req.method==='POST'){
  let raw='';for await(const chunk of req)raw+=chunk;const b=JSON.parse(raw);assert(states.has(b.reviewId));assert(b.authorized);
  const s=states.get(b.reviewId),known=s.requests.find(r=>r.requestId===b.requestId);
  if(known){assert.equal(known.baseRevision,b.expectedPlanRevision);assert.equal(known.baseSha256,b.expectedPlanSha256);return send(view(),202);}
  if(b.expectedPlanRevision!==s.plan.revision||b.expectedPlanSha256!==s.plan.sha256)return send({error:'iteration_review_plan_stale',message:'模拟方案过期'},409);
  assert.match(b.requestId,/^[a-f0-9-]{36}$/i);assert(s.status!=='running');
  const q={requestId:b.requestId,status:'running',baseRevision:b.expectedPlanRevision,baseSha256:b.expectedPlanSha256};s.requests.push(q);
  s.turns.push({id:b.requestId,role:'user',text:b.message,requestId:b.requestId,at:new Date().toISOString()});
  simulations++;s.status='running';s.error=undefined;
  const failed=failNext;failNext=false;
  setTimeout(()=>{
   if(failed){s.status='failed';s.error='模拟额度不足';q.status='failed';return;}
   const next=genPlan(s.plan.revision+1);s.plan=next.plan;s.markdown=next.markdown;q.status='completed';s.status='ready';
   s.turns.push({id:b.requestId+'-answer',role:'assistant',text:'已根据反馈修订同一计划（演练）',requestId:b.requestId,at:new Date().toISOString()});
  },550);
  if(drop){drop=false;res.destroy();return;}return send(view(),202);
 }
 if(req.method!=='GET')return send({message:'No other write is allowed'},405);
 if(u==='/api/meetings')return send([{id,title:room.title,status:room.status,reportOutcome:room.reportOutcome,round:room.round,updatedAt:room.updatedAt}]);
 if(u==='/api/meetings/'+id)return send(room);
 if(u==='/api/meetings/'+id+'/iteration-plans'){
  if(advanceOnProjectRead){advanceOnProjectRead=false;const s=states.get(reviewId),next=genPlan(s.plan.revision+1);s.plan=next.plan;s.markdown=next.markdown;}
  return send(replyData());}
 if(u==='/api/runs')return send([run]);if(u==='/api/runs/'+run.id)return send(run);
 if(u==='/api/runs/'+run.id+'/iteration-review')return send(view());
 if(u==='/api/agents')return send([{id:'opencode',label:'OpenCode CLI',transport:'cli',defaultModel:'fixture/pm',enabled:true,availability:'ready',launch:{bin:'fixture',args:[],stdin:true,parser:'plain',modelArgs:['--model','{model}']},capabilities:{streaming:true,structured:true,resume:true,tools:true},permissionArgs:{},session:{derive:'none'},timeoutMs:2000}]);
 if(u==='/api/runtime')return send({runner:'mock',workspace:'git',concurrency:2});
 if(u==='/api/agents/activity')return send({mode:'fixture',active:0,intervals:[]});if(u.endsWith('/supervisor'))return send({enabled:true,graphVersion:7,holds:[],receipts:[],awaitingConfirmation:false,deliveries:[]});
 if(u.endsWith('/blackboard'))return send({entries:[],hasOutput:false});if(u==='/api/unavailable-runs')return send([]);
 if(u==='/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': fixture\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(u.startsWith('/api/'))return send({},404);
 const file=path.extname(u)?path.resolve(dist,'.'+u):path.join(dist,'index.html'),rel=path.relative(dist,file);
 if(rel.startsWith('..')||path.isAbsolute(rel))return send({},404);
 try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream'});res.end(bytes);}catch{return send({},404);}
});
async function until(fn,label){let last;for(let i=0;i<160;i++){try{const v=await fn();if(v)return v;}catch(e){last=e;}await sleep(75);}throw Error(label+': '+(last?.message||'timed out'));}
await new Promise(r=>host.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+host.address().port;
const exe=process.env.CHROMIUM_PATH||['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);assert(exe);
const tmp=await realpath(os.tmpdir()),profile=await mkdtemp(path.join(tmp,'workflow-plan-dialogue-'));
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

 const article='document.querySelector(".plan-layout article")',dialog='document.querySelector("dialog.iteration-composer[open]")';
 const editor='.ip-feedback textarea';
 const type=async(sel,text)=>{await wait('!!document.querySelector('+JSON.stringify(sel)+')&&!document.querySelector('+JSON.stringify(sel)+').disabled',sel+' editable');await ev('document.querySelector('+JSON.stringify(sel)+').focus()');await ev('document.querySelector('+JSON.stringify(sel)+').select()');await cmd('Input.insertText',{text});};
 const value=sel=>ev('document.querySelector('+JSON.stringify(sel)+')?.value');
 const chosen=key=>wait('document.querySelector("[data-plan-dialogue]")?.dataset.reviewId==='+JSON.stringify(key),'exact review '+key);
 const select=async key=>{await ev('(()=>{const s=document.querySelector(".project-edition-select select");s.value='+JSON.stringify(key)+';s.dispatchEvent(new Event("change",{bubbles:true}));})()');await chosen(key);};
 const key='orchestrator.iteration-composer.v1:'+JSON.stringify([run.id,baseline.commit,baseline.deliveryRevision]);
 const draft=()=>ev('JSON.parse(localStorage.getItem('+JSON.stringify(key)+'))');
 const url='/documents?meeting='+id+'&planVersion=2&planReview='+reviewId+'&planChat=1';
 await cmd('Runtime.enable');await cmd('Page.enable');await cmd('Network.enable');await size(1440,900);
 await go('/documents?meeting='+id);await wait('!!'+article,'V1 original');const v1Digest=createHash('sha256').update(await ev(article+'.textContent')).digest('hex');assert(!await ev('!!document.querySelector("[data-plan-dialogue]")'));
 await ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify({text:'保留馆藏表格及旧团队设置',reviewerId:'',receiptId:reviewId,picks:{},team:{...team,concurrency:4},step:1}))+')');
 await go('/runs/'+run.id+'?iterate=1&iterationReview='+reviewId);await wait('!!'+dialog,'original wizard');
 await wait('!!document.querySelector("[data-read-iteration-plan]")','read plan entry');
 assert(!await ev('!!'+dialog+'.querySelector(".ir-manual textarea")'));await type(editor,'补充断网恢复验收');
 await click('[data-read-iteration-plan]');await wait('location.pathname==="/documents"','same project plan navigation');await chosen(reviewId);
 assert.equal(await value(editor),'补充断网恢复验收');assert.equal((await draft()).text,'保留馆藏表格及旧团队设置');
 assert.equal(requests.filter(r=>r.method!=='GET').length,0);await wait(article+'.innerText.includes("关键整改")','persisted original revision');
 await shot('01-reader-original-dialogue');
 drop=true;await click('[data-send-feedback]');
 await wait('document.body.innerText.includes("断网后恢复")','sync revised V2 text');
 await wait('document.querySelector("[data-plan-dialogue]").innerText.includes("已根据反馈修订同一计划")','public reply');
 assert.equal(simulations,1);assert.equal(states.get(reviewId).requests.length,1);assert.equal(states.get(reviewId).plan.revision,2);
 await go(url);await chosen(reviewId);await wait(article+'.innerText.includes("断网后恢复")','reopened persisted revision');
 assert.equal(simulations,1);await shot('02-reader-revised-dialogue');
 await click('[data-project-plan-version="1"]');await wait('!!'+article+'&&!document.querySelector("[data-plan-dialogue]")','V1 no review chat');
 assert.equal(createHash('sha256').update(await ev(article+'.textContent')).digest('hex'),v1Digest);
 await go(url);await chosen(reviewId);await type(editor,'仅本审查A未发送');
 await select(second);assert.equal(await value(editor),'');await type(editor,'仅本审查B未发送');
 await select(reviewId);assert.equal(await value(editor),'仅本审查A未发送');assert.equal(simulations,1);
 await click('[data-toggle-plan-chat]');await wait('!document.querySelector("[data-plan-dialogue]")','collapse');await click('[data-toggle-plan-chat]');await chosen(reviewId);assert.equal(await value(editor),'仅本审查A未发送');
 failNext=true;await click('[data-send-feedback]');await wait('document.querySelector("[data-plan-dialogue]").innerText.includes("模拟额度不足")','honest failed receipt');
 assert.equal(states.get(reviewId).plan.revision,2);assert.equal(simulations,2);
 await size(390,844);await sleep(230);const narrow=await ev('({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})');assert.equal(narrow.width,narrow.scroll);await shot('03-mobile-reader-dialogue');
 await size(1440,900);await type(editor,'还需补充异常提示');await click('[data-send-feedback]');await wait('document.querySelector(".project-edition-meta").innerText.includes("修订 3")','third exact revision');
 await wait('!document.querySelector("[data-reader-adopt]").disabled','adoption after review settled');await shot('04-reader-final-config-action');
 advanceOnProjectRead=true;await click('[data-reader-adopt]');
 await wait('document.querySelector(".project-edition-meta").innerText.includes("修订 4")','stale plan updates first');
 assert.equal(await ev('location.pathname'),'/documents');await wait('!document.querySelector("[data-reader-adopt]").disabled','fresh adopted configuration allowed');
 await click('[data-reader-adopt]');await wait('location.pathname==='+JSON.stringify('/runs/'+run.id)+'&&!!document.querySelector("[data-iteration-team]")','direct next configuration without execution');
 const accepted=await draft();assert.equal(accepted.acceptedPlan.reviewId,reviewId);assert.equal(accepted.acceptedPlan.planRevision,4);assert.equal(accepted.acceptedPlan.planSha256,states.get(reviewId).plan.sha256);assert.equal(accepted.text,'保留馆藏表格及旧团队设置');assert.equal(accepted.team.concurrency,4);
 assert.equal(accepted.feedbackTexts[second],'仅本审查B未发送');
 assert.equal(simulations,3);assert(requests.filter(r=>r.method!=='GET').every(r=>r.url.endsWith('/iteration-review/dialogue')));assert.deepEqual(foreign,[]);assert.deepEqual(errors,[]);
 await shot('05-direct-team-setup');const result={pass:true,meetingId:id,runId:run.id,reviewId,baseline,revision:4,v1Digest,narrow,simulations,actualModelCalls:0,actualPMCalls:0,actualDrafts:0,errors,foreign,checks:['existing wizard direct project plan reading link','explicit same review transcript and persisted unsent text','navigation sends no POST','lost ACK resolved with one simulation','reading reflects same artifact revision and public reply','reopen same revision; no auto calls','V1 immutable without chat','independent review drafts never mix','chat hide/reopen preserves draft','failed feedback leaves last plan','390px no overflow','stale plan is re-read before adoption','explicit adopt enters step 2 with exact latest plan and previous manual requirement']};
 await writeFile(path.join(out,'reader-dialogue-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(sock?.readyState===WebSocket.OPEN)sock.send(JSON.stringify({id:9999999,method:'Browser.close'}));sock?.close();await Promise.race([dead,sleep(1000)]);if(cp.exitCode===null)cp.kill();for(const s of streams)s.end();host.closeAllConnections();host.close();
 const resolved=await realpath(profile);if(path.dirname(resolved)===tmp&&path.basename(resolved).startsWith('workflow-plan-dialogue-'))await rm(resolved,{force:true,recursive:true,maxRetries:5,retryDelay:160});}
