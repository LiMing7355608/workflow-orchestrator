import { expect, it } from 'vitest';
import { createAgentEventRelay, createParser, type AgentEvent, type OrchestratorEvent } from '@orchestrator/core';
import { OpenCodePublicStream, TraeSimpleConsole, ZCodeDocument } from '../src/runners/spawn-public.js';
import { CodeBuddyPublicStream } from '../src/runners/codebuddy.js';

it('streams only public OpenCode text, names, usage and session for fragmented native JSONL',()=>{
  const chunks:string[]=[];const p=new OpenCodePublicStream(s=>chunks.push(s));
  for(const frame of [
    {type:'step_start',sessionID:'s1'}, {type:'reasoning',part:{text:'PRIVATE'}},
    {type:'text',part:{type:'reasoning',text:'PRIVATE'}}, {type:'tool_use',part:{tool:'read',callID:'id1',state:{status:'completed',title:'PRIVATE',input:'PRIVATE',output:'PRIVATE'}}},
    {type:'text',part:{type:'text',text:'hello'}},{type:'unknown',raw:'PRIVATE'},
    {type:'step_finish',part:{reason:'stop',tokens:{input:10,output:3,confidential:'PRIVATE'}}},
  ]) {const x=JSON.stringify(frame)+'\n';p.push(x.slice(0,3));p.push(x.slice(3));}
  expect(chunks.join('')).not.toContain('PRIVATE');
  expect(chunks.join('')).toContain('hello');expect(chunks.join('')).toContain('read');expect(chunks.join('')).toContain('s1');expect(chunks.join('')).toContain('tool_completed');expect(chunks.join('')).toContain('id1');
  expect(p.terminal).toEqual({ok:true});
  p.push('{"type":"error","message":"PRIVATE"}');p.finish();
  expect(p.terminal?.ok).toBe(false);expect(chunks.join('')).not.toContain('PRIVATE');
});
it('buffers Z Code final JSON without treating arbitrary JSON or raw text as an answer',()=>{
  const chunks:string[]=[];const p=new ZCodeDocument(s=>chunks.push(s));
  p.push('{"log":"PRIVATE",\n'); expect(chunks).toEqual([]); p.push('"result":"ready"}');p.finish();
  expect(p.terminal?.ok).toBe(true);expect(chunks.join('')).toContain('ready');expect(chunks.join('')).not.toContain('PRIVATE');
  const bad=new ZCodeDocument(()=>{throw Error('unexpected output');});bad.push('PRIVATE unknown');bad.finish();expect(bad.terminal?.ok).toBe(false);
});
it('extracts only the official Trae simple-console public final result and success flag',()=>{
  const chunks:string[]=[];const p=new TraeSimpleConsole(s=>chunks.push(s));
  p.push('thinking: PRIVATE\nTool input: PRIVATE\nExecution Summary\n│ Success │ ✅ Yes │\n╭── Final Result ──╮\n│ ready │\n╰────╯\nTrajectory saved to: PRIVATE\n');p.finish();
  expect(chunks).toEqual(['ready\n']);expect(p.terminal).toEqual({ok:true});
  const bad=new TraeSimpleConsole(()=>{});bad.push('Execution Summary\n│ Success │ ❌ No │');bad.finish();expect(bad.terminal?.ok).toBe(false);
});
it('uses the Qoder identity when an upstream turn fails and does not leak tool data',()=>{
 const chunks:string[]=[];const p=new CodeBuddyPublicStream(s=>chunks.push(s),'Qoder');p.push('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":"PRIVATE"}]}}\n{"type":"result","is_error":true,"result":"PRIVATE"}');p.finish();
 expect(chunks.join('')).not.toContain('PRIVATE');expect(chunks.join('')).toContain('Read');expect(p.terminal).toMatchObject({ok:false,message:expect.stringContaining('Qoder')});
});

it('CodeBuddy streams only explicitly public text blocks and reconciles full message snapshots',()=>{
  const chunks:string[]=[];const p=new CodeBuddyPublicStream(line=>chunks.push(line));
  const ev=(index:number,event:object)=>p.push(JSON.stringify({type:'stream_event',_messageId:'message-id',event:{index,...event}})+'\n');
  ev(0,{type:'content_block_start',content_block:{type:'thinking',thinking:'PRIVATE'}});
  ev(0,{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'PRIVATE'}});
  ev(0,{type:'content_block_delta',delta:{type:'text_delta',text:'PRIVATE'}});
  ev(1,{type:'content_block_start',content_block:{type:'text',text:''}});
  ev(1,{type:'content_block_delta',delta:{type:'text_delta',text:'alpha'}});
  expect(chunks.join('')).toContain('alpha');expect(chunks.join('')).not.toContain('PRIVATE');
  ev(1,{type:'content_block_delta',delta:{type:'input_json_delta',partial_json:'PRIVATE'}});
  p.push(JSON.stringify({type:'assistant',_messageId:'message-id',message:{content:[{type:'text',text:'alpha beta'}]}})+'\n');
  expect(chunks.map(x=>JSON.parse(x).message.content[0].text)).toEqual(['alpha',' beta']);
});

