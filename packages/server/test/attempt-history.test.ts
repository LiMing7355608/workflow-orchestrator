import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import type { NodeArtifact } from '@orchestrator/core';
import { ArtifactStore } from '../src/artifacts.js';

const run='run-fixture',node='impl',base='a'.repeat(40),commit='b'.repeat(40);
const capture=(diff:string,sha=commit):NodeArtifact=>({diff,comparison:{baseCommit:base,commit:sha},files:['sample.txt'],bytes:diff.length,capturedAt:'2026-12-01T00:00:00Z'});
it('never replaces an existing attempt, including a no-change diff; unbound text is not version evidence',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'wo-bound-'));
  try {
    const store=new ArtifactStore(tmp);
    await store.save(run,node,capture(''),1);
    await store.save(run,node,capture(''),1);
    await expect(store.save(run,node,capture('altered'),1)).rejects.toThrow();
    await store.save(run,node,capture('new','c'.repeat(40)),2);
    await store.save(run,node,{diff:'legacy',files:[],bytes:6,capturedAt:'2026-12-02'},3);
    const after=new ArtifactStore(tmp);
    expect((await after.loadAttempt(run,node,1,commit))?.diff).toBe('');
    expect((await after.loadAttempt(run,node,2,'c'.repeat(40)))?.diff).toBe('new');
    expect(await after.loadAttempt(run,node,1,'c'.repeat(40))).toBeUndefined();
    expect(await after.loadAttempt(run,node,3,commit)).toBeUndefined();
  } finally { await rm(tmp,{recursive:true,force:true}); }
});
