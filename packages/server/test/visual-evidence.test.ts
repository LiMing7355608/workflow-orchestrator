import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {newSupervisorFacts,runSettlementEvent} from '@orchestrator/core';
import {afterEach,expect,test,vi} from 'vitest';
import {buildApp} from '../src/app.js';
import {RunStore} from '../src/store.js';
import {visualDimensions,visualKind} from '../src/visual-evidence.js';

const runId='visual-fixture',nodeId='design',revision='rev-a';
const url='/api/runs/'+runId+'/nodes/'+nodeId+'/visual-review';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApWyYv8AAAAASUVORK5CYII=','base64');
const clean:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const next of clean.splice(0).reverse())await next();vi.unstubAllEnvs();});
async function fixture(empty=false){
  const temp=await realpath(await mkdtemp(join(tmpdir(),'orch-visual-raster-'))),root=join(temp,'repo');
  clean.push(()=>rm(temp,{force:true,recursive:true,maxRetries:4,retryDelay:70}));
  await mkdir(root);
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','temp');vi.stubEnv('AGENT_WORKTREE_DIR',join(temp,'work'));vi.stubEnv('AGENT_ARTIFACT_DIR',join(temp,'artifacts'));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Visual QA','-c','user.email=fixture@example.test',...args],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q');
  const rejected=Buffer.from(png);rejected.writeUInt32BE(99000,16);
  const paths:Record<string,Buffer|string>=empty?{'README.md':'Only text'}:{'visuals/captures/live.png':png,'visuals/concepts/paper.png':png,
    'visuals/demos/flow.png':png,'assets/logo.png':png,'huge.png':rejected,'bad.png':'not pixels','partial.png':png.subarray(0,33),'over-size.png':Buffer.alloc(4194305),'art.svg':'<svg/>','secret/image.png':png,'declared-link.png':'readme','not-delivered.png':png};
  for(const [path,data] of Object.entries(paths)){await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),data);}
  git('add','-f','.');
  if(!empty){const h=git('rev-parse',':declared-link.png');git('update-index','--cacheinfo','120000',h,'declared-link.png');}
  git('commit','-qm','fixture images');
  const commit=git('rev-parse','HEAD');git('update-ref','refs/orchestrator/published/'+runId+'/'+nodeId+'/commit',commit);
  if(!empty)await writeFile(join(root,'visuals/captures/live.png'),'local version changed');
  const logPath=join(temp,'log','events.jsonl');
  const ctx=await buildApp({logPath,logger:false});const store=ctx.store;clean.push(()=>ctx.app.close());
  await store.registerProjectRun(runId,root);
  const at='2026-12-01T08:00:00Z';
  const files=Object.entries(paths).filter(([path])=>path!=='not-delivered.png').map(([path,data])=>({path,bytes:Buffer.byteLength(data)}));
  await store.emit({type:'run.created',at,runId,run:{id:runId,workspaceRoot:root,goal:'Visual fixture',title:'Fixture',summary:'',stage:'execute',createdAt:at,frozenAt:at,
    specVersion:'1',supervisor:newSupervisorFacts(),nodeOrder:[nodeId],nodes:{[nodeId]:{id:nodeId,title:'Design',description:'',type:'implement',dependsOn:[],attempts:1,maxAttempts:2,files:files.map(f=>f.path),
      deliverables:files.map(f=>({path:f.path})),finishedAt:at,publishedCommit:commit,delivery:{storage:'project',revision,fileCount:files.length,removed:[],files}}}}});
  const q={expectedRevision:revision,expectedCommit:commit};
  const query='?'+new URLSearchParams(q);
  const content=(path:string)=>ctx.app.inject(url+'/image'+query+'&path='+encodeURIComponent(path));
  const post=(path:string,override:Record<string,string>={})=>ctx.app.inject({method:'POST',url:'/api/runs/'+runId+'/messages',payload:{nodeId,text:'选这一张',visualChoice:{...q,path,...override}}});
  return {ctx,git,commit,query,content,post,logPath,at};
}
test('only receipt-bound regular blobs; distinguish candidate provenance and never read mutable working files',async()=>{
  const {ctx,query,content}=await fixture();
  const list=await ctx.app.inject(url+query);expect(list.statusCode,list.body).toBe(200);
  expect(list.json().images.map((i:{path:string;kind:string})=>[i.path,i.kind])).toEqual(expect.arrayContaining([
    ['visuals/captures/live.png','capture'],['visuals/concepts/paper.png','concept'],['visuals/demos/flow.png','demo'],['assets/logo.png','asset']]));
  expect(list.body).not.toMatch(/secret\/|not-delivered|art\.svg|declared-link/);
  const hit=await content('visuals/captures/live.png');expect(hit.statusCode,hit.body).toBe(200);expect(hit.rawPayload).toEqual(png);
  expect(hit.headers['content-type']).toMatch(/^image\/png/);expect(hit.headers['x-content-type-options']).toBe('nosniff');
  for(const path of ['art.svg','bad.png','huge.png','over-size.png','partial.png','not-delivered.png','secret/image.png','declared-link.png','../elsewhere.png','https://invalid.example/a.png'])
    expect((await content(path)).statusCode,path).toBeGreaterThanOrEqual(400);
  expect((await ctx.app.inject({url:url+query,headers:{'sec-fetch-site':'cross-site'}})).statusCode).toBe(403);
},30000);
test('pre-signoff design preference persists on PM journal; old/new version gates and final approval cannot be bypassed',async()=>{
  const {ctx,git,query,post,commit,logPath,at}=await fixture();
  const before=structuredClone(ctx.store.snapshot.runs[runId]!.nodes);
  const graph=(await ctx.app.inject(url+query)).json().graphVersion;
  expect(graph).toBe(1);
  const stale=await ctx.app.inject({method:'POST',url:'/api/runs/'+runId+'/messages',payload:{
    nodeId,text:'选这张',expectedGraphVersion:graph+1,visualChoice:{expectedRevision:revision,expectedCommit:commit,path:'visuals/captures/live.png'}}});
  expect(stale.statusCode).toBe(409);
  for(const path of ['art.svg','bad.png','huge.png','over-size.png','partial.png','declared-link.png','not-delivered.png'])expect((await post(path)).statusCode,path).toBeGreaterThanOrEqual(400);
  expect((await post('visuals/captures/live.png',{expectedRevision:'rev-other'})).statusCode).toBe(409);
  const ok=await post('visuals/concepts/paper.png');expect(ok.statusCode,ok.body).toBe(200);
  const event=[...ctx.store.history].reverse().find(e=>e.type==='orchestrator.message');expect(event).toMatchObject({type:'orchestrator.message',role:'user',feedbackNodeId:nodeId,
    visualChoice:{kind:'concept',path:'visuals/concepts/paper.png',intent:'preference',revision,commit}});
  expect((await ctx.app.inject('/api/runs/'+runId)).json().conversation.at(-1)).toMatchObject({visualChoice:{kind:'concept',intent:'preference'}});
  expect(ctx.store.snapshot.runs[runId]!.nodes).toEqual(before);expect(ctx.store.snapshot.runs[runId]!.completedAt).toBeUndefined();
  await ctx.store.emit(runSettlementEvent(ctx.store.snapshot.runs[runId]!,at)!);
  const confirm=await ctx.app.inject({method:'POST',url:'/api/runs/'+runId+'/supervisor/commands',payload:{
    requestId:'visual-signoff',expectedGraphVersion:1,command:{kind:'confirm',deliveryVersion:'1'}}});
  expect(confirm.statusCode,confirm.body).toBe(200);
  const signed=ctx.store.snapshot.runs[runId]!.completedAt;expect(signed).toBeTruthy();
  const final=await post('visuals/captures/live.png');expect(final.statusCode,final.body).toBe(200);
  expect(ctx.store.snapshot.runs[runId]!.completedAt).toBe(signed);expect(ctx.store.snapshot.runs[runId]!.nodes).toEqual(before);
  const reopened=await RunStore.open(logPath);expect([...reopened.history].reverse().find(e=>e.type==='orchestrator.message')).toMatchObject({
    feedbackNodeId:nodeId,role:'user',visualChoice:{intent:'revision-proposal',kind:'capture',revision,commit}});
  git('update-ref','-d','refs/orchestrator/published/'+runId+'/'+nodeId+'/commit');
  expect((await ctx.app.inject(url+query)).statusCode).toBeGreaterThanOrEqual(400);
},30000);
test('a text-only version has no candidate images; no placeholders',async()=>{
  const {ctx,query}=await fixture(true);expect((await ctx.app.inject(url+query)).json()).toMatchObject({images:[],excluded:0});
},30000);
test('static extended WebP confirms the real raster dimensions, not just the presentation canvas',()=>{
  // Metadata-only reader: header of an ordinary VP8L frame in an extended 2x3 canvas.
  const data=Buffer.alloc(44);data.write('RIFF');data.writeUInt32LE(36,4);data.write('WEBPVP8X',8);
  data.writeUInt32LE(10,16);data.writeUIntLE(1,24,3);data.writeUIntLE(2,27,3);
  data.write('VP8L',30);data.writeUInt32LE(5,34);data[38]=0x2f;data.writeUInt32LE(1+(2<<14),39);
  expect(visualDimensions(data,'image/webp')).toEqual([2,3]);
  data.writeUIntLE(2,24,3);expect(()=>visualDimensions(data,'image/webp')).toThrow();
});
test('provenance does not infer runtime from a filename; cap decoded dimensions',()=>{
  expect(visualKind('images/real-game-screenshot.png')).toBe('asset');expect(visualKind('concepts/captures/proposal.png')).toBe('concept');
  expect(visualDimensions(png,'image/png')).toEqual([1,1]);const big=Buffer.from(png);big.writeUInt32BE(6000,16);big.writeUInt32BE(6000,20);
  expect(()=>visualDimensions(big,'image/png')).toThrow();
});
