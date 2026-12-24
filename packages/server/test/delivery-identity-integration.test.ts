import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import type { SavedTaskFiles } from '@orchestrator/core';
import { initializeOutputName, projectOutputPath, projectRunPath } from '../src/project-files.js';
import { deliveryDownloadName, deliveryDirectory, saveIntegratedDelivery } from '../src/deliveries.js';
import { releaseLabel } from '../src/delivery-identity.js';

it('publishes the committed source version and filename, not the working copy, with stable receipts and unchanged source names',async()=>{
  const root=await mkdtemp(join(tmpdir(),'release-identity-'));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:root,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  const id='fixture-run';
  try {
    git('init','-q'); await writeFile(join(root,'package.json'),'{"name":"@garden/field-notes","version":"2.4.1-rc.2+hotfix.3"}');
    await writeFile(join(root,'工程文档.md'),'中文文件名原样保留');
    git('add','--','package.json','工程文档.md');git('commit','-qm','fixture'); const pinned=git('rev-parse','HEAD');
    await writeFile(join(root,'package.json'),'{"name":"uncommitted","version":"9.9.9"}');
    await initializeOutputName(root,id,'农场交付');
    const first=await saveIntegratedDelivery(root,id,pinned,[],undefined,'农场交付',3);
    const second=await saveIntegratedDelivery(root,id,pinned,[],undefined,'农场交付',3);
    const dir=await deliveryDirectory(root,id,'merge',first,'integrated');
    expect(first.artifact).toEqual({id:releaseLabel(first.revision,3,'2.4.1-rc.2+hotfix.3'),filename:'garden-field-notes-'+releaseLabel(first.revision,3,'2.4.1-rc.2+hotfix.3')+'.zip',sourceVersion:'2.4.1-rc.2+hotfix.3'});
    expect(basename(dir)).toBe(first.artifact!.id);expect(first.archive?.commit).toBe(pinned);
    expect((await projectOutputPath(root,id,'result',second.revision))).not.toBe(dir);
    expect(await readFile(join(dir,'工程文档.md'),'utf8')).toBe('中文文件名原样保留');
    expect(await readFile(join(root,'package.json'),'utf8')).toContain('9.9.9');
    expect(await deliveryDownloadName(root,id,first,'运行已改名',9)).toBe(first.artifact!.filename);
  } finally { await rm(root,{recursive:true,force:true}); }
},15000);
it('rejects case-colliding directory components from a real Git tree without publishing or renaming user files',async()=>{
  const root=await mkdtemp(join(tmpdir(),'release-portable-'));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=QA','-c','user.email=fixture@example.invalid','-c','core.ignorecase=false',...args],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
  try{
    git('init','-q');await writeFile(join(root,'baseline.txt'),'unchanged');git('add','baseline.txt');
    const blob=git('rev-parse',':baseline.txt');
    for(const path of ['Docs/a.md','docs/b.md'])git('update-index','--add','--cacheinfo','100644,'+blob+','+path);
    git('commit','-qm','mixed platform folders');const commit=git('rev-parse','HEAD');
    await initializeOutputName(root,'portability','Portable');
    await expect(saveIntegratedDelivery(root,'portability',commit,[])).rejects.toThrow(/Windows/);
    expect(await readFile(join(root,'baseline.txt'),'utf8')).toBe('unchanged');
    expect(git('rev-parse','HEAD')).toBe(commit);
    await expect(readFile(await projectRunPath(root,'portability','output','current.json'))).rejects.toMatchObject({code:'ENOENT'});
  }finally{await rm(root,{recursive:true,force:true});}
},30000);

it('serves a frozen legacy ZIP filename and rejects stale/directory-like filename records',async()=>{
  const root=await mkdtemp(join(tmpdir(),'archive-label-'));try{
    const id='old-job', rev='618c1be2-f19d-4c79-bba1-6870f7db4388';
    const delivery:SavedTaskFiles={revision:rev,files:[],fileCount:0,removed:[]};
    const path=await projectRunPath(root,id,'output','current.json');await mkdir(dirname(path),{recursive:true});
    await writeFile(path,JSON.stringify({revision:rev,filename:'项目-公告台-v1-618c1be2f1.zip'}));
    expect(await deliveryDownloadName(root,id,delivery,'已更名',2)).toBe('项目-公告台-v1-618c1be2f1.zip');
    await writeFile(path,JSON.stringify({revision:rev,filename:'../elsewhere.zip'}));
    expect(await deliveryDownloadName(root,id,delivery,'历史',1)).toBe('项目-历史-v1-618c1be2f1.zip');
    await writeFile(path,JSON.stringify({revision:'different',filename:'newer.zip'}));
    expect(await deliveryDownloadName(root,id,delivery,'历史',1)).toBe('项目-历史-v1-618c1be2f1.zip');
  }finally{await rm(root,{recursive:true,force:true});}
});
