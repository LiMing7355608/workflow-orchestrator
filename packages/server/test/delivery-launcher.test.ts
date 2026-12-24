import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { publishDesktop, updateLauncher } from '../src/delivery-launcher.js';

it('switches a managed entry, preserves prior releases and refuses user files or shell syntax',async()=>{
  const base=await mkdtemp(join(tmpdir(),'desktop-entry-'));
  try {
    const release=async (id:string)=>{
      const dir=join(base,'desktop-'+id);
      await mkdir(dir);
      const exe=join(dir,'我的项目 1.exe');
      await writeFile(exe,id);
      return exe;
    };
    const first=await release('one'),second=await release('two');
    const entry=await updateLauncher(base,first);
    expect(entry).toBe(join(base,'启动最新版.cmd'));
    const modern=join(base,'desktop-packages'), modernDir=join(modern,'desktop-current');
    await mkdir(modernDir,{recursive:true});await writeFile(join(modernDir,'notes.exe'),'fixture');
    expect(await updateLauncher(modern,join(modernDir,'notes.exe'))).toBe(join(modern,'start-latest.cmd'));
    expect(await updateLauncher(base,second)).toBe(entry);
    expect(await readFile(entry,'utf8')).toContain('desktop-two');
    expect(await readFile(first,'utf8')).toBe('one');
    await expect(updateLauncher(base,await release('bad%VAR%'))).rejects.toThrow();
    await writeFile(entry,'user');
    await expect(updateLauncher(base,first)).rejects.toThrow();
    expect(await readFile(entry,'utf8')).toBe('user');
  } finally { await rm(base,{recursive:true,force:true}); }
});

it('replaces only the managed release and keeps one stable path',async()=>{
  const base=await mkdtemp(join(tmpdir(),'managed-release-'));
  const stage=async (version:string)=>{
    const outputDir=join(base,'desktop-'+version+'-20261224000000');
    await mkdir(outputDir);
    const artifactPath=join(outputDir,'app.exe');
    await writeFile(artifactPath,version);
    return publishDesktop(base,{outputDir,artifactPath,strategy:'electron-wrapper',artifactKind:'exe'});
  };
  try {
    const old=await stage('v1'),current=await stage('v2');
    expect(old.artifactPath).toBe(current.artifactPath);
    expect(await readFile(old.artifactPath,'utf8')).toBe('v2');
    expect(await (await import('node:fs/promises')).readdir(base)).toEqual(['desktop-current']);
    await rm(join(current.outputDir,'.workflow-desktop-managed'));
    await expect(stage('v3')).rejects.toThrow(/管理/);
    expect(await readFile(old.artifactPath,'utf8')).toBe('v2');
  } finally { await rm(base,{recursive:true,force:true}); }
});
