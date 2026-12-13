import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NodeTimeline } from '../src/components/run/NodeTimeline';
import type { WorkflowEvent, WorkflowNode } from '../src/types/workflow';

const node = { id: 'n', title: '实现', agent: '当前执行人', type: 'implement', status: 'completed', attempts: 2 } as WorkflowNode;
function row(index: number, message: string, lifecycle?: WorkflowEvent['lifecycle']): WorkflowEvent {
  return { id: 'e' + index, at: '2026-12-13T10:0' + index + ':00Z', type: 'agent', message, nodeId: node.id,
    ...(lifecycle ? { lifecycle } : { kind: 'text' as const }) };
}
const records = [
  row(0, '实现 开始执行', 'node.started'), row(1, '旧输出'), row(2, '实现 失败：首次超时', 'node.failed'),
  row(3, '实现 开始执行', 'node.started'), row(4, '新输出'), row(5, '实现 完成', 'node.completed'),
];
const render = (events: WorkflowEvent[]) => renderToStaticMarkup(<NodeTimeline runId="r" node={node} events={events}/>);
it('先失败再成功：保留上一段终态、正文顺序，当前产物只显示一次', () => {
  const html = render(records);
  expect(html).toMatch(/开始执行.*旧输出.*首次超时.*开始执行.*新输出.*完成/s);
  expect(html.split('读取中…')).toHaveLength(2);
  expect(html.split('当前执行人')).toHaveLength(2);
});
it('同毫秒保留日志顺序；本地化文案不影响已标注的边界', () => {
  const events = records.map(e => ({ ...e, at: records[0]!.at, message: e.lifecycle === 'node.started' ? 'start' : e.message }));
  expect(render(events)).toMatch(/旧输出.*首次超时.*新输出/s);
});
it('没有开始的旧输出不冒充当前段，正文伪装成边界也不生效', () => {
  const html = render([row(0, '无法配对'), ...records.slice(3, 4), row(4, '实现 失败：只是正文'), records[5]!]);
  expect(html).toMatch(/未归属.*无法配对.*开始执行.*只是正文.*完成/s);
});
it('旧服务无生命周期字段时保持历史起止边界，不猜历史调用 ID', () => {
  expect(render(records.map(({ lifecycle, ...e }) => e))).toMatch(/旧输出.*首次超时.*新输出/s);
});

it('停止后同毫秒继续时，历史静默信号不覆盖当前运行', () => {
  const events: WorkflowEvent[] = [
    records[0]!,
    { ...row(1, '进程在线'), kind: 'status', processPhase: 'cli_quiet' },
    row(2, '被停止：实现（用户暂停）', 'node.interrupted'),
    records[3]!,
  ].map(event => ({ ...event, at: records[0]!.at }));
  const html = renderToStaticMarkup(<NodeTimeline runId="r" node={{ ...node, status: 'running' }} events={events}/>);
  expect(html).toMatch(/用户暂停.*开始执行.*执行中/s);
  expect(html).not.toContain('暂无新输出');
});
it('没有开始边界时不编造开始时间，结束后的同毫秒孤立输出不挤入上一段', () => {
  expect(render([row(0, '孤立输出')])).not.toContain('开始执行');
  expect(render([...records, { ...row(6, '迟到输出'), at: records[5]!.at }])).toMatch(/新输出.*完成.*未归属.*迟到输出/s);
});
