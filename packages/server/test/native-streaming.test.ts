import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { claudePublicStream } from '../src/runners/claude-sdk.js';
import { translateEvent } from '../src/runners/dsh-sdk.js';
import { translateUpdate, toWireLine } from '../src/runners/acp.js';
import { CodexAppServerWire } from '../src/runners/codex.js';
import { nativeDeadline } from '../src/runners/native-stream.js';

const secret = 'SENTINEL_PRIVATE_DO_NOT_PUBLISH';
it('Claude forwards public deltas before a snapshot, deduplicates tools and omits private/echo/nested messages', () => {
  const translate = claudePublicStream();
  const send = (message: unknown) => translate(message as Parameters<typeof translate>[0]);
  const partial = (event: unknown) => send({ type: 'stream_event', event });
  partial({ type: 'message_start', message: { id: 'm' } });
  for (const delta of [{type:'thinking_delta',thinking:secret}, {type:'input_json_delta', partial_json:secret}])
    expect(partial({type:'content_block_delta',delta})).toBeUndefined();
  expect(partial({type:'content_block_delta',delta:{type:'text_delta',text:'first'}})).toContain('first');
  const tool = {type:'tool_use',id:'k',name:'Read',input:{path:secret}};
  const firstTool = partial({type:'content_block_start',content_block:tool});
  expect(firstTool).toContain('Read'); expect(firstTool).not.toContain(secret);
  const snapshot = send({type:'assistant',message:{id:'m',content:[
    {type:'text',text:'first tail'},tool,{type:'thinking',thinking:secret}]}});
  expect(snapshot).toContain(' tail'); expect(snapshot).not.toMatch(/first|Read|SENTINEL/);
  expect(send({type:'user',message:{content:[{type:'tool_result',content:secret}]}})).toBeUndefined();
  expect(send({type:'assistant',parent_tool_use_id:'x',message:{content:[{type:'text',text:secret}]}})).toBeUndefined();
  expect(send({type:'result',session_id:'s',subtype:'success',result:'finished',usage:{input_tokens:2,raw:secret}})).not.toContain(secret);
});

it('ACP and DSH SDK publish only user-facing answers, safe tool identity and numeric usage', () => {
  expect(translateUpdate({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:secret}})).toEqual([]);
  expect(toWireLine({kind:'thinking',text:secret})).toBeUndefined();
  const tool = translateUpdate({sessionUpdate:'tool_call',toolCallId:'x',title:'Read',rawInput:{path:secret}});
  expect(JSON.stringify(tool)).not.toContain(secret);
  expect(toWireLine({kind:'tool',toolName:'Read',text:secret})).not.toContain(secret);
  expect(JSON.stringify(translateUpdate({sessionUpdate:'tool_call_update',toolCallId:'x',status:'failed',rawOutput:secret}))).not.toContain(secret);
  expect(translateUpdate({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'answer'}})).toEqual([{kind:'text',text:'answer'}]);
  const state = { pendingUsage: undefined };
  const lines = translateEvent({type:'assistant/message',data:{message:{content:[
    {type:'reasoning',text:secret},{type:'tool-call',name:'read',arguments:secret},
    {type:'text',text:'answer'}]},usage:{input_tokens:2,extra:secret}}},state);
  expect(lines.join('')).toContain('answer'); expect(lines.join('')).toContain('read');
  expect([...lines,...translateEvent({type:'step/end',data:{}},state)].join('')).not.toContain(secret);
});

