import { spawnSync } from 'node:child_process';
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, it } from 'vitest';
import { openSingleFile } from '../src/single-file.js';

it('accepts ordinary files and genuine Windows short-name aliases, but still rejects misleading short-name links and hard links',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'workflow-long-filename-')));
  try{
    const ordinary=join(root,'normal-data-directory');await mkdir(ordinary);
    const file=join(ordinary,'declared.txt');await writeFile(file,'proof');
    const checked=await openSingleFile(file,5,5);
    try{expect(await checked.readFile('utf8')).toBe('proof');}finally{await checked.close();}
    await expect(openSingleFile(file,6)).rejects.toThrow();
    await expect(openSingleFile(file,undefined,4)).rejects.toThrow();
    if(process.platform==='win32'){
      // Get the filesystem's actual alias, not a fabricated replacement. Some volumes
      // disable 8.3 names, so that case still exercises all other identity checks.
      const shortName=spawnSync('cmd.exe',['/d','/c','for %I in ("%WF_SINGLE_FILE_TEST_ROOT%") do @echo %~sI'],{
        env:{...process.env,WF_SINGLE_FILE_TEST_ROOT:root},encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true
      });
      expect(shortName.status).toBe(0);expect(shortName.error).toBeUndefined();
      const alias=shortName.stdout.trim();
      expect(relative(await realpath(alias),root)).toBe('');
      if(relative(alias,root)!==''){
        const aliased=await openSingleFile(join(alias,'normal-data-directory','declared.txt'),5);
        try{expect(await aliased.readFile('utf8')).toBe('proof');}finally{await aliased.close();}
      }
    }
    const deceptive=join(root,'FAKE~1');
    await symlink(ordinary,deceptive,process.platform==='win32'?'junction':'dir');
    await expect(openSingleFile(join(deceptive,'declared.txt'))).rejects.toThrow();
    const hard=join(root,'hard-link.txt');await link(file,hard);
    await expect(openSingleFile(file)).rejects.toThrow();
    await expect(openSingleFile(hard)).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
},15000);