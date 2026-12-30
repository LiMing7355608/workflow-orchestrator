import Fastify from 'fastify';
import {readFile,writeFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import {emptyState,reduce,type OrchestratorEvent} from '@orchestrator/core';
import type {RunStore} from '../src/store';
import {registerShowcaseDelivery} from '../src/showcase-delivery';
const root=process.env.CONDITIONAL_DESKTOP_ROOT;
const id='run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420';
it.skipIf(!root)('makes the original V2 desktop visible and packable without replacing the approved ZIP or ledger',async()=>{
 const dir=join(root!,'.workflow-orchestrator','runs',id),raw=await readFile(join(dir,'events.jsonl')),events=raw.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)) as OrchestratorEvent[],state=events.reduce(reduce,emptyState());
 const d=JSON.parse(await readFile(join(dir,'trial-conditional-branch.json'),'utf8'));const store={snapshot:state,eventsForRun:()=>events,projectWorkspace:()=>root,isUnavailable:()=>false,recoveryIssue:()=>undefined,wasDeleted:()=>false} as unknown as RunStore;
 const app=Fastify();registerShowcaseDelivery(app,store);const url='/api/runs/'+id+'/conditional-desktop',headers={host:'127.0.0.1'};try{
 const p=await app.inject({url,headers});expect(p.statusCode).toBe(200);expect(p.json().plan.supported,p.body).toBe(true);expect(p.json().pin).toBe(d.packageSha256);
 const result=await app.inject({method:'POST',url,headers,payload:{pin:d.packageSha256,approved:true}});expect(result.statusCode,result.body).toBe(200);const a=result.json().artifact;const b=await readFile(a.artifactPath);expect(b.subarray(0,2).toString()).toBe('MZ');const cfg=JSON.parse(await readFile(join(dirname(a.artifactPath),'resources/app/release.json'),'utf8'));expect(cfg.packageFingerprint).toBe(d.packageSha256);expect(cfg.launcher).toBe('deployment/candidate/launch.py');expect((await readFile(join(dir,'events.jsonl'))).equals(raw)).toBe(true);await writeFile(join(process.env.SHOWCASE_QA!,'original-v2-user-package-proof.json'),JSON.stringify({...a,artifactSha256:createHash('sha256').update(b).digest('hex'),artifactBytes:b.length,appId:cfg.appId,payloadFiles:cfg.files.length,sourceCommit:cfg.commit,sourceSha256:d.packageSha256},null,2),{flag:'wx'});
 }finally{await app.close()}
 const next=Fastify();registerShowcaseDelivery(next,store);try{const read=await next.inject({url,headers});expect(read.json().artifact.pin).toBe(d.packageSha256);}finally{await next.close();}
},150000);
