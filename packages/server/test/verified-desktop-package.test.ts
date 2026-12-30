import {createHash,randomUUID}from'node:crypto';
import {mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';
import {tmpdir}from'node:os';
import {join,dirname}from'node:path';
import {afterEach,expect,it}from'vitest';
import {projectRunPath}from'../src/project-files.js';
import {reviewedDesktopAssets,type NativePackSelection}from'../src/verified-desktop-packager.js';
const key='frontend/dist/index.html',bytes=Buffer.from('<h1>Reviewed</h1>'),sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const roots:string[]=[];afterEach(async()=>{for(const r of roots.splice(0))await rm(r,{recursive:true,force:true});});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(),'desktop-snapshot-'));roots.push(root);
 const revision=randomUUID(),commit='a'.repeat(40),s:NativePackSelection={root,id:'run-desktop-receipt',revision,commit,stamp:{algorithm:'sha256',commit,digest:'b'.repeat(64),bytes:256,entries:1}as NativePackSelection['stamp']};
 const raw={files:new Map([[key,bytes]]),fingerprint:'d'.repeat(64)};const source=new Map<string,Buffer>();
 const binding={schema:'workflow-native-preview-binding/v1',runId:s.id,revision,commit,archiveSha256:s.stamp.digest,packageFingerprint:raw.fingerprint,enabled:false,at:new Date().toISOString()};
 const file=await projectRunPath(root,s.id,'native-preview-binding.json');await mkdir(dirname(file),{recursive:true});
 const check=()=>reviewedDesktopAssets(source,raw,s);const put=(body:unknown)=>writeFile(file,JSON.stringify(body));
 return{source,s,raw,binding,put,check};
}
it('accepts compiled bytes only from the archived output or its complete scan',async()=>{
 const f=await fixture();expect(await f.check()).toBe(false);f.source.set(key,bytes);expect(await f.check()).toBe(true);
 f.source.delete(key);const scan={status:'pass',violations:[],files:[{path:key,bytes:bytes.length,sha256:sha(bytes)}]};
 const p='deployment/trial/evidence/browser/static-scan-package.json';f.source.set(p,Buffer.from(JSON.stringify(scan)));expect(await f.check()).toBe(true);
 f.raw.files.set('frontend/dist/assets/other.js',Buffer.from('new'));expect(await f.check()).toBe(false);
});
it('a new frontend is eligible only when the owner previously approved the exact local preview',async()=>{
 const f=await fixture();await f.put(f.binding);expect(await f.check()).toBe(true);
 for(const [k,v] of Object.entries({runId:'other',revision:randomUUID(),commit:'0'.repeat(40),archiveSha256:'0'.repeat(64),packageFingerprint:'0'.repeat(64),enabled:null})){
  await f.put({...f.binding,[k]:v});expect(await f.check()).toBe(false);
 }
});
