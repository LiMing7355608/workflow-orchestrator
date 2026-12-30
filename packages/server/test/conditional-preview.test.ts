import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { expect,it } from 'vitest';
import { emptyState,reduce,type OrchestratorEvent } from '@orchestrator/core';
import { verifiedConditionalPreview,unpackConditionalCandidate,planConditionalCandidate } from '../src/conditional-preview.js';
import { publishedSelection,readablePublishedSelection,registerPublishedFiles } from '../src/published-files.js';
import { registerVisualEvidence,readVisualEvidence } from '../src/visual-evidence.js';
import { registerAppRuntime } from '../src/app-runtime.js';
import type { RunStore } from '../src/store.js';
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const root=process.env.CONDITIONAL_PREVIEW_ROOT!;
const runId='run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420';
const originalSha='f1fbd296054f8579d2020d5be01886e915a99427d5e923c255793a8161c7a910';
async function actual(){const dir=join(root,'.workflow-orchestrator','runs',runId);const journal=await readFile(join(dir,'events.jsonl'));const receipt=await readFile(join(dir,'trial-reception.json'));const events=journal.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)) as OrchestratorEvent[];const state=events.reduce(reduce,emptyState());const run=state.runs[runId]!;
 const store={snapshot:state,eventsForRun:()=>events,projectWorkspace:()=>root,isUnavailable:()=>false,recoveryIssue:()=>undefined,wasDeleted:()=>false} as unknown as RunStore;
 const trial=await verifiedConditionalPreview(store,runId);expect(trial?.sourceRun?.supervisor?.graphVersion).toBe(4);expect(run.supervisor?.graphVersion).toBe(5);expect(trial?.view.mergeStatus).toBe('conditional-trial-merged');
 return {store,trial:trial!,run,journal,receipt,dir};}
