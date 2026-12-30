import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {createHash} from 'node:crypto';
import {expect,it} from 'vitest';
import {inspectOfflineDesktop,packageVerifiedDesktop} from '../src/verified-desktop-packager';
import {planConditionalCandidate} from '../src/conditional-preview';
const input=process.env.ORIGINAL_SHOWCASE_PACKAGE_TEST;
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
it.skipIf(!input)('produces a real Electron Windows EXE from the immutable originally signed V2 ZIP',async()=>{
 const q=process.env.SHOWCASE_QA!,bytes=await readFile(input!),sha=digest(bytes),commit='1115cc482ae0747d1ab3d5f1b98b27df84a2852b';expect(sha).toBe('f1fbd296054f8579d2020d5be01886e915a99427d5e923c255793a8161c7a910');
 const recipe=await planConditionalCandidate(bytes,sha);expect(recipe.recipe.plan.blockers).toEqual([]);const v=await inspectOfflineDesktop(recipe.files,{python:recipe.recipe.native!.python,id:'verified-v2-original-'+sha,commit,fingerprint:sha,launcher:'deployment/candidate/launch.py',indexFile:'dist/index.html'});expect(v.plan.supported,v.plan.reason).toBe(true);
 const logs:string[]=[];const r=await packageVerifiedDesktop({deliveryDir:dirname(input!),outputBaseDir:join(q,'original-v2-desktop'),title:'Smart Library OS V2 原候选试用',revision:sha,signal:AbortSignal.timeout(120000),onLog:(k,t)=>logs.push(k+': '+t)},v.native!);
 const executable=await readFile(r.artifactPath);expect(executable.subarray(0,2).toString()).toBe('MZ');const p=dirname(r.artifactPath);const cfg=JSON.parse(await readFile(join(p,'resources/app/release.json'),'utf8'));expect(cfg.launcher).toBe('deployment/candidate/launch.py');expect(cfg.indexSha).toBe(digest(recipe.files.get('dist/index.html')!));expect(cfg.packageFingerprint).toBe(sha);expect(cfg.files.length).toBe(recipe.files.size);expect(digest(await readFile(input!))).toBe(sha);
 await writeFile(join(q,'original-v2-package-proof.json'),JSON.stringify({...r,artifactSha256:digest(executable),artifactBytes:executable.length,payloadFiles:cfg.files.length,launcher:cfg.launcher,pins:cfg.pins,engine:v.native!.engine.version,appId:cfg.appId,sourceSha256:sha,logs},null,2),{flag:'wx'});
},150000);