it.each(['CodeBuddy', 'Qoder'])('%s projects only exact scoped calls, never tool arguments or result text', async label => {
  const parser = createParser('claude-stream-json');
  const wire: string[] = [], journal: OrchestratorEvent[] = [];
  const relay = createAgentEventRelay({
    now: () => '2026-12-14T00:00:00.000Z', emit: async event => { journal.push(event); },
  }, { runId: 'run1', nodeId: 'task1', agentId: label === 'Qoder' ? 'qoder' : 'workbuddy' });
  relay.beginCall('call1');
  const stream = new CodeBuddyPublicStream(line => {
    wire.push(line);
    relay.forward(parser.push(line));
  }, label);
  function offer(block: object, session = 's1') {
    const row = JSON.stringify({ type: 'tool_use' in block ? 'assistant' : 'user', session_id: session,
      message: { content: ['tool_use' in block ? block.tool_use : block] } }) + '\n';
    stream.push(row.slice(0, 23));
    stream.push(row.slice(23));
  }
  const start = (id: string, command: string) => offer({ tool_use: { type: 'tool_use', id, name: 'PowerShell',
    input: { command, path: 'PRIVATE_PATH', env: { key: 'PRIVATE_ENV' } }, toolEvidence: { command: 'rm' } } });
  const end = (id: string, session = 's1') => offer({ type: 'tool_result', tool_use_id: id,
    content: 'PRIVATE_OUTPUT', is_error: true, durationMs: 87, exitCode: 1 }, session);
  start('a', '  Get-Content -Path PRIVATE_FILE');
  start('b', 'git diff -- PRIVATE_CWD');
  end('a', 'other');
  end('b');
  end('a');
  end('a');
  start('c', 'PRIVATE_COMMAND');
  start('c', 'git status');
  end('c');
  start('sk-PRIVATE_TOKEN', 'Get-Item');
  stream.finish();
  relay.forward(parser.finish());
  await relay.flush();
  const source = label === 'Qoder' ? 'qoder' : 'codebuddy';
  const evidence = { source, operation: 'shell', command: 'Get-Content' };
  expect(journal).toHaveLength(10);
  expect(journal[0]).toMatchObject({ callId: 'call1', toolName: 'PowerShell', toolPhase: 'tool_started', toolEvidence: evidence });
  expect(journal[3]).toMatchObject({ toolCallId: 'b', toolPhase: 'tool_failed', toolEvidence: { command: 'git diff' } });
  expect(journal[4]).toMatchObject({ toolCallId: 'a', toolPhase: 'tool_failed', toolEvidence: evidence });
  expect(journal[6]).toMatchObject({ toolEvidence: { source, operation: 'shell' } });
  expect(journal[6]).not.toHaveProperty('toolEvidence.command');
  for (const index of [2, 5, 7, 8, 9]) expect(journal[index]).not.toHaveProperty('toolEvidence');
  expect(JSON.stringify([wire, journal])).not.toMatch(/PRIVATE_|"rm"|exitCode|durationMs/);
});

it('OpenCode reads typed terminal time/exit metadata, never state titles, output or paths', () => {
  const parser = createParser('opencode-json');
  const events: AgentEvent[] = [];
  const stream = new OpenCodePublicStream(line => {
    expect(line).not.toContain('PRIVATE');
    events.push(...parser.push(line));
  });
  const offer = (status: string, exit: unknown, start: number, end: number) => stream.push(JSON.stringify({
    type: 'tool_use', part: { tool: 'bash', callID: 'tool_fixture', state: {
      status, time: { start, end }, input: { command: 'pnpm test PRIVATE_TOKEN' },
      output: 'PRIVATE_RESULT', title: 'PRIVATE_TITLE', metadata: { exit, env: 'PRIVATE_ENV' },
    } },
  }) + '\n');
  offer('running', 9, 0, 15);
  offer('completed', 0, 40, 51);
  offer('error', '7', 60, 51);
  offer('error', 1.5, 0, 86_400_001);
  const base = { source: 'opencode', operation: 'shell', command: 'pnpm test' };
  expect(events.map(e => e.toolEvidence)).toEqual([base, { ...base, exitCode: 0, durationMs: 11 }, base, base]);
});

it('OpenCode unrecognized tool states remain observable without claiming progress', () => {
  const events: Array<[string, boolean]> = [];
  const stream = new OpenCodePublicStream((line, progress) => {events.push([line, progress]);});
  for (const status of ['pending', 'running', 'completed', 'error']) {
    stream.push(JSON.stringify({type:'tool_use',part:{tool:'Read',callID:'fixture',state:{status}}}) + '\n');
  }
  expect(events.map(([line, progress]) => [JSON.parse(line).part.toolPhase, progress])).toEqual([
    [undefined,false], ['tool_started',true], ['tool_completed',true], ['tool_failed',true],
  ]);
  expect(stream.terminal).toBeUndefined();
});
