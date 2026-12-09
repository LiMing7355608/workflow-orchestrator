import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { SpawnAgentRunner } from '../src/runners.js';

vi.mock('../src/probe.js', () => ({
  resolveExecutable: () => ({ command: process.execPath, prefixArgs: [], path: process.execPath }),
}));

it('reports missing CodeBuddy login even when the CLI exits with status zero', async () => {
  const run = await new SpawnAgentRunner().run({
    runId: 'login-check', nodeId: 'cli', agentId: 'workbuddy', cwd: tmpdir(),
    bin: 'codebuddy', timeoutMs: 5000, policy: 'default',
    argv: ['codebuddy', '-e', 'process.stderr.write("Authentication required. Please use /login command to sign in to your account")'],
  }, () => {});
  expect(run).toMatchObject({ ok: false, exitCode: 0, error: expect.stringContaining('/login') });
});

it('lets a streaming implementation exceed the time window while stdout continues', async () => {
  const runner = new SpawnAgentRunner();
  const request = {
    runId: 'streaming-implement', nodeId: 'cli', agentId: 'opencode', cwd: tmpdir(),
    bin: 'opencode', timeoutMs: 750, policy: 'default' as const,
    argv: ['opencode', '-e', 'const tick=setInterval(()=>console.log("working"),75);setTimeout(()=>clearInterval(tick),1350);'],
  };
  const active = await runner.run({ ...request, timeoutMode: 'idle' }, () => {});
  expect(active).toMatchObject({ ok: true, exitCode: 0 });
  expect(active.output).toContain('working');
  const idle = await runner.run({
    ...request, timeoutMode: 'idle', argv: ['opencode', '-e', 'console.log("started");setInterval(()=>{},1000);'],
  }, () => {});
  expect(idle).toMatchObject({ ok: false, timedOut: true });
}, 10_000);
