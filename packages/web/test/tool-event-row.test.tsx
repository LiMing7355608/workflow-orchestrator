import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CallTranscript } from '../src/components/run/CallTranscript';
import { ConversationProgress } from '../src/components/run/ConversationProgress';
import { EventStream, filterPublicEvents } from '../src/components/run/EventStream';
import { ToolEventRow } from '../src/components/run/ToolEventRow';
import { publicToolRecord } from '../src/components/run/event-display';
import { mergeRunEvents, safeLiveEvent } from '../src/lib/live-run-output';
import type { AgentInterval } from '../src/types/operations';
import type { WorkflowEvent, WorkflowRunDetail } from '../src/types/workflow';

const start: WorkflowEvent = {
  id: 'a', type: 'agent', kind: 'tool', agent: 'CodeBuddy CLI', nodeId: 'n1', callId: 'dispatch-private',
  at: '2026-12-14T11:16:15.213Z', toolPhase: 'tool_started', toolName: 'PowerShell', toolCallId: 'provider-private',
  message: 'Get-Content private-path', toolEvidence: { source: 'codebuddy', operation: 'shell', command: 'Get-Content' },
};
const end: WorkflowEvent = {
  ...start, id: 'b', at: '2026-12-14T11:16:16.452Z', toolPhase: 'tool_failed',
  message: 'private-output', toolEvidence: { source: 'codebuddy', operation: 'shell' },
};
const hidden: WorkflowEvent = { ...start, kind: 'thinking', id: 'c', message: 'private-thinking' };
const summary: WorkflowEvent = { ...start, kind: 'summary', id: 'd', message: '模型公开进展' };

it('supports searching and copying public evidence on a matched PowerShell result without exposing raw details', () => {
  const events = mergeRunEvents([start], [start, end, hidden, summary]);
  const html = renderToStaticMarkup(<EventStream events={events} />);
  for (const value of ['data-event-tools', 'data-tool-event="tool_failed"', 'data-tool-detail', 'data-tool-copy',
    '工具失败：PowerShell', 'CodeBuddy CLI', '指令前缀', 'Get-Content', '事件间隔', '1239 ms', '.452', '模型公开进展']) {
    expect(html).toContain(value);
  }
  expect(html).not.toMatch(/private|工具耗时|退出码/);
  const failed = filterPublicEvents(events, new Map(), 'agent', 'get-content', true, true);
  expect(failed.matched.map(e => e.id)).toEqual(['b']);
  expect(failed.issueCount).toBe(1);
  expect(filterPublicEvents(events, new Map(), 'all', 'private', false).matched).toEqual([]);
  expect(filterPublicEvents(events, new Map(), 'all', '执行命令', false, true).matched.map(e => e.id)).toEqual(['a','b']);
  const copy = publicToolRecord(failed.matched[0]!).copy;
  expect(copy).toContain('指令前缀：Get-Content');
  expect(copy).toContain('事件间隔：1239 ms');
  expect(copy).toContain(end.at);
  expect(copy).not.toMatch(/private|工具耗时|原始输出/);
});

it('does not borrow a start from another call or a duplicate start on later replay', () => {
  const finish = { ...end, toolEvidence: undefined };
  const first = mergeRunEvents([start], [finish]);
  expect(publicToolRecord(first[1]!).hint).toBe('Get-Content');
  const ambiguous = mergeRunEvents(first, [{ ...start, id: 'second' }]);
  const other = mergeRunEvents([{ ...start, callId: 'different' }], [finish]);
  for (const list of [ambiguous, other, [finish]]) {
    const html = renderToStaticMarkup(<ToolEventRow event={list.at(-1)!} />);
    expect(html).toContain('客户端未上报明细');
    expect(html).not.toMatch(/Get-Content|private|data-tool-copy|事件间隔/);
  }
});

it('shows actual DeepSeek ACP result and command in the row and safe copy', () => {
  const event: WorkflowEvent = { ...end, toolName: 'pwsh', toolPhase: 'tool_completed',
    toolEvidence: { source: 'dsh-acp', operation: 'shell', command: 'git status --short', resultSummary: 'working tree clean', exitCode: 0 } };
  const markup = renderToStaticMarkup(<ToolEventRow event={event} />);
  expect(markup).toContain('ACP 工具回执');
  expect(markup).toContain('git status --short');
  expect(publicToolRecord(event).copy).toContain('工具输出：working tree clean');
  expect(markup).not.toMatch(/private-output|provider-private/);
});

it('requires exact fields and source-specific result metadata; zero is a valid reported value', () => {
  const item: WorkflowEvent = { ...end, toolName: 'command_execution', toolPhase: 'tool_completed',
    toolEvidence: { source: 'codex', operation: 'shell', command: 'git status', exitCode: 0, durationMs: 0 } };
  const html = renderToStaticMarkup(<ToolEventRow event={item} />);
  expect(html).toContain('git status');
  expect(html).toContain('工具耗时');
  expect(html).toContain('0 ms');
  expect(publicToolRecord(item).copy).toContain('退出码：0');
  for (const invalid of [
    { ...item, toolPhase: 'tool_started' as const },
    { ...item, toolEvidence: { ...item.toolEvidence!, source: 'qoder' as const } },
    { ...item, toolEvidence: { ...item.toolEvidence!, durationMs: -1, exitCode: 2.5 } },
  ]) expect(publicToolRecord(invalid).copy).not.toMatch(/工具耗时|退出码/);
});

it('never indexes, renders or copies unsafe arguments, hidden text, arbitrary source or name fields', () => {
  const invalid: WorkflowEvent[] = [
    { ...end, toolName: 'private-path/file' }, { ...end, toolName: 'private' },
    { ...end, toolEvidence: { ...end.toolEvidence!, command: 'git status --private' } },
    { ...end, toolEvidence: { ...end.toolEvidence!, operation: 'read', command: 'private' } },
    { ...end, toolEvidence: { ...end.toolEvidence!, source: 'private' as 'codex' } },
  ];
  for (const row of invalid) {
    const normalized = safeLiveEvent(row)!;
    expect(normalized.message).not.toContain('private');
    expect(publicToolRecord(row).copy ?? '').not.toContain('private');
    expect(filterPublicEvents([row], new Map(), 'all', 'private', false).matched).toEqual([]);
    expect(renderToStaticMarkup(<EventStream events={[row]} />)).not.toContain('private');
  }
});

it('uses the same public details in a scoped transcript and the role progress view', () => {
  const events = [start, hidden, summary];
  const call = { id: start.callId, nodeId: 'n1', runId: 'r', agentId: 'workbuddy', agentLabel: start.agent,
    startedAt: start.at, status: 'running', title: '读取项目说明', description: '执行记录' } as AgentInterval;
  const run = { id: 'r', events } as WorkflowRunDetail;
  const group = events.map(e => ({ ...e, nodeId: undefined }));
  for (const html of [
    renderToStaticMarkup(<CallTranscript initial={call} run={run} onShowAll={() => {}} />),
    renderToStaticMarkup(<ConversationProgress events={group} scope="control" />),
  ]) {
    expect(html).toContain('Get-Content');
    expect(html).toContain('模型公开进展');
    expect(html).not.toContain('private');
  }
});
