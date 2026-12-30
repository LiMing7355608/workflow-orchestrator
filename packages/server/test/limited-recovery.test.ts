import {it,expect} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GitWorktreeWorkspace} from '../src/workspace.js';
import {rateLimitedFailure} from '@orchestrator/core';

it('checks the original bytes before continuing a rate-limited worker, including same-size edits',async()=>{
  const root=await mkdtemp(join(tmpdir(),'retry-rate-'));
  try{
    const work=join(root,'run','worker'),saved=join(root,'saved');
    for(const dir of [work,saved]){
      await mkdir(dir,{recursive:true});
      await writeFile(join(dir,'报告.md'),'abc');
    }
    const ws=new GitWorktreeWorkspace(root,root);
    const check=(path='报告.md')=>ws.matchesRecovery('run','worker',saved,[{path,bytes:3}]);
    expect(await check()).toBe(true);
    expect(await check('../报告.md')).toBe(false);
    await writeFile(join(work,'报告.md'),'def');
    expect(await check()).toBe(false);
    expect(rateLimitedFailure('OpenCode：服务端限制了本次请求，请稍后再试；这不一定是余额不足。')).toBe(true);
    expect(rateLimitedFailure('HTTP 401')).toBe(false);
  }finally{await rm(root,{recursive:true,force:true});}
});
