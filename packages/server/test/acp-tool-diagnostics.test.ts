import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { AcpRunner } from '../src/runners/acp.js';
import { resolveExecutable } from '../src/probe.js';
vi.mock('../src/probe.js', () => ({ resolveExecutable: vi.fn() }));
import { createParser, publicToolFields, type AgentEvent } from '@orchestrator/core';
import { toWireLine, translateUpdate } from '../src/runners/acp.js';

const id = 'call-test';
const secret = 'PRIVATE_TOKEN_SENTINEL';
function persisted(event: AgentEvent, agent = 'dsh-acp') {
  const wire = toWireLine(event)!;
  const parsed = createParser('dsh-json', true).push(wire + '\n');
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).not.toHaveProperty('publicText');
  return publicToolFields(parsed[0]!, agent, 'host-call');
}

it('识别 DeepSeek 常见的通用工具标题；工具身份、指令、选项穿透到公开回执', () => {
  const [start] = translateUpdate({ sessionUpdate: 'tool_call', title: 'Tool call', toolCallId: id,
    status: 'pending', kind: 'other', rawInput: { description: 'command=Get-ChildItem -Force -File' } });
  expect(persisted(start!)).toEqual({ toolName: '执行命令', toolCallId: id, toolPhase: 'tool_started',
    toolEvidence: { source: 'dsh-acp', operation: 'shell', command: 'Get-ChildItem -Force -File' } });
  expect(persisted(start!, 'arbitrary-cli')).not.toHaveProperty('toolEvidence');
});

it('从官方 ACP rawInput + 稀疏完成更新中保留实际工具和测试结果，不把 stdout 当模型回答', () => {
  const [start] = translateUpdate({ sessionUpdate: 'tool_call', toolCallId: id, title: 'pwsh',
    kind: 'other', rawInput: { command: 'pnpm test --run' } });
  expect(start?.toolName).toBe('pwsh');
  const [end] = translateUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed',
    rawOutput: { exitCode: 0, durationMs: 250, stderr: secret },
    content: [{ type: 'content', content: { type: 'text', text: secret + '\n Tests   3 passed | 1 skipped (4)\n' } }] },
    { name: start!.toolName, command: start!.toolEvidence?.command });
  expect(persisted(end!)).toMatchObject({ toolName: 'pwsh', toolPhase: 'tool_completed', toolCallId: id,
    toolEvidence: { command: 'pnpm test --run', resultSummary: 'Tests: 3 passed, 1 skipped', exitCode: 0, durationMs: 250 } });
  expect(toWireLine(end!)).not.toContain(secret);
});

it('常见终端输出可以逐项核对：保留变更统计、统计已识别的模式列，但不公开文件名', () => {
  function summary(text: string, command: string) {
    const [end] = translateUpdate({sessionUpdate:'tool_call_update',toolCallId:id,status:'completed',
      content:[{type:'content',content:{type:'text',text}}]}, {name:'pwsh',command});
    return persisted(end!).toolEvidence?.resultSummary;
  }
  expect(summary('private-file\n 2 files changed, 3 insertions(+), 1 deletion(-)', 'git diff')).toBe('2 files changed, 3 insertions(+), 1 deletion(-)');
  expect(summary('d----  2026/01/01 confidential-directory\n-a---  2026/01/01 secret.txt', 'Get-ChildItem')).toBe('已识别：1 个目录，1 个文件');
});

it('失败时记录工具回执和可操作的错误，拒绝随意公开路径、回答、终端或私有思考', () => {
  const [receipt, error] = translateUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed',
    rawOutput: { message: 'Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(' + secret + ')' } },
    { name: '执行命令', command: 'git status' });
  expect(error).toEqual({ kind: 'error', text: '执行命令失败 · Windows 沙箱无法设置工作树访问权限（Win32 5）。' });
  expect(persisted(receipt!)).toMatchObject({ toolPhase: 'tool_failed', toolEvidence: { command: 'git status' } });
  expect(translateUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed' },
    { name: '执行命令', denied: true })[1]?.text).toContain('权限申请已拒绝');
  expect(translateUpdate({ sessionUpdate: 'tool_call', title: 'pwsh', rawInput: { command: secret },
    kind: 'think', toolCallId: id })).toEqual([]);
  expect(translateUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed',
    rawOutput: { stdout: secret } }, { hidden: true })).toEqual([]);
});

