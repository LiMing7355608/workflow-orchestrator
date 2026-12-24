import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { updateLauncher } from '../src/delivery-launcher.js';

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
    expect(await updateLauncher(base,second)).toBe(entry);
    expect(await readFile(entry,'utf8')).toContain('desktop-two');
    expect(await readFile(first,'utf8')).toBe('one');
    await expect(updateLauncher(base,await release('bad%VAR%'))).rejects.toThrow();
    await writeFile(entry,'user');
    await expect(updateLauncher(base,first)).rejects.toThrow();
    expect(await readFile(entry,'utf8')).toBe('user');
  } finally { await rm(base,{recursive:true,force:true}); }
});
