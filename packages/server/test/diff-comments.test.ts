import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,afterEach,vi} from 'vitest';
import {buildApp,type AppContext} from '../src/app.js';
import {ArtifactStore} from '../src/artifacts.js';
import {diffAnchor,visibleToExecution,executionReviewEvents} from '../src/diff-comments.js';

const runId='run-collab-core',nodeId='impl-account',url='/api/runs/'+runId+'/nodes/'+nodeId+'/diff-comments';
let root='',ctx:AppContext|undefined;
const at=()=>new Date().toISOString();
afterEach(async()=>{await ctx?.app.close();ctx=undefined;if(root)await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});root='';vi.unstubAllEnvs();});
async function open(){
  if(!root)root=await mkdtemp(join(tmpdir(),'wf-inline-review-'));
  vi.stubEnv('AGENT_ARTIFACT_DIR',join(root,'artifacts'));
  ctx=await buildApp({logPath:join(root,'journal.jsonl'),catalog:[],logger:false});
  return ctx;
}
const post=(path:string,payload:object)=>ctx!.app.inject({method:'POST',url:path,payload});
it('anchors only actual added/removed lines across hunks, paths and CRLF; rejects metadata or undecodable paths',()=>{
  const raw=['diff --git a/name b/name','--- a/name','+++ b/name','@@ -9,2 +9,2 @@',' context','----content','++++content',
    'diff --git a/new b/new','new file mode 100644','--- /dev/null','+++ "b/\\344\\270\\255.txt"','@@ -0,0 +1 @@','+new'].join('\r\n');
  expect(diffAnchor(raw,4)).toBeUndefined();expect(diffAnchor(raw,5)).toEqual({lineIndex:5,path:'name',oldLine:10});
  expect(diffAnchor(raw,6)).toEqual({lineIndex:6,path:'name',newLine:10});
  expect(diffAnchor(raw,12)).toEqual({lineIndex:12,path:'中.txt',newLine:1});
  expect(diffAnchor(raw.replace('\\344\\270\\255','\\t'),12)).toBeUndefined();
  expect(diffAnchor(raw,100)).toBeUndefined();expect(diffAnchor(raw,2)).toBeUndefined();
});
it('real git diff + HTTP + service restart: drafts are not instructions, handoff once, approvals untouched and wrong versions blocked',async()=>{
  let {store}=await open();
  const repo=join(root,'repo');await mkdir(repo);
  const git=(args:string[])=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
  git(['init','-q']);git(['config','user.name','fixture']);git(['config','user.email','fixture@example.invalid']);git(['config','core.autocrlf','false']);
  await writeFile(join(repo,'value.txt'),'keep\nold\n');git(['add','value.txt']);git(['commit','-qm','base']);
  const baseCommit=git(['rev-parse','HEAD']).trim();
  await writeFile(join(repo,'value.txt'),'keep\nnew\n');git(['add','value.txt']);git(['commit','-qm','candidate']);
  const commit=git(['rev-parse','HEAD']).trim(),v={baseCommit,commit},diff=git(['diff','--no-ext-diff',baseCommit,commit]);
  const index=diff.split('\n').indexOf('+new'),artifacts=new ArtifactStore(join(root,'artifacts'));
  const save=()=>artifacts.save(runId,nodeId,{diff,files:['value.txt'],bytes:Buffer.byteLength(diff),capturedAt:at(),comparison:v});
  await save();
  await store.emit({type:'node.completed',at:at(),runId,nodeId,publishedCommit:commit});
  const note={...v,lineIndex:index,text:'请给这里补上空输入的测试。'};
  expect((await post(url,{...note,baseCommit:'a'.repeat(40)})).statusCode).toBe(409);
  expect((await post(url,{...note,lineIndex:0})).statusCode).toBe(400);
  const res=await post(url,note);expect(res.statusCode,res.body).toBe(200);
  const c=res.json().comment;expect(c).toMatchObject({path:'value.txt',newLine:2,lineIndex:index,agentId:'claude',...v});
  expect(c).not.toHaveProperty('handedOffAt');
  const rawDraft=store.eventsForRun(runId).at(-1)!;expect(visibleToExecution(rawDraft,store.snapshot.runs[runId])).toBe(false);
  await ctx!.app.close();({store}=await open());
  expect((await ctx!.app.inject(url)).json().comments).toEqual([c]);
  const hand={...v,commentIds:[c.id]},before=store.eventsForRun(runId).length;
  expect((await post(url+'/handoff',{...hand,commit:'b'.repeat(40)})).statusCode).toBe(409);
  expect((await post(url.replace(nodeId,'review-account')+'/handoff',hand)).statusCode).toBe(409);
  const accepted=await post(url+'/handoff',hand);expect(accepted.statusCode,accepted.body).toBe(200);
  const sent=accepted.json().comments[0];expect(sent.handedOffAt).toBeTruthy();
  expect((await post(url+'/handoff',hand)).json()).toEqual({ok:true,comments:[sent]});
  const delta=store.eventsForRun(runId).slice(before);expect(delta).toHaveLength(1);
  expect(delta[0]).toMatchObject({type:'node.message',role:'user',nodeId});expect(delta[0]).not.toHaveProperty('dialogueOnly');
  expect(JSON.stringify(delta[0])).toContain('新文件第 2 行');expect(JSON.stringify(delta[0])).toContain(note.text);
  const run=store.snapshot.runs[runId]!;
  expect(visibleToExecution(delta[0]!,run)).toBe(true);
  expect(visibleToExecution(delta[0]!,{...run,nodes:{...run.nodes,[nodeId]:{...run.nodes[nodeId]!,agentId:'other'}}})).toBe(false);
  await ctx!.app.close();({store}=await open());
  expect((await ctx!.app.inject(url)).json().comments).toEqual([sent]);
  expect((await post(url+'/handoff',hand)).json()).toEqual({ok:true,comments:[sent]});
  const originalNode=store.snapshot.runs[runId]!.nodes[nodeId]!;
  expect(originalNode.publishedCommit).toBe(commit);
  await store.emit({type:'node.completed',at:at(),runId,nodeId,publishedCommit:'c'.repeat(40)});
  expect((await post(url,note)).statusCode).toBe(409);expect((await post(url+'/handoff',hand)).statusCode).toBe(409);
  expect((await ctx!.app.inject(url)).json().comments).toEqual([sent]);
},20000);
it('each repair needs its own named human decision on an actual later published Git attempt; evidence, reopening and staleness survive replay',async()=>{
  let {store}=await open();
  const repo=join(root,'review-proof');await mkdir(repo);
  const git=(args:string[])=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true});
  git(['init','-q']);git(['config','user.name','fixture']);git(['config','user.email','test@example.invalid']);git(['config','core.autocrlf','false']);
  const file='input.txt';
  async function commitValue(value:string){await writeFile(join(repo,file),value+'\n');git(['add',file]);git(['commit','-qm',value]);return git(['rev-parse','HEAD']).trim();}
  let base=await commitValue('baseline');
  const storage=new ArtifactStore(join(root,'artifacts'));
  async function publish(value:string,pin=true){
    const commit=await commitValue(value),v={baseCommit:base,commit},diff=git(['diff','--no-ext-diff',base,commit]);base=commit;
    const attempt=store.eventsForRun(runId).filter(e=>e.type==='node.started'&&e.nodeId===nodeId).length+1;
    await store.emit({type:'node.reset',at:at(),nodeId,runId,reason:'manual fixture retry'});
    await store.emit({type:'node.started',at:at(),runId,nodeId,dispatch:{at:at(),agentId:'claude',agentLabel:'fixture',trigger:'manual',modelSource:'unspecified',policy:'default',resumed:false}});
    await storage.save(runId,nodeId,{diff,files:[file],comparison:v,bytes:diff.length,capturedAt:at()},pin?attempt:undefined);
    await store.emit({type:'node.completed',at:at(),runId,nodeId,publishedCommit:commit});
    return {...v,attempt,lineIndex:diff.split('\n').indexOf('+'+value)};
  }
  const original=await publish('bug');
  const draft=async(text:string)=>(await post(url,{baseCommit:original.baseCommit,commit:original.commit,lineIndex:original.lineIndex,text})).json().comment;
  const a=await draft('空输入必须返回空集'),b=await draft('输入应保持原顺序');
  expect(a.originAttempt).toBe(original.attempt);
  await post(url+'/handoff',{baseCommit:original.baseCommit,commit:original.commit,commentIds:[a.id,b.id]});
  const fix=await publish('fixed');
  const read=async()=>(await ctx!.app.inject(url)).json();
  const review=(fields:Record<string,unknown>={},reviewer='人工复核员')=>ctx!.app.inject({method:'POST',url:url+'/'+a.id+'/review',
    headers:reviewer?{'x-actor':encodeURIComponent(reviewer)}:{},
    payload:{attempt:fix.attempt,baseCommit:fix.baseCommit,commit:fix.commit,decision:'verify',evidenceKind:'test',
      evidence:'记录 EMPTY-01：给空输入，观察到空集。',expectedReviewId:null,...fields}});
  expect((await read()).reviewTarget).toMatchObject({attempt:fix.attempt,commit:fix.commit});
  expect((await read()).comments.every((c:{reviews?:unknown[]})=>!c.reviews)).toBe(true);
  expect((await review({},'')).statusCode).toBe(400);expect((await review({evidence:'ok'})).statusCode).toBe(400);
  expect((await review({attempt:original.attempt})).statusCode).toBe(409);expect((await review({baseCommit:'a'.repeat(40)})).statusCode).toBe(409);
  const before=store.eventsForRun(runId).length;
  const first=await review();expect(first.statusCode,first.body).toBe(200);
  const checked=first.json().comment;expect(checked.reviewStatus).toBe('verified');
  expect(checked.reviews[0]).toMatchObject({attempt:fix.attempt,commit:fix.commit,reviewer:'人工复核员',decision:'verify',evidenceKind:'test',previousId:null});
  expect((await review()).statusCode).toBe(409);
  const emitted=store.eventsForRun(runId).slice(before);expect(emitted).toHaveLength(1);
  expect(visibleToExecution(emitted[0]!,store.snapshot.runs[runId])).toBe(false);
  expect((await read()).comments.find((c:{id:string})=>c.id===b.id)).not.toHaveProperty('reviews');
  const rework=(commentIds:string[])=>post(url+'/rework-ticket',{attempt:fix.attempt,baseCommit:fix.baseCommit,commit:fix.commit,commentIds});
  expect((await rework([a.id,b.id])).statusCode).toBe(409);
  const ticket=await rework([b.id]);expect(ticket.statusCode,ticket.body).toBe(200);
  expect((await rework([b.id])).json().ticket.id).toBe(ticket.json().ticket.id);
  expect((await read()).reworkTicket).toMatchObject({attempt:fix.attempt+1,commentIds:[b.id]});
  const instructions=()=>executionReviewEvents(store.eventsForRun(runId),store.snapshot.runs[runId])
    .flatMap(e=>e.type==='node.message'&&!e.dialogueOnly?[e.text]:[]).join('\n');
  expect(instructions()).toContain('输入应保持原顺序');
  expect(instructions()).not.toContain('空输入必须返回空集');
  await ctx!.app.close();({store}=await open());
  expect((await read()).reworkTicket.id).toBe(ticket.json().ticket.id);
  expect(instructions()).toContain('输入应保持原顺序');
  expect(instructions()).not.toContain('空输入必须返回空集');
  const reopen=await review({expectedReviewId:checked.reviews[0].id,decision:'reopen',evidenceKind:'manual',evidence:'人工复验发现多行空白输入仍会失败。'});
  expect(reopen.json().comment.reviewStatus).toBe('reopened');
  const reopened=reopen.json().comment.reviews.at(-1);
  const again=await review({expectedReviewId:reopened.id});expect(again.json().comment.reviews).toHaveLength(3);
  const third=await publish('newer');expect((await read()).reviewTarget.attempt).toBe(third.attempt);
  expect((await read()).comments.find((c:{id:string})=>c.id===a.id).reviewStatus).toBe('stale');
  expect((await review({expectedReviewId:again.json().comment.reviews.at(-1).id})).statusCode).toBe(409);
  await ctx!.app.close();({store}=await open());
  const reread=(await read()).comments.find((c:{id:string})=>c.id===a.id);
  expect(reread.reviewStatus).toBe('stale');expect(reread.reviews.map((r:{decision:string})=>r.decision)).toEqual(['verify','reopen','verify']);
  const unpinned=await publish('legacy',false);
  expect((await read()).reviewTarget).toBeNull();
  expect((await review({attempt:unpinned.attempt,commit:unpinned.commit,baseCommit:unpinned.baseCommit,expectedReviewId:reread.reviews.at(-1).id})).statusCode).toBe(409);
},20000);
it('supports the current rejected candidate but rejects an active or legacy unversioned artifact',async()=>{
  const {store}=await open(),commit='1'.repeat(40),baseCommit='2'.repeat(40),v={commit,baseCommit};
  const diff=['diff --git a/q b/q','--- a/q','+++ b/q','@@ -1 +1 @@','-a','+b'].join('\n');
  const storage=new ArtifactStore(join(root,'artifacts')),art={diff,files:['q'],bytes:diff.length,capturedAt:at()};
  const rejected=()=>store.emit({type:'node.failed',at:at(),runId,nodeId,reason:'failed check',
      verification:{rule:'nonempty-files-v1',at:at(),status:'failed',commit,checks:[]}});
  await rejected();await storage.save(runId,nodeId,art);
  const body={...v,lineIndex:4,text:'请复核删除。'};
  expect((await post(url,body)).statusCode).toBe(409);
  await storage.save(runId,nodeId,{...art,comparison:v});
  const saved=await post(url,body);expect(saved.statusCode,saved.body).toBe(200);expect(saved.json().comment.oldLine).toBe(1);
  await store.emit({type:'node.reset',at:at(),runId,nodeId,reason:'testing'});
  await store.emit({type:'node.started',at:at(),runId,nodeId});
  expect((await post(url+'/handoff',{...v,commentIds:[saved.json().comment.id]})).statusCode).toBe(409);
});
