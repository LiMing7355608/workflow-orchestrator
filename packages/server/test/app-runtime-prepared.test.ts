import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,mkdir,readFile,realpath,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join } from 'node:path';
import { afterEach,expect,it } from 'vitest';
import { preparedRuntime,guardPreparedProcess,type Identity } from '../src/app-runtime-prepared.js';
import { projectOutputPath,projectRunPath } from '../src/project-files.js';

const roots:string[]=[];
afterEach(async()=>{while(roots.length)await rm(roots.pop()!,{force:true,recursive:true});});
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const id='native-prepared';
const code={
 'app/main.py':'from fastapi import FastAPI\\ndef create_app(): return FastAPI()',
 'backend/main.py':'# backend',
 'backend/requirements.txt':'fastapi',
 'frontend/package.json':'{}',
 'frontend/package-lock.json':'{}',
 'deployment/trial/launch.py':'# --app-root --db --host --port --no-browser\\nuvicorn.run()',
 'deployment/trial/start.bat':'echo start',
 'deployment/trial/stop.bat':'echo stop',
};
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'prepared-preview-')));roots.push(root);
 const selection={root,revision:randomUUID(),commit:'a'.repeat(40),stamp:{digest:'b'.repeat(64)}};
 const source=new Map(Object.entries(code).map(([k,v])=>[k,Buffer.from(v)]));
 const dir=join(dirname(await projectOutputPath(root,id,'result',selection.revision)),'local-trial-build');
 const files={...code,'start.bat':code['deployment/trial/start.bat'],'stop.bat':code['deployment/trial/stop.bat'],'frontend/dist/index.html':'<main>OK</main><script src="/assets/main.js"></script>','frontend/dist/assets/main.js':'document.title="real"'}; 
 const rows=[];
 for (const [path,v] of Object.entries(files)){const b=Buffer.from(v);await mkdir(dirname(join(dir,path)),{recursive:true});await writeFile(join(dir,path),b);rows.push({path,bytes:b.length,sha256:sha(b)});}
 const manifest={schemaVersion:1,kind:'trial-offline-package',destination:dir,fileCount:rows.length,files:rows};
 const save=()=>writeFile(join(dir,'package-manifest.json'),JSON.stringify(manifest));
 await save();return{dir,source,selection,manifest,save,plan:()=>preparedRuntime(source,id,selection)};
}
it('recognises an authenticated nested native package and binds the exact manifest',async()=>{
 const f=await fixture(),a=await f.plan();
 expect(a?.native?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
 expect(a?.plan.kind).toBe('fullstack');
 expect(a?.native?.assets.get('index.html')?.toString()).toContain('OK');
 expect((await preparedRuntime(f.source,id,{...f.selection,stamp:{digest:'c'.repeat(64)}}))?.native?.fingerprint).not.toBe(a?.native?.fingerprint);
},20000);
it.each(['extra-module','bad-launcher','bad-dist','foreign-destination','missing-record'])('rejects forged prepared package %s',async(kind)=>{
 const f=await fixture();
 if(kind==='extra-module')await writeFile(join(f.dir,'backend/inject.py'),'malicious');
 if(kind==='bad-launcher'){
  const b=Buffer.from('different');await writeFile(join(f.dir,'deployment/trial/launch.py'),b);
  Object.assign(f.manifest.files.find(r=>r.path==='deployment/trial/launch.py')!,{bytes:b.length,sha256:sha(b)});await f.save();
 }
 if(kind==='bad-dist')await writeFile(join(f.dir,'frontend/dist/assets/main.js'),'different');
 if(kind==='foreign-destination'){f.manifest.destination=dirname(f.dir);await f.save();}
 if(kind==='missing-record'){f.manifest.files=f.manifest.files.filter(x=>x.path!=='app/main.py');f.manifest.fileCount--;await f.save();}
 const result=await f.plan();expect(result?.native).toBeUndefined();expect(result?.plan.blockers.length).toBeGreaterThan(0);
},20000);


it('uses a bounded process identity and fails closed when the OS reports a reused PID/port',async()=>{
 const identity={pid:1234,port:43210,created:'before'};
 let time=100,alive=true,resolveProbe!:(v:Identity|undefined)=>void,count=0;
 const guard=guardPreparedProcess('isolated',identity,{now:()=>time,alive:()=>alive,probe:()=>{count++;return new Promise(ok=>{resolveProbe=ok;});}});
 expect(await guard()).toBe(true);
 time+=4100;
 // An expensive pending verification is shared and does not block the request.
 expect(await guard()).toBe(true);expect(await guard()).toBe(true);expect(count).toBe(1);
 resolveProbe({...identity,created:'after'});
 await new Promise(r=>setTimeout(r,0));
 expect(await guard()).toBe(false);alive=false;expect(await guard()).toBe(false);
});

it('denies proxy if an OS heartbeat hangs beyond its bounded receipt or the process exits',async()=>{
 let time=0,alive=true;
 const g=guardPreparedProcess('bounded',{pid:1,port:4321,created:'x'},{now:()=>time,alive:()=>alive,probe:()=>new Promise(()=>{})});
 time=5000;expect(await g()).toBe(true);time=10001;expect(await g()).toBe(false);
 const h=guardPreparedProcess('dead',{pid:1,port:4321,created:'x'},{now:()=>0,alive:()=>alive,probe:()=>Promise.resolve(undefined)});
 alive=false;expect(await h()).toBe(false);
});


it('an explicitly requested existing-process connection cannot launch anything if the original process is absent',async()=>{
 const f=await fixture(),app=(await import('fastify')).default();
 const root=f.selection.root,src=join(root,'original-source');
 const {writeProjectZip}=await import('../src/project-zip.js');
 for(const [name,b] of f.source){const file=join(src,name);await mkdir(dirname(file),{recursive:true});await writeFile(file,b);}
 const zip=await projectRunPath(root,id,'output',f.selection.revision+'.zip');await mkdir(dirname(zip),{recursive:true});
 const archive={...await writeProjectZip(src,zip),commit:f.selection.commit};
 const {registerAppRuntime}=await import('../src/app-runtime.js');
 const store={snapshot:{runs:{[id]:{id,nodes:{merge:{id:'merge',action:'merge',finishedAt:new Date().toISOString(),mergedBranch:'release',mergeReceipt:{commit:f.selection.commit},delivery:{revision:f.selection.revision,archive}}}}}},projectWorkspace:()=>root,wasDeleted:()=>false,isUnavailable:()=>false,recoveryIssue:()=>undefined};
 const {isRuntimeActive}=registerAppRuntime(app,store as unknown as import('../src/store.js').RunStore);
 try{
  const path='/api/runs/'+id+'/app-runtime';const plan=await app.inject(path);expect(plan.json().preparedFingerprint).toBeTruthy();
  const res=await app.inject({method:'POST',url:path+'/start',payload:{approved:true,revision:f.selection.revision,commit:f.selection.commit,connectExistingOnly:true,expectedExistingPid:12345}});
  expect([409,422]).toContain(res.statusCode);
  expect(isRuntimeActive(id)).toBe(false);
 }finally{await app.close();}
},20000);
