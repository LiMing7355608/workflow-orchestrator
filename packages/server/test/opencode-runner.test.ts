import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';

async function runScript(script: string, timeoutMs = 3000) {
  const cwd = await mkdtemp(join(tmpdir(), 'opencode-runner-'));
  const file = join(cwd, 'fixture.cjs');
  await writeFile(file, script);
  try {
    return await new SpawnAgentRunner().run({
      runId: 'run-test', nodeId: 'node-test', agentId: 'opencode',
      bin: process.execPath, argv: [process.execPath, file], cwd, timeoutMs, policy: 'default',
    }, () => {});
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

describe('OpenCode process settlement', () => {
  it('rejects an error event even with exit status zero', async () => {
    const result = await runScript('console.log(JSON.stringify({type:"error",error:{name:"AuthError",data:{message:"authentication failed"}}}))');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
  it('rejects empty output and nonzero exit', async () => {
    expect((await runScript('')).ok).toBe(false);
    expect((await runScript('process.exit(7)')).exitCode).toBe(7);
  });
  it('accepts a streamed text response including split Unicode', async () => {
    const result = await runScript('const b=Buffer.from(JSON.stringify({type:"text",part:{text:"中文"}})+"\\n"); process.stdout.write(b.subarray(0,40)); setTimeout(()=>process.stdout.write(b.subarray(40)),10)');
    expect(result.ok).toBe(true);
    expect(result.output).toContain('中文');
  });
  it('reports timeout after terminating the process', async () => {
    const result = await runScript('setInterval(()=>{},1000)', 150);
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
  });
});
