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

it('streams public CodeBuddy activity without raw tool arguments, private thoughts or stderr', async () => {
  const records = [
    {type:'system',subtype:'init',session_id:'session-1', env:'PRIVATE_ENV'},
    {type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE_THINK'},{type:'tool_use',name:'Read',input:{secret:'PRIVATE_ARG'}}]}},
    {type:'user',message:{content:[{type:'tool_result',content:'PRIVATE_RESULT'}]}},
    {type:'result',result:'done',usage:{input_tokens:4},session_id:'session-1'},
  ];
  const fixture = records.map(row => JSON.stringify(row)).join('\n');
  const chunks: string[] = [];
  const run = await new SpawnAgentRunner().run({
    runId:'fixture',nodeId:'cli',agentId:'workbuddy',cwd:tmpdir(),bin:'codebuddy',timeoutMs:5000,policy:'default',
    argv:['codebuddy','-e',`process.stderr.write("PRIVATE_STDERR");process.stdout.write(${JSON.stringify(fixture.slice(0,25))});setTimeout(()=>process.stdout.write(${JSON.stringify(fixture.slice(25))}),10)`,'--','stream-json'],
  }, c => chunks.push(c));
  expect(run.ok).toBe(true);
  expect(chunks.join('')).toBe(run.output);
  expect(run.output).not.toContain('PRIVATE_');
  expect(run.output).toContain('"name":"Read"');
  expect(run.output).toContain('tool_finished');
  expect(run.output).toContain('"result":"done"');
  expect(run.output).toContain('session-1');
});
