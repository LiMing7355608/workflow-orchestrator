import Fastify from 'fastify';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {expect,it} from 'vitest';
import {emptyState,reduce,deriveRunView,type OrchestratorEvent} from '@orchestrator/core';
import type {RunStore} from '../src/store';
import {readShowcase,registerShowcaseDelivery} from '../src/showcase-delivery';
const root=process.env.SHOWCASE_ROOT;
const version=process.env.SHOWCASE_VERSION??'V1';
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
it.skipIf(!root)('verifies independent showcase manifest and serves actual PNG and source, then generates real selected Windows package',async()=>{
 const id=version==='V1'?'run-my70krft-bf30d492':'run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420';
 const dir=join(root!,'.workflow-orchestrator','runs',id),raw=await readFile(join(dir,'events.jsonl')),events=raw.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s)) as OrchestratorEvent[],state=events.reduce(reduce,emptyState());
 const store={snapshot:state,eventsForRun:()=>events,projectWorkspace:()=>root,isUnavailable:()=>false,recoveryIssue:()=>undefined,wasDeleted:()=>false} as unknown as RunStore;
 console.log('origin status',deriveRunView(state.runs[id]!).status);const d=await readShowcase(store,id,why=>console.log('invalid manifest',why));expect(d).toBeDefined();const v=d!,q=process.env.SHOWCASE_QA!;expect(v.m.scope).toBe('showcase-only');expect(v.images.size).toBeGreaterThanOrEqual(3);expect(v.files.size).toBeGreaterThan(20);
 const app=Fastify();registerShowcaseDelivery(app,store);const route='/api/runs/'+id+'/showcase',headers={host:'127.0.0.1'};
 try{const view=await app.inject({url:route,headers});expect(view.statusCode).toBe(200);expect(view.json().available).toBe(true);expect(view.json().desktop.plan.supported,view.json().desktop.plan.reason).toBe(true);
 const pg=[...v.images.keys()][0]!,im=await app.inject({url:route+'/image?'+new URLSearchParams({pin:v.pin,path:pg}),headers});expect(im.statusCode).toBe(200);expect(digest(im.rawPayload)).toBe(digest(v.images.get(pg)!));
 const f=Array.from(v.files.keys()).find(s=>s.endsWith('.py'))!,source=await app.inject({url:route+'/source?'+new URLSearchParams({pin:v.pin,path:f}),headers});expect(source.statusCode).toBe(200);expect(source.json().text).toBe(v.files.get(f)?.toString('utf8'));
 const stale=await app.inject({method:'POST',url:route+'/desktop',payload:{pin:'0'.repeat(64),approved:true},headers});expect(stale.statusCode).toBe(409);
 const packaged=await app.inject({method:'POST',url:route+'/desktop',payload:{pin:v.pin,approved:true},headers});expect(packaged.statusCode,packaged.body).toBe(200);
 const a=packaged.json().artifact,exe=await readFile(a.artifactPath),cfg=JSON.parse(await readFile(join(dirname(a.artifactPath),'resources/app/release.json'),'utf8'));expect(exe.subarray(0,2).toString()).toBe('MZ');expect(cfg.launcher).toBe(v.spec.launcher);expect(cfg.packageFingerprint).toBe(v.pin);expect(cfg.files.length).toBe(v.files.size);
 const second=await app.inject({method:'POST',url:route+'/desktop',payload:{pin:v.pin,approved:true},headers});expect(second.json().artifact.artifactPath).toBe(a.artifactPath);expect(digest(await readFile(join(dir,'events.jsonl')))).toBe(digest(raw));
 await writeFile(join(q,version+'-showcase-package-proof.json'),JSON.stringify({...a,artifactSha256:digest(exe),artifactBytes:exe.length,appId:cfg.appId,manifestSha256:v.pin,sourceCommit:v.m.sourceCommit,payloadFiles:cfg.files.length,screenshots:v.images.size,launcher:cfg.launcher,originalJournalUnchanged:true},null,2),{flag:'wx'});
 }finally{await app.close();}
 const restart=Fastify();registerShowcaseDelivery(restart,store);try{const t=await restart.inject({url:route,headers});expect(t.json().desktop.artifact?.pin).toBe(v.pin);}finally{await restart.close();}
},150000);