it('未确认或未知内容不冒充命令/结果；已公开的结构字段也严格二次校验', () => {
  const [start] = translateUpdate({ sessionUpdate: 'tool_call', toolCallId: id, title: 'bash',
    rawInput: { command: 'git status --' + secret, user: secret } });
  expect(persisted(start!).toolEvidence?.command).toBe('git status');
  const [finish] = translateUpdate({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed',
    rawOutput: { stdout: secret, stderr: secret, exitCode: secret }, content: [{type:'diff', path: secret, newText: secret}] },
    { name: 'bash' });
  expect(persisted(finish!).toolEvidence?.resultSummary).toBe('收到文本输出（正文未公开）');
  expect(JSON.stringify(persisted(finish!))).not.toContain(secret);
  const forged = { ...finish!, toolEvidence: { source: 'dsh-acp' as const, operation: 'shell' as const,
    command: 'bash --' + secret, resultSummary: secret } };
  expect(toWireLine(forged)).not.toContain(secret);
});

it('真实子进程回放：交错工具按 ID 合并，延迟回执不丢；不汇入最终回答', async () => {
  const peer = String.raw`
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
const update = v => send({ method: 'session/update', params: { sessionId: 'fixture', update: v } });
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') send({ id, result:{protocolVersion:params.protocolVersion,agentCapabilities:{}} });
  if (method === 'session/new') send({ id, result:{sessionId:'fixture'} });
  if (method === 'session/prompt') {
    update({sessionUpdate:'tool_call',toolCallId:'a',title:'pwsh',kind:'other',status:'in_progress',rawInput:{command:'git status --short'}});
    update({sessionUpdate:'tool_call',toolCallId:'b',title:'read',kind:'other',status:'in_progress',rawInput:{path:'PRIVATE_PATH'}});
    update({sessionUpdate:'tool_call_update',toolCallId:'a',status:'in_progress',content:[{type:'content',content:{type:'text',text:'nothing to commit, working tree clean'}}]});
    update({sessionUpdate:'tool_call_update',toolCallId:'b',status:'completed',content:[{type:'content',content:{type:'text',text:'PRIVATE_FILE_BODY'}}]});
    update({sessionUpdate:'tool_call_update',toolCallId:'a',status:'completed'});
    send({method:'session/update',params:{sessionId:'other-session',update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'PRIVATE_THOUGHT'}}}});
    for (let i=0;i<4;i++) update({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'PRIVATE_THOUGHT'}});
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Delivered.'}});
    send({id,result:{stopReason:'end_turn'}});
  }
});
`;
  vi.mocked(resolveExecutable).mockResolvedValue({ command: process.execPath, prefixArgs: ['-e', peer, '--'], path: process.execPath });
  const parser = createParser('dsh-json', true), events: AgentEvent[] = [];
  const statuses: string[] = [];
  const result = await new AcpRunner().run({ observeTurnActivity: true, onProcessStatus: phase => statuses.push(phase), runId: 'offline', nodeId: 'tool-frame', agentId: 'dsh-acp', bin: 'dsh',
    cwd: tmpdir(), timeoutMs: 4500, argv: ['dsh', '--profile', 'acp'], stdin: 'test', policy: 'default' },
    chunk => { events.push(...parser.push(chunk)); });
  expect(result.ok, result.error).toBe(true);
  expect(result.output).toBe('Delivered.');
  expect(statuses.filter(phase => phase === 'cli_working')).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain('PRIVATE_THOUGHT');
  const done = events.filter(e => e.toolPhase === 'tool_completed');
  expect(done.map(e => [e.toolCallId, e.toolName, e.toolEvidence?.command, e.toolEvidence?.resultSummary])).toEqual([
    ['b', 'read', undefined, '收到文本输出（正文未公开）'], ['a', 'pwsh', 'git status --short', 'working tree clean'],
  ]);
  expect(JSON.stringify(events)).not.toMatch(/PRIVATE_FILE_BODY|PRIVATE_PATH/);
}, 10000);