it('Codex emits a live public delta, reconciles completed snapshots, ignores another thread and private/tool payloads', async () => {
  const input = new PassThrough(), output = new PassThrough(), lines: Array<Record<string, any>> = [];
  const wire = new CodexAppServerWire({input,output,threadParams:{},onLine: line => lines.push(JSON.parse(line))});
  const emit = (method: string, params: unknown) => input.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');
  let turnStarted!:()=>void;
  const started = new Promise<void>(resolve=>{turnStarted=resolve;});
  output.on('data',(data: Buffer)=>{
    for(const line of data.toString().trim().split('\n')){
      const m=JSON.parse(line); if(m.id==null)continue;
      const result=m.method==='thread/start'?{thread:{id:'th'}}:m.method==='turn/start'?{turn:{id:'t'}}:{};
      input.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\n');
      if(m.method==='turn/start')turnStarted();
    }
  });
  const scope={threadId:'th',turnId:'t'}, signal=new AbortController().signal;
  try{
    wire.start(); await wire.initialize(signal); await wire.startThread('.',signal);
    const turn=wire.runTurn('demo',signal); await started;
    emit('item/agentMessage/delta',{...scope,threadId:'wrong',itemId:'x',delta:secret});
    emit('item/reasoning/textDelta',{...scope,itemId:'r',delta:secret});
    emit('item/reasoning/summaryTextDelta',{...scope,threadId:'wrong',itemId:'r',summaryIndex:0,delta:secret});
    emit('item/reasoning/summaryTextDelta',{...scope,itemId:'r',summaryIndex:0,delta:'public summary'});
    emit('item/started',{...scope,item:{id:'cmd1',type:'commandExecution',command:'git status -- '+secret}});
    emit('item/completed',{...scope,item:{id:'cmd1',type:'commandExecution',status:'failed',exitCode:1,durationMs:41,aggregatedOutput:secret}});
    emit('item/agentMessage/delta',{...scope,itemId:'a',delta:'first'});
    await vi.waitFor(()=>expect(lines.some(line=>line.item?.text==='first')).toBe(true));
    expect(lines.some(line=>line.type==='turn.completed')).toBe(false);
    emit('item/completed',{...scope,item:{id:'a',type:'agentMessage',phase:'final_answer',text:'first tail'}});
    emit('item/completed',{...scope,item:{type:'commandExecution',command:secret,aggregatedOutput:secret}});
    emit('item/completed',{...scope,item:{type:'fileChange',changes:[{path:secret}]}});
    emit('item/completed',{...scope,item:{type:'reasoning',summary:[secret]}});
    emit('turn/completed',{threadId:'th',turn:{id:'t',status:'completed',usage:{input_tokens:2,raw:secret}}});
    expect(await turn).toMatchObject({status:'completed',output:'first tail'});
    expect(lines.filter(line=>line.item?.type==='agent_message').map(line=>line.item.text)).toEqual(['first',' tail']);
    expect(lines.filter(l=>l.type==='orchestrator.public_summary').map(l=>l.text)).toEqual(['public summary']);
    expect(lines.filter(l=>l.toolCallId==='cmd1').map(l=>l.toolPhase)).toEqual(['tool_started','tool_failed']);
    expect(lines.filter(l=>l.toolCallId==='cmd1').map(l=>l.toolEvidence)).toEqual([
      { source:'codex', operation:'shell', command:'git status' },
      { source:'codex', operation:'shell', exitCode:1, durationMs:41 },
    ]);
    expect(JSON.stringify(lines)).not.toContain(secret);
  }finally{input.end();output.end();}
});

it('keeps startup deadline and hard-deadline mode; idle-mode quiet is observational and cancellation cleanup stops all notices', () => {
  vi.useFakeTimers();
  try {
    const expire=vi.fn(), status=vi.fn();
    const startup=nativeDeadline({timeoutMs:10,timeoutMode:'idle',onProcessStatus:status},expire);
    vi.advanceTimersByTime(11); expect(expire).toHaveBeenCalledTimes(1); startup.close();
    expire.mockClear();
    const idle=nativeDeadline({timeoutMs:10,timeoutMode:'idle',onProcessStatus:status},expire);
    idle.ready(); vi.advanceTimersByTime(12); expect(status).toHaveBeenCalledWith('cli_quiet');
    idle.observe(); expect(status).toHaveBeenCalledWith('cli_active');
    idle.close(); const count=status.mock.calls.length; vi.advanceTimersByTime(100);
    expect(status).toHaveBeenCalledTimes(count); expect(expire).not.toHaveBeenCalled();
    const hard=nativeDeadline({timeoutMs:10},expire); hard.ready(); hard.observe();
    vi.advanceTimersByTime(11); expect(expire).toHaveBeenCalledOnce(); hard.close();
  }finally{vi.useRealTimers();}
});
it('captures DSH SDK committed per-step provider usage, excluding occupancy and missing totals', async () => {
  const { dshSdkUsageReport } = await import('../src/runners/dsh-sdk.js');
  const event = {
    type: 'assistant/message',
    data: { turn: 2, step: 1, usage: { inputTokens: 9, outputTokens: 4, cacheReadTokens: 50, reasoningTokens: 2 },
      message: { source: { model: 'deepseek-test' } } },
  };
  expect(dshSdkUsageReport(event)).toEqual({ source: 'dsh-sdk', key: 'dsh:2:1', model: 'deepseek-test',
    tokens: { input: 59, output: 4, cacheRead: 50, reasoning: 2 } });
  expect(dshSdkUsageReport({ ...event, data: { ...event.data, usage: { ...event.data.usage, totalTokens: 63 } } })?.tokens.total).toBe(63);
  expect(dshSdkUsageReport({ ...event, type: 'usage_update' })).toBeUndefined();
  expect(dshSdkUsageReport({ ...event, data: { ...event.data, step: undefined } })).toBeUndefined();
});
