import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SpawnAgentRunner } from '../src/runners.js';
import { withNodeCancellation } from '../src/node-cancellation.js';
import { isPidAlive } from '../src/process-tree.js';

const request = {runId:'stop-run',nodeId:'worker',agentId:'test',cwd:tmpdir(),bin:'node',
  prompt:'',argv:[],timeoutMs:20000,policy:'default' as const};

it('propagates node cancellation to signal-only clients without claiming a process exit', async () => {
  const runner = withNodeCancellation({run:async input => {
    await delay(3000, undefined, {signal:input.signal});
    return {ok:true,output:'',exitCode:0};
  }});
  const job = runner.run(request,()=>{});
  expect(await runner.cancel!(request)).toBe(0);
  expect(await job).toMatchObject({cancelled:true});
});

it('stops the real local CLI tree, leaving the other worker untouched', async () => {
  const dir = await mkdtemp(join(tmpdir(),'cli-tree-'));
  const runner = withNodeCancellation(new SpawnAgentRunner());
  const launch = (nodeId:string) => {
    const script = "const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('node:fs').writeFileSync('"+nodeId+"',JSON.stringify([process.pid,c.pid]));setInterval(()=>{},1000)";
    return runner.run({...request,nodeId,cwd:dir,argv:[process.execPath,'-e',script]},()=>{});
  };
  const a=launch('worker'), b=launch('other');
  async function pids(name:string):Promise<number[]> {
    for(let i=0;i<100;i++){
      const text=await readFile(join(dir,name),'utf8').catch(()=>undefined);
      if(text)return JSON.parse(text);
      await delay(50);
    }
    throw new Error('CLI did not start');
  }
  try {
    const target=await pids('worker'), sibling=await pids('other');
    expect(target.every(isPidAlive)).toBe(true);
    expect(await runner.cancel!(request)).toBe(1);
    expect((await a).cancelled).toBe(true);
    for(let i=0;i<40 && target.some(isPidAlive);i++)await delay(50);
    expect(target.some(isPidAlive)).toBe(false);
    expect(sibling.every(isPidAlive)).toBe(true);
  }finally{
    await runner.cancel!({runId:request.runId});
    await Promise.all([a,b]);
    await rm(dir,{recursive:true,force:true,maxRetries:4});
  }
},20000);