it.skipIf(!root)('reads only exact published graph4 source and real images, verifies original ZIP manifest, rejects changed pins and hashes',async()=>{
 const {store,trial,run,journal,receipt,dir}=await actual();const old=trial.sourceRun!.nodes['integrate-app']!;
 expect(run.nodes['integrate-app']?.publishedCommit).toBeUndefined();expect(old.publishedCommit).toBe('9f4304583f9b5c0b57cf69133398b69e95c14ba2');const rev=old.delivery!.revision,commit=old.publishedCommit!;
 expect(publishedSelection(store,runId,old.id,commit,rev)).toBeUndefined();
 const readable=await readablePublishedSelection(store,runId,old.id,commit,rev);expect(readable?.entry.commit).toBe(commit);expect(readable?.files.length).toBe(5);
 expect(await readablePublishedSelection(store,runId,old.id,'f'.repeat(40),rev)).toBeUndefined();
 const app=Fastify();registerPublishedFiles(app,store,'real');registerVisualEvidence(app,store);
 try{const base='/api/runs/'+runId+'/nodes/'+old.id,query='?expectedCommit='+commit+'&expectedRevision='+rev;
  const listing=await app.inject({method:'GET',url:base+'/published-files'+query,headers:{host:'127.0.0.1'}});expect(listing.statusCode).toBe(200);expect(listing.json().files.length).toBe(readable?.files.length);
  const visuals=await app.inject({method:'GET',url:base+'/visual-review'+query,headers:{host:'127.0.0.1'}});expect(visuals.statusCode).toBe(200);const images=visuals.json().images;expect(images.length).toBe(0);expect(visuals.json().graphVersion).toBe(4);
  const candidate=trial.sourceRun!.nodes['offline-candidate']!,cquery='?expectedCommit='+candidate.publishedCommit+'&expectedRevision='+candidate.delivery!.revision,cbase='/api/runs/'+runId+'/nodes/'+candidate.id;
  const list=await app.inject({method:'GET',url:cbase+'/visual-review'+cquery,headers:{host:'127.0.0.1'}});expect(list.statusCode).toBe(200);expect(list.json().images.filter((i:any)=>/edge-/.test(i.path)).length).toBe(24);const first=list.json().images.find((i:any)=>/edge-/.test(i.path));const image=await app.inject({method:'GET',url:cbase+'/visual-review/image'+cquery+'&path='+encodeURIComponent(first.path),headers:{host:'127.0.0.1'}});expect(image.statusCode).toBe(200);expect(image.headers['content-type']).toContain('image/');
  const text=readable!.files.find(f=>f.path.endsWith('.mjs')||f.path.endsWith('.py')||f.path.endsWith('.md'))!;const source=await app.inject({method:'GET',url:base+'/published-files/content'+query+'&path='+encodeURIComponent(text.path),headers:{host:'127.0.0.1'}});expect(source.statusCode).toBe(200);expect(source.json().text.length).toBeGreaterThan(0);
  const entries=unpackConditionalCandidate(trial.trialZip,originalSha);expect(entries.size).toBe(147);expect(entries.has('dist/v2/ui/app.mjs')).toBe(true);expect(()=>unpackConditionalCandidate(trial.trialZip,'0'.repeat(64))).toThrow();
  expect(digest(await readFile(join(dir,'events.jsonl')))).toBe(digest(journal));expect(digest(await readFile(join(dir,'trial-reception.json')))).toBe(digest(receipt));console.log('integrate visuals',images.length,'candidate Edge screenshots',list.json().images.length,'source bytes',source.json().text.length,'ZIP entries',entries.size);
 }finally{await app.close();}
},30000);
it.skipIf(!process.env.CONDITIONAL_PREVIEW_LIVE)('starts and stops only isolated V2 candidate via the actual runtime endpoints; actual HTML, local API, dynamic port, no project writes',async()=>{
 const {store,trial,journal,receipt,dir}=await actual();const plan=await planConditionalCandidate(trial.trialZip,originalSha);expect(plan.recipe.plan.blockers).toEqual([]);const app=Fastify();const runtime=registerAppRuntime(app,store);const url='/api/runs/'+runId+'/app-runtime';let session:string|undefined;
 try{const g=await app.inject({method:'GET',url,headers:{host:'127.0.0.1'}});expect(g.statusCode).toBe(200);const v=g.json();expect(v.kind).toBe('fullstack');expect(v.blockers).toEqual([]);expect(v.commit).toBe('1115cc482ae0747d1ab3d5f1b98b27df84a2852b');
  const post=await app.inject({method:'POST',url:url+'/start',headers:{host:'127.0.0.1'},payload:{revision:v.revision,commit:v.commit,approved:true}});expect(post.statusCode).toBe(202);session=post.json().sessionId;let last:any;
  for(let i=0;i<125;i++){await delay(400);const r=await app.inject({method:'GET',url,headers:{host:'127.0.0.1'}});last=r.json();if(['running','failed'].includes(last.state))break;}
  expect(last?.state,JSON.stringify(last?.logs)).toBe('running');expect(new URL(last.url).port).not.toBe('8000');const page=await fetch(last.url),text=await page.text();expect(page.status).toBe(200);expect(text).toContain('v2/ui');const health=await fetch(new URL('/api/v1/health',last.url));expect(health.status).toBe(200);const healthBody=await health.json();console.log('V2 isolated verified live',last.url,JSON.stringify(healthBody),text.length,'bytes');
  const script=await fetch(new URL('/v2/ui/app.mjs',last.url));expect(script.status).toBe(200);expect((await script.text()).length).toBeGreaterThan(100);
  const stop=await app.inject({method:'POST',url:url+'/stop',headers:{host:'127.0.0.1'},payload:{sessionId:session}});expect(stop.statusCode).toBe(200);expect(stop.json().state).toBe('stopped');expect(runtime.isRuntimeActive(runId)).toBe(false);session=undefined;
  expect(digest(await readFile(join(dir,'events.jsonl')))).toBe(digest(journal));expect(digest(await readFile(join(dir,'trial-reception.json')))).toBe(digest(receipt));
 }finally{if(session)await app.inject({method:'POST',url:url+'/stop',headers:{host:'127.0.0.1'},payload:{sessionId:session}});await app.close();}
},150000);
