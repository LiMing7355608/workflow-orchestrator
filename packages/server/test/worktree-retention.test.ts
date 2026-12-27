import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { type RunFacts, type TaskDeliverable } from '@orchestrator/core';
import { buildApp } from '../src/app.js';
import { GitWorktreeWorkspace } from '../src/workspace.js';
import { compactSignedCheckouts, signedCheckoutPlan } from '../src/worktree-retention.js';
import { archiveSafePath } from '../src/project-zip.js';
import { deliveryDirectory, saveIntegratedDelivery, saveTaskDelivery } from '../src/deliveries.js';
import { initializeOutputName, projectOutputPath, projectRunPath } from '../src/project-files.js';

const exec=promisify(execFile), roots:string[]=[];
const git=async(cwd:string,...args:string[])=>(await exec('git',args,{cwd,windowsHide:true,timeout:30_000})).stdout.trim();
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
async function bytes(dir:string):Promise<number>{
  if(!existsSync(dir))return 0;
  let size=0;for(const ent of await readdir(dir,{withFileTypes:true})){const f=join(dir,ent.name);
    if(ent.isFile())size+=(await lstat(f)).size;else if(ent.isDirectory())size+=await bytes(f);}
  return size;
}
async function fixture() {
  const root=await realpath(await mkdtemp(join(tmpdir(),'wf-retention-')));roots.push(root);
  await git(root,'init','-q'); await git(root,'config','user.name','Fixture');await git(root,'config','user.email','fixture@example.invalid');
  await writeFile(join(root,'.gitignore'),'.workflow-orchestrator/\nworkflow-output/\nnode_modules/\n');
  await writeFile(join(root,'asset.bin'),Buffer.alloc(1024*1024,0x56));
  await mkdir(join(root,'sample','.worktrees'),{recursive:true});
  await writeFile(join(root,'sample','.worktrees','private.txt'),'historical tracked scratch');
  await git(root,'add','.');await git(root,'commit','-qm','base');
  const id='retention', slot='build',trees=join(root,'.workflow-orchestrator','worktrees');
  const ws=new GitWorktreeWorkspace(root,trees);
  await initializeOutputName(root,id,'收纳测试');
  const dir=await ws.prepare(id,slot,[]);
  const output:TaskDeliverable={path:'screen.svg',kind:'file'};
  await writeFile(join(dir,output.path),'<svg xmlns="http://www.w3.org/2000/svg"/>');
  const commit=await ws.publish(id,slot,undefined,{files:[output.path],deliverables:[output.path]});
  const delivery=(await saveTaskDelivery({root,runId:id,nodeId:slot,cwd:dir,commit,deliverables:[output]}))!;
  const merged=await ws.merge({runId:id,targetBranch:'run/'+id,nodeIds:[slot],expectedCommits:{[slot]:commit}});
  if(!merged.ok || !merged.commit)throw Error('fixture failed to merge');
  const final=await saveIntegratedDelivery(root,id,merged.commit,[output],e=>{throw e;},'Storage',1);
  const at='2026-06-01T12:00:00.000Z';
  const run={id,workspaceRoot:root,completedAt:at,nodeOrder:[slot,'merge'],nodes:{
    [slot]:{id:slot,type:'implement',finishedAt:at,publishedCommit:commit,delivery},
    merge:{id:'merge',type:'route',action:'merge',mergedBranch:'run/'+id,mergeReceipt:{merged:[slot],commit:merged.commit},delivery:final,finishedAt:at}},
    supervisor:{enabled:true,awaitingConfirmation:false,graphVersion:2,deliveryVersion:1,holds:{},rescueUsed:{},receipts:[
      {actor:'user',kind:'confirm',requestId:'physical-signature',fingerprint:'fixture-signed-v1',nodeIds:[],at,graphVersion:2,deliveryVersion:1}],
      deliveries:[{version:1,graphVersion:1,at,approvalIds:[],nodeIds:[slot,'merge'],outputs:[
        {nodeId:slot,revision:delivery.revision,commit},{nodeId:'merge',revision:final.revision,commit:merged.commit}]}]}} as unknown as RunFacts;
  return {id,root,slot,dir,ws,area:join(trees,id),integration:join(trees,id,'_integration'),run,commit,delivery,final,merge:merged.commit};
}
it('collects only two sealed checkouts, keeps published blobs, task evidence, versioned ZIP and output; retry leaves the release intact',async()=>{
  const f=await fixture();
  const before=await bytes(f.area),zip=await projectRunPath(f.root,f.id,'output',f.final.revision+'.zip');
  const parallel=await Promise.all([compactSignedCheckouts(f.root,f.run,()=>true),compactSignedCheckouts(f.root,f.run,()=>true)]);
  expect(parallel.filter(r=>r.reason==='busy')).toHaveLength(1);
  const result=parallel.find(r=>r.removed.length)!;
  expect(result).toMatchObject({removed:[f.slot,'_integration'],kept:[]});
  const after=await bytes(f.area);expect(before-after).toBeGreaterThan(2*1024*1024);expect(after).toBe(0);
  expect(await git(f.root,'show','refs/orchestrator/published/'+f.id+'/'+f.slot+'/commit:screen.svg')).toContain('<svg');
  expect(await git(f.root,'rev-parse','refs/heads/run/'+f.id)).toBe(f.merge);
  expect(await git(f.root,'rev-parse','refs/heads/node/'+f.id+'/'+f.slot)).toBe(f.commit);
  const receiptPath=await deliveryDirectory(f.root,f.id,f.slot,f.delivery,'task');
  expect(await readFile(join(receiptPath,'screen.svg'),'utf8')).toContain('<svg');
  const visible=await projectOutputPath(f.root,f.id);
  expect(receiptPath.startsWith(visible)).toBe(false);
  const release=await deliveryDirectory(f.root,f.id,'merge',f.final,'integrated');
  expect(existsSync(join(release,'sample','.worktrees','private.txt'))).toBe(false);
  expect(existsSync(join(release,'asset.bin'))).toBe(true); expect((await lstat(zip)).size).toBe(f.final.archive!.bytes);
  expect(existsSync(await projectRunPath(f.root,f.id,'output.zip'))).toBe(false);
  expect((await compactSignedCheckouts(f.root,f.run,()=>true)).removed).toEqual([]);
  // A published image can be shown and a checkout recreated from its exact source without recomputation.
  const restored=join(f.root,'detached-reconstruction');await git(f.root,'worktree','add','--detach',restored,f.commit);
  expect(await readFile(join(restored,'screen.svg'),'utf8')).toContain('<svg');
  // A follow-on revision can recreate both original checkout paths at the recorded commits.
  expect(await f.ws.prepare(f.id,f.slot,[])).toBe(f.dir);
  expect(await git(f.dir,'rev-parse','HEAD')).toBe(f.commit);
  expect((await f.ws.merge({runId:f.id,targetBranch:'run/'+f.id,nodeIds:[f.slot],expectedCommits:{[f.slot]:f.commit}})).ok).toBe(true);
  expect(await git(f.integration,'rev-parse','HEAD')).toBe(f.merge);
  expect((await compactSignedCheckouts(f.root,f.run,()=>true)).removed).toEqual([f.slot,'_integration']);
  console.info('Isolated checkout file bytes:',{before,after,reclaimed:before-after,retainedArchiveBytes:f.final.archive!.bytes});
},60000);
it('keeps ignored files, dirt, unknown leases, locked worktrees, junctions, stale evidence, pending/paused/failed or unclaimed runs',async()=>{
  const f=await fixture();
  // Lock integration throughout independent checks for the node checkout.
  await git(f.root,'worktree','lock',f.integration);
  const held=async()=>{const res=await compactSignedCheckouts(f.root,f.run,()=>true);expect(res.removed).toEqual([]);expect(existsSync(f.dir)).toBe(true);};
  const busy=await compactSignedCheckouts(f.root,f.run,()=>false);expect(busy.reason).toBe('not-signed-or-busy');
  for(const change of [(r:RunFacts)=>{r.pausedAt='now';},(r:RunFacts)=>{r.completedAt=undefined;},(r:RunFacts)=>{r.nodes.build!.failureReason='failed';},
    (r:RunFacts)=>{r.nodes.build!.evidenceStale={at:'now',nodeIds:['build'],reason:'rework'};},(r:RunFacts)=>{r.supervisor!.awaitingConfirmation=true;},
    (r:RunFacts)=>{r.supervisor!.receipts[0]!.actor='pm';},(r:RunFacts)=>{r.supervisor!.receipts=[];}]) {
    const run=structuredClone(f.run);change(run);expect(signedCheckoutPlan(run)).toBeUndefined();
  }
  const untracked=join(f.dir,'unsaved.txt');await writeFile(untracked,'mine');await held();await rm(untracked);
  const pending=join(f.dir,'asset.bin');await writeFile(pending,'unedited? no');await held();await git(f.dir,'restore','asset.bin');
  await git(f.dir,'update-index','--assume-unchanged','asset.bin');await held();await git(f.dir,'update-index','--no-assume-unchanged','asset.bin');
  const ignored=join(f.dir,'node_modules');await mkdir(ignored);await writeFile(join(ignored,'locally-patched.js'),'preserve');await held();
  await rm(join(ignored,'locally-patched.js'));await rm(ignored,{recursive:true});
  const empty=join(f.dir,'private-empty');await mkdir(empty);await held();await rm(empty,{recursive:true});
  const outside=join(f.root,'outside-user');await mkdir(outside);await writeFile(join(outside,'proof'),'unchanged');
  await symlink(outside,join(f.dir,'outsidelink'),process.platform==='win32'?'junction':'dir');await held();
  expect(await readFile(join(outside,'proof'),'utf8')).toBe('unchanged');await rm(join(f.dir,'outsidelink'));
  await git(f.root,'worktree','lock',f.dir);await held();await git(f.root,'worktree','unlock',f.dir);
  const ownerDir=await projectRunPath(f.root,f.id,'checkout-owners',f.slot);
  const ledger=join(ownerDir,(await readdir(ownerDir))[0]!);await rename(ledger,ledger+'.saved');await held();await rename(ledger+'.saved',ledger);
  const published='refs/orchestrator/published/'+f.id+'/'+f.slot+'/commit';
  await git(f.root,'update-ref',published,'HEAD');await held();await git(f.root,'update-ref',published,f.commit);
  const zip=await projectRunPath(f.root,f.id,'output',f.final.revision+'.zip');await rename(zip,zip+'.saved');
  expect((await compactSignedCheckouts(f.root,f.run,()=>true)).reason).toBe('archive-not-verified');await rename(zip+'.saved',zip);
  await git(f.root,'worktree','unlock',f.integration);
  expect((await compactSignedCheckouts(f.root,f.run,()=>true)).removed).toEqual([f.slot,'_integration']);
},90000);
it('does not retire a linked source or collect while a declared file is missing even if both evidence directories remain',async()=>{
  const f=await fixture();
  await git(f.root,'worktree','lock',f.integration);
  const alias=join(f.root,'fixture-alias.bin');
  await link(join(f.dir,'asset.bin'),alias);
  const linked=await compactSignedCheckouts(f.root,f.run,()=>true);
  expect(linked.removed).toEqual([]);expect(existsSync(f.dir)).toBe(true);expect((await lstat(alias)).size).toBe(1024*1024);
  await rm(alias);
  const evidence=join(await deliveryDirectory(f.root,f.id,f.slot,f.delivery,'task'),'screen.svg');
  await rename(evidence,evidence+'.fixture');
  expect(await compactSignedCheckouts(f.root,f.run,()=>true)).toMatchObject({removed:[],reason:'missing-task-evidence'});
  await rename(evidence+'.fixture',evidence);
  expect((await compactSignedCheckouts(f.root,f.run,()=>true)).removed).toEqual([f.slot]);
},60000);
it('new untracked installs stay in their originating checkout, do not enter Git or another node, even without a project ignore rule',async()=>{
  const f=await fixture(), id='package-cache', local=await f.ws.prepare(id,'producer',[]);
  await writeFile(join(local,'.gitignore'),'.workflow-orchestrator/\nworkflow-output/\n');
  const install=join(local,'frontend','node_modules','sample');await mkdir(install,{recursive:true});
  await writeFile(join(install,'module.js'),Buffer.alloc(1024*1024,47));await writeFile(join(local,'program.ts'),'export const x = 1;');
  const npm=join(local,'.npm','_cacache');await mkdir(npm,{recursive:true});await writeFile(join(npm,'entry'),'cached');
  const sha=await f.ws.publish(id,'producer');
  expect((await git(local,'ls-tree','-r','--name-only',sha)).split('\n')).toContain('program.ts');
  expect(await git(local,'ls-tree','-r','--name-only',sha)).not.toMatch(/node_modules|_cacache/);
  const consuming=await f.ws.prepare(id,'consumer',['producer'],{producer:sha});
  expect(await bytes(join(local,'frontend','node_modules'))).toBe(1024*1024);
  expect(existsSync(join(consuming,'frontend','node_modules'))).toBe(false);expect(existsSync(join(consuming,'.npm'))).toBe(false);
  // Explicit user staging is preserved and reported, not silently reset nor committed.
  await git(local,'add','--','frontend/node_modules/sample/module.js');
  await expect(f.ws.publish(id,'producer')).rejects.toThrow('显式暂存');
  expect(await git(local,'diff','--cached','--name-only')).toContain('module.js');
  await git(local,'commit','-qm','explicit custom cache');const manual=await git(local,'rev-parse','HEAD');
  await expect(f.ws.publish(id,'producer')).rejects.toThrow('未发布');
  expect(await git(local,'rev-parse','HEAD')).toBe(manual);
  expect(await git(f.root,'rev-parse','refs/orchestrator/published/'+id+'/producer/commit')).toBe(sha);
},60000);
it('publishes the first declared source from an initially empty index without staging local dependency caches',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'wf-empty-cache-')));roots.push(root);
  await git(root,'init','-q');await git(root,'config','user.name','Fixture');await git(root,'config','user.email','fixture@example.invalid');
  await git(root,'commit','--allow-empty','-qm','empty base');
  const initial=await git(root,'rev-parse','HEAD');
  const ws=new GitWorktreeWorkspace(root,join(root,'.workflow-orchestrator','worktrees'));
  const id='first-source',slot='producer',dir=await ws.prepare(id,slot,[]);
  await mkdir(join(dir,'node_modules'));await writeFile(join(dir,'node_modules','cached.js'),'cache stays local');
  const scope={files:['README.md'],deliverables:['README.md']};
  await expect(ws.publish(id,slot,undefined,scope)).rejects.toThrow('未产生文件改动');
  expect(await git(dir,'rev-parse','HEAD')).toBe(initial);
  expect(await readFile(join(dir,'node_modules','cached.js'),'utf8')).toBe('cache stays local');
  await writeFile(join(dir,'README.md'),'first source');
  const committed=await ws.publish(id,slot,undefined,scope);
  expect(await git(dir,'ls-tree','-r','--name-only',committed)).toBe('README.md');
  expect(await git(dir,'show',committed+':README.md')).toBe('first source');
  expect(await readFile(join(dir,'node_modules','cached.js'),'utf8')).toBe('cache stays local');
},30000);
it('ordinary transient release also preserves dirty, unknown, ignored or submodule worktrees; only its original clean checkout can be removed',async()=>{
  const f=await fixture(), role='plan-read', dir=await f.ws.prepare(f.id,role);
  await writeFile(join(dir,'human-change'),'not committed');
  await f.ws.release(f.id,role);expect(existsSync(dir)).toBe(true);await rm(join(dir,'human-change'));
  await mkdir(join(dir,'node_modules'));await writeFile(join(dir,'node_modules','patch'),'unpublished');
  await f.ws.release(f.id,role);expect(existsSync(dir)).toBe(true);await rm(join(dir,'node_modules','patch'));await rm(join(dir,'node_modules'),{recursive:true});
  const other=new GitWorktreeWorkspace(f.root,join(f.root,'.workflow-orchestrator','worktrees'));
  await other.release(f.id,role);expect(existsSync(dir)).toBe(true);
  await f.ws.release(f.id,role);expect(existsSync(dir)).toBe(false);
  const manual=await f.ws.prepare(f.id,'unmerged-review');
  await writeFile(join(manual,'decision.txt'),'private review');await git(manual,'add','decision.txt');await git(manual,'commit','-qm','pending review');
  await f.ws.release(f.id,'unmerged-review');expect(existsSync(manual)).toBe(true);
  const linked=await f.ws.prepare(f.id,'submodule-review');
  await git(linked,'update-index','--add','--cacheinfo','160000,'+f.commit+',local-submodule');
  await git(linked,'commit','-qm','Gitlink fixture');
  await f.ws.release(f.id,'submodule-review');expect(existsSync(linked)).toBe(true);
},60000);
it('HTTP final confirmation kicks off reclamation, and a restart can finish a previously locked checkout without touching the release',async()=>{
  const f=await fixture();
  vi.stubEnv('AGENT_RUNNER','mock');vi.stubEnv('AGENT_WORKSPACE','git');vi.stubEnv('AGENT_WORKTREE_DIR',undefined);
  const service=await realpath(await mkdtemp(join(tmpdir(),'wf-retention-api-')));roots.push(service);
  const opts={logPath:join(service,'log','events.jsonl'),logger:false as const};
  let ctx=await buildApp(opts);
  try {
    await ctx.app.ready();
    const run=structuredClone(f.run);
    const at=run.completedAt!;
    Object.assign(run,{completedAt:undefined,createdAt:at,frozenAt:at,title:'Fixture',goal:'Ship the result',summary:'',stage:'execute',specVersion:'v1',plannerAgentId:'opencode',reviewAgentId:'opencode'});
    Object.assign(run.supervisor!,{graphVersion:1,receipts:[],awaitingConfirmation:true,rescueUsed:{}});
    for(const n of Object.values(run.nodes))Object.assign(n,{title:n.id,description:n.id,agentId:'opencode',dependsOn:n.id==='merge'?['build']:[],files:['screen.svg'],acceptance:[],attempts:1,maxAttempts:3});
    await ctx.store.registerProjectRun(run.id,f.root,true);
    await ctx.store.emit({type:'run.created',at,runId:run.id,run});
    await git(f.root,'worktree','lock',f.dir);
    const supervisor='/api/runs/'+f.id+'/supervisor';
    const command=supervisor+'/commands';
    expect((await ctx.app.inject(supervisor)).json().oversight).toMatchObject({
      completed:false, projectEdit:'unavailable', failedNodeIds:[], pendingApprovalIds:[],
      integration:{nodeId:'merge',revision:run.nodes.merge!.delivery!.revision,archiveRecorded:true},
    });
    const zip = await projectRunPath(f.root, f.id, 'output', run.nodes.merge!.delivery!.revision + '.zip');
    const folder = await deliveryDirectory(f.root, f.id, 'merge', run.nodes.merge!.delivery!, 'integrated');
    const file = join(folder, run.nodes.merge!.delivery!.files[0]!.path);
    await rename(file, file + '.moved');
    const missing = await ctx.app.inject({method:'POST',url:command,payload:{requestId:'final-signoff',expectedGraphVersion:1,command:{kind:'confirm',deliveryVersion:'1'}}});
    expect(missing.statusCode).toBe(409);
    expect(missing.json().error).toBe('delivery_unverified');
    await rename(file + '.moved', file);
    const originalZip = await readFile(zip);
    const broken = Buffer.from(originalZip);
    broken[0] = broken[0]! ^ 1;
    await writeFile(zip, broken);
    const rejected = await ctx.app.inject({method:'POST',url:command,payload:{requestId:'final-signoff',expectedGraphVersion:1,command:{kind:'confirm',deliveryVersion:'1'}}});
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().error).toBe('delivery_unverified');
    expect(ctx.store.snapshot.runs[f.id]?.completedAt).toBeUndefined();
    expect(existsSync(f.integration)).toBe(true);
    await writeFile(zip, originalZip);
    const response=await ctx.app.inject({method:'POST',url:command,payload:{requestId:'final-signoff',expectedGraphVersion:1,command:{kind:'confirm',deliveryVersion:'1'}}});
    expect(response.statusCode,response.body).toBe(200);expect(response.json()).toMatchObject({kind:'confirm',actor:'user'});
    expect((await ctx.app.inject(supervisor)).json().oversight).toMatchObject({completed:true, projectEdit:'unavailable'});
    expect(signedCheckoutPlan(ctx.store.snapshot.runs[run.id]!), 'signed first request').toBeDefined();
    expect(existsSync(f.integration),'integrated checkout still held after signing').toBe(false);
    expect(existsSync(f.dir)).toBe(true);
    const out=await ctx.app.inject('/api/runs/'+f.id+'/output');
    expect(out.statusCode).toBe(200);expect(out.rawPayload.subarray(0,2).toString()).toBe('PK');
    const files=await deliveryDirectory(f.root,f.id,f.slot,f.delivery,'task');
    const raw='/api/runs/'+f.id+'/nodes/'+f.slot+'/file?revision='+f.delivery.revision+'&path=';
    await writeFile(join(files,'extra.txt'),'fixture only');
    expect((await ctx.app.inject(raw+'extra.txt')).statusCode).toBe(404);
    expect((await ctx.app.inject({url:raw+'screen.svg',headers:{'sec-fetch-site':'cross-site'}})).statusCode).toBe(403);
    expect((await ctx.app.inject(raw+'screen.svg')).headers['content-disposition']).toContain('attachment');
    const alias=join(f.root,'evidence-alias.svg');await link(join(files,'screen.svg'),alias);
    expect((await ctx.app.inject(raw+'screen.svg')).statusCode).toBe(404);await rm(alias);
    expect((await ctx.app.inject(raw+'screen.svg')).body).toContain('<svg');
    await ctx.app.close();await git(f.root,'worktree','unlock',f.dir);
    ctx=await buildApp(opts);await ctx.app.ready();
    expect(ctx.store.wasCreatedHere(run.id),'origin from persisted index').toBe(true);
    expect(ctx.store.recoveryIssue(run.id),'consistent journal after restart').toBeFalsy();
    expect(signedCheckoutPlan(ctx.store.snapshot.runs[run.id]!), 'signed persisted facts').toBeDefined();
    await vi.waitFor(()=>expect(existsSync(f.dir),'locked target released after restart').toBe(false),{timeout:25_000,interval:150});
    expect((await ctx.app.inject('/api/runs/'+f.id+'/output')).rawPayload.equals(out.rawPayload)).toBe(true);
    // Imported legacy journals addressed a single alias and public node folders. No migration/deletion.
    const old=structuredClone(run);old.id='old-archive';old.supervisor=undefined;
    old.nodes.merge!.delivery=undefined;old.nodes.build!.delivery={...f.delivery,storage:'project'};
    await ctx.store.registerProjectRun(old.id,f.root,false);
    await ctx.store.emit({type:'run.created',at,runId:old.id,run:old});
    const oldZip=await projectRunPath(f.root,old.id,'output.zip');await writeFile(oldZip,out.rawPayload);
    expect((await ctx.app.inject('/api/runs/'+old.id+'/output')).rawPayload.equals(out.rawPayload)).toBe(true);
    const oldTask=await projectOutputPath(f.root,old.id,'tasks',f.slot,f.delivery.revision);
    await mkdir(oldTask,{recursive:true});await writeFile(join(oldTask,'screen.svg'),'historical');
    expect(await readFile(join(await deliveryDirectory(f.root,old.id,f.slot,old.nodes.build!.delivery!,'task'),'screen.svg'),'utf8')).toBe('historical');
  } finally {await ctx.app.close();vi.unstubAllEnvs();}
},90000);
it('does not mistake nested host data for release content; keeps normal source paths',()=>{
  for(const name of ['.worktrees/data','nested/.worktrees/a.json','examples/WORKFLOW-OUTPUT/previous/app.js','a/.workflow-orchestrator/runs/1','a/node_modules/cache.js'])expect(archiveSafePath(name)).toBe(false);
  expect(archiveSafePath('src/worktree/editor.ts')).toBe(true);expect(archiveSafePath('src/dist/launcher.js')).toBe(true);
});
