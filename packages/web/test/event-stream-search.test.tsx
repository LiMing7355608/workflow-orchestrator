import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { EventStream, filterPublicEvents } from '../src/components/run/EventStream';
import { compactOutput } from '../src/lib/agent-output';
import type { WorkflowEvent } from '../src/types/workflow';

const nodes = new Map([['n1', { title: '实施内容安全边界', agent: 'CodeBuddy' }]]);
const item = (id: string, data: Partial<WorkflowEvent>): WorkflowEvent => ({
  id, nodeId: 'n1', at: '2026-01-01T00:00:00Z', type: 'agent', message: '', ...data,
});
const events = [
  item('a', { lifecycle: 'node.failed', type: 'system' }),
  item('b', { lifecycle: 'node.interrupted', type: 'stage' }),
  item('c', { kind: 'error', message: '超时', agent: 'OpenCode' }),
  item('d', { kind: 'tool', toolName: 'build', toolPhase: 'tool_failed', message: 'command=private' }),
  item('e', { kind: 'text', message: '处理失败场景' }),
];

it('按当前来源、节点或实际执行者筛异常，不把描述失败的普通消息当成失败', () => {
  expect(filterPublicEvents(events, nodes, 'all', ' 内容安全 ', true).matched.map(e => e.id)).toEqual(['a', 'b', 'c', 'd']);
  expect(filterPublicEvents(events, nodes, 'agent', 'N1', false)).toEqual({ matched: events.slice(2), issueCount: 2 });
  expect(filterPublicEvents(events, nodes, 'agent', 'opencode', true).matched).toEqual([events[2]]);
  expect(filterPublicEvents(events, nodes, 'agent', 'codebuddy', true).matched).toEqual([events[3]]);
  expect(filterPublicEvents(events, nodes, 'agent', '场景', true).matched).toEqual([]);
});

it('工具只匹配公开标签，参数不可检索；会话标识与非公开推理不进入列表', () => {
  expect(filterPublicEvents(events, nodes, 'all', 'BUILD', true).issueCount).toBe(1);
  expect(filterPublicEvents(events, nodes, 'all', 'private', false).matched).toEqual([]);
  const html = renderToStaticMarkup(<EventStream events={[...events, item('f', { kind: 'thinking', message: 'private' }),
    item('g', { kind: 'session', message: 'private' })]} />);
  expect(html).not.toContain('private');
  expect(html).toContain('data-event-search');
  expect(html).toContain('data-event-issues');
  expect(html).toContain('5 条事件');
});

it('能检索跨片段文本，但不同调用的片段不拼接', () => {
  const chunks = ['项目', '基线', '完成'].map((message, i) => item(String(i), { kind: 'text', message, callId: i < 2 ? 'a' : 'b' }));
  const compact = compactOutput(chunks, 'message');
  expect(filterPublicEvents(compact, nodes, 'all', '项目基线', false).matched).toHaveLength(1);
  expect(filterPublicEvents(compact, nodes, 'all', '基线完成', false).matched).toHaveLength(0);
});

it('示例回放仍可检索，不提供实时连接与暂停跟随', () => {
  const html = renderToStaticMarkup(<EventStream events={events} replay />);
  expect(html).toContain('示例回放');
  expect(html).not.toMatch(/暂停跟随|data-event-connection/);
  const hidden = ['thinking', 'session'].map(kind => item(kind, { kind: kind as 'thinking' | 'session', message: 'private' }));
  expect(filterPublicEvents(hidden, nodes, 'all', 'private', false).matched).toEqual([]);
});
