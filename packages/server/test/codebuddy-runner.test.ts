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


it('observes a quiet CodeBuddy process without killing it or logging private bytes', async () => {
  const runner = new SpawnAgentRunner();
  const phases: string[] = [];
  const privateRecord = JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE'}]}});
  const tool = JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read'}]}});
  const script = `const heartbeat=setInterval(()=>console.log(${JSON.stringify(privateRecord)}),40);setTimeout(()=>{clearInterval(heartbeat);console.log(${JSON.stringify(tool)});process.exitCode=7},1300)`;
  const result = await runner.run({runId:'budget',nodeId:'fixture',agentId:'workbuddy',cwd:tmpdir(),bin:'codebuddy',timeoutMs:250,timeoutMode:'idle',policy:'default',onProcessStatus:p=>phases.push(p),argv:['codebuddy','-e',script,'--','stream-json']},()=>{});
  expect(phases).toEqual(['cli_started','cli_quiet','cli_active']);
  expect(result).toMatchObject({ok:false,exitCode:7,timedOut:false});
  expect(result.output).toContain('Read');
  expect(result.output).not.toMatch(/PRIVATE|cli_quiet/);
  const short = await runner.run({runId:'short',nodeId:'review',agentId:'workbuddy',cwd:tmpdir(),bin:'codebuddy',timeoutMs:250,policy:'default',argv:['codebuddy','-e','setTimeout(()=>{},1500)']},()=>{});
  expect(short).toMatchObject({timedOut:true,diagnostic:{timeoutSource:'overall',limitMs:250}});
});
it('lets the user cancel a still-live quiet implementation', async () => {
  const runner = new SpawnAgentRunner();
  const target = {runId:'manual-stop',nodeId:'cli'};
  let stop: Promise<number> | undefined;
  const result = await runner.run({...target,agentId:'opencode',cwd:tmpdir(),bin:'opencode',timeoutMs:200,timeoutMode:'idle',policy:'default',
    argv:['opencode','-e','setTimeout(()=>{},2500)'],onProcessStatus:phase=>{if(phase==='cli_quiet') stop=runner.cancel(target);}},()=>{});
  expect(result).toMatchObject({ok:false,cancelled:true,timedOut:false});
  expect(await stop).toBe(1);
});

it.each([
  [{type:'result', is_error:true, errors:['Upstream gateway returned empty stream; PRIVATE_KEY'], result:'PRIVATE_PAYLOAD'}, '模型未返回有效响应'],
  [{type:'result',subtype:'error_during_execution',result:'PRIVATE_PAYLOAD'}, 'CLI 返回了错误结果'],
  [{type:'assistant',message:{content:[{type:'text',text:'starting'}]}}, '未收到最终执行结果'],
])('fails an incomplete CodeBuddy turn even with exit code zero', async (record, expected) => {
  const line = JSON.stringify(record);
  const result = await new SpawnAgentRunner().run({runId:'receipt',nodeId:'impl',agentId:'workbuddy',cwd:tmpdir(),bin:'codebuddy',
    timeoutMs:5000,policy:'default',argv:['codebuddy','-e',`process.stdout.write(${JSON.stringify(line)})`,'--','stream-json']},()=>{});
  expect(result).toMatchObject({ok:false,exitCode:0,diagnostic:{kind:'response'},error:expect.stringContaining(expected as string)});
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_/);
});

it.each(['finishes', 'quiet', 'hard-cap'] as const)('bounds CodeBuddy PM by accepted progress and absolute deadline (%s)', async mode => {
  const visible = JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'public planning progress'}]}});
  const hidden = JSON.stringify({type:'assistant',message:{content:[{type:'thinking',thinking:'PRIVATE heartbeat'}]}});
  const record = mode === 'quiet' ? hidden : visible;
  const terminal = JSON.stringify({type:'result',result:'done'});
  const script = `const tick=setInterval(()=>console.log(${JSON.stringify(record)}),60);` +
    (mode === 'finishes' ? `setTimeout(()=>{clearInterval(tick);console.log(${JSON.stringify(terminal)})},800);` : '');
  const result = await new SpawnAgentRunner().run({
    runId:'planning-budget',nodeId:mode,agentId:'workbuddy',cwd:tmpdir(),bin:'codebuddy',policy:'default',
    timeoutMs:650,progressGraceMs:700,argv:['codebuddy','-e',script,'--','stream-json'],
  },()=>{});
  if (mode === 'finishes') expect(result).toMatchObject({ok:true,timedOut:false});
  if (mode === 'quiet') {
    expect(result).toMatchObject({ok:false,timedOut:true,diagnostic:{kind:'timeout',timeoutSource:'inactivity',limitMs:650}});
    expect(result.output).not.toContain('PRIVATE');
  }
  if (mode === 'hard-cap') expect(result).toMatchObject({ok:false,timedOut:true,diagnostic:{kind:'timeout',timeoutSource:'overall',limitMs:1350}});
}, 10_000);
