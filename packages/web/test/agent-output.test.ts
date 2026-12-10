import { expect, it } from 'vitest';
import type { WorkflowEvent } from '../src/types/workflow';
import { compactOutput, progressFor, replyFromOutput } from '../src/lib/agent-output';

it('合并旧日志中的流式片段，保留真实换行并去掉重复的最终回复', () => {
  const json = '{\n  "title": "阅读 任务图",\n  "summary": "' + '方案 '.repeat(1200) + '"\n}';
  const pieces = [...json].map((message) => ({ kind: 'text', message, at: '2026-11-26T01:00:00.000Z' }));
  const final = { kind: 'result', message: json, at: '2026-11-26T01:00:01.000Z' };
  expect(compactOutput([...pieces, final], 'message')).toEqual([final]);
  expect(replyFromOutput(pieces)).toBe(json);
});

it('按角色隔离公开进度，不回显内部推理和工具参数；总控不混入节点输出', () => {
  const make = (id: string, kind: WorkflowEvent['kind'], nodeId?: string): WorkflowEvent =>
    ({id, kind, nodeId, at: id, type: 'agent', message: '原始数据', toolName: 'read_file'});
  const events = [make('1','status'),make('2','thinking','role-product-1'),make('3','tool','role-product-1'),
    make('4','tool','role-review-2'),make('5','status','task1')];
  expect(progressFor(events,'product')).toEqual([{id:'3', at:'3', label:'调用工具：read_file'}]);
  expect(progressFor(events,'control').map(e => e.id)).toEqual(['1']);
  expect(progressFor(events,'engineering')).toEqual([]);
});

it('保持工具事件和其他 Agent 消息各自的边界', () => {
  const output = [
    { kind: 'text', agent: 'a', text: '前', at: 'a' },
    { kind: 'tool', agent: 'a', text: '读取文件', at: 'b' },
    { kind: 'text', agent: 'a', text: '后', at: 'c' },
    { kind: 'text', agent: 'b', text: '独立', at: 'd' },
  ];
  expect(compactOutput(output, 'text')).toEqual(output);
});
