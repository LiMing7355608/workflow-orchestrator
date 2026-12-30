import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import { MonitorTimeline } from '../src/components/monitor/MonitorTimeline';
import { buildTasks, buildAgents } from '../src/components/monitor/monitor-data';
import { WorkflowNodeCard } from '../src/components/run/WorkflowNodeCard';
import { nodeModel } from '../src/lib/node-model';
import type { WorkflowRunDetail, WorkflowNode } from '../src/types/workflow';
import type { AgentInterval } from '../src/types/operations';

vi.mock('@xyflow/react', () => ({ Handle: () => null, Position: { Top: 'top', Bottom: 'bottom' } }));

const entry = { agentId: 'codex', model: 'first', reasoning: 'medium' };
const grants = {
  implement: [entry, { ...entry, reasoning: 'high' }, { agentId: 'codex', model: 'second' }, { ...entry, agentId: 'workbuddy' }],
  review: [entry],
};
const nodes = ['I1','I2','I3','I4','R1'].map((modelSlot): WorkflowNode => ({
  modelSlot, type: modelSlot === 'R1' ? 'review' : 'implement', id: modelSlot, title: '任务' + modelSlot,
  agentId: modelSlot === 'I4' ? 'workbuddy' : 'codex', agent: modelSlot === 'I4' ? 'CodeBuddy' : 'Codex',
  status: 'pending', files: [], description: '', dependsOn: [], attempts: 0,
}));
const run = { nodes, modelGrants: grants } as WorkflowRunDetail;
const noop = () => {};
const calls = nodes.slice(0, 2).map((node, i): AgentInterval => ({
  id: node.id, title: node.title, nodeId: node.id, agentId: 'codex', agentLabel: 'Codex', model: 'first',
  reasoning: { mode: 'fixed', level: i ? 'high' : 'medium', label: i ? '高' : '中' },
  startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:01Z', status: 'completed',
  runId: 'r', runTitle: 'r', role: 'implement', description: '',
}));

it('groups waiting tasks by CLI, model and depth, sharing matching review and implementation slots', () => {
  const agents = buildAgents(buildTasks(run), []);
  expect(agents.map(a => a.tasks.map(t => t.id)).sort()).toEqual([['I1','R1'], ['I2'], ['I3'], ['I4']]);
  const html = renderToStaticMarkup(<MonitorAgents agents={agents} coordinationCalls={[]} now={0}
    onTask={noop} onCall={noop} onOpen={noop} />);
  expect(html.match(/monitor-cli-heading/g)).toHaveLength(2);
  expect(html.match(/data-agent-port=/g)).toHaveLength(4);
  expect(html).toContain('I1 / R1');
  expect(html).toContain('思考 客户端默认');
});

it('shows one foldable task list and keeps tasks beyond the four-row viewport reachable', () => {
  const many = Array.from({length: 9}, (_, i) => ({...nodes[0]!, id: 'long-' + i, title: '单代理任务 ' + i}));
  const agents = buildAgents(buildTasks({...run, nodes: [...many, nodes[1]!]}), []);
  const html = renderToStaticMarkup(<MonitorAgents agents={agents} coordinationCalls={[]} now={0}
    onTask={noop} onCall={noop} onOpen={noop} />);
  expect(html.match(/class="monitor-agent-disclosure" open=""/g)).toHaveLength(2);
  expect(html.match(/滚动查看/g)).toHaveLength(1);
  expect(html).toContain('折叠全部任务');
  expect(html).toContain('data-flow-row="task:long-8"');
  expect(html.match(/tabindex="0"/g)).toHaveLength(2); // fleet and long inner list
  expect(html).toContain('data-agent-fleet=""');
});

it('isolates timeline calls and node failure markers by depth', () => {
  const failed = { ...nodes[1]!, status: 'failed' as const, finishedAt: '2026-01-01T00:00:02Z' };
  const agents = buildAgents(buildTasks(run), calls);
  const lane = (id: string) => renderToStaticMarkup(<MonitorTimeline agents={agents} nodes={[failed]}
    now={Date.parse(failed.finishedAt)} onCall={noop} focusAgent={id} />);
  const high = lane(agents.find(a => a.reasoning?.level === 'high')!.id);
  expect(high).toContain('思考 高');
  expect(high).toContain('任务I2');
  expect(high).not.toContain('任务I1');
  expect(high).toContain('data-state="failed"');
  expect(lane(agents.find(a => a.reasoning?.level === 'medium' && a.agentId === 'codex')!.id)).not.toContain('任务I2');
});

it.each([[false,false], [true,false], [true,true]])('shows the selected slot on graph cards (compact %s, expanded %s)', (compact, expanded) => {
  const data = { node: nodes[1]!, grants, compact, expanded, onToggle: noop, onInspect: noop };
  const html = renderToStaticMarkup(<WorkflowNodeCard {...({ data } as React.ComponentProps<typeof WorkflowNodeCard>)} />);
  expect(html).toContain('>I2<');
  expect(html).toContain('>first<');
  expect(html).toContain('思考 高');
});

it('prefers the recorded worker depth and rejects mismatched slots and human nodes', () => {
  const executionModel = { model: 'first', reasoning: { mode: 'raised' as const, level: 'high', label: '高' } };
  expect(nodeModel({ ...nodes[0]!, executionModel }, grants)).toEqual(executionModel);
  expect(nodeModel({ ...nodes[0]!, agentId: 'other' }, grants).model).toBeUndefined();
  expect(nodeModel({ ...nodes[0]!, type: 'approval' }, grants)).toEqual({});
});

it('retains all model cards and shows the current job even before opening its task list', () => {
  const a = { ...nodes[0]!, id: 'older', status: 'running' as const, startedAt: '2026-01-01T00:00:00Z' };
  const b = { ...a, id: 'newest', title: '生成桌面预览', startedAt: '2026-01-01T00:00:02Z' };
  const c = { ...a, id: 'parallel', modelSlot: 'I2', title: '校验交付清单' };
  const agents = buildAgents(buildTasks({ ...run, nodes: [a, b, c, ...nodes.slice(2)] }), []);
  const html = renderToStaticMarkup(<MonitorAgents agents={agents} coordinationCalls={[]} now={0}
    onTask={noop} onCall={noop} onOpen={noop} />);
  expect(html.match(/data-agent-port=/g)).toHaveLength(4);
  expect(html.match(/class="monitor-agent-disclosure" open=""/g)).toHaveLength(2);
  expect(html.match(/data-current-task=/g)).toHaveLength(2);
  expect(html).toContain('data-task-context="active"');
  expect(html).not.toMatch(/<b>(当前|最近|选中)<\/b>/);
  expect(html).toContain('class="monitor-current-task-title"');
  expect(html).toContain('data-current-task="task:newest"');
  expect(html).toContain('data-current-task="task:parallel"');
  expect(html).not.toContain('data-current-task="task:older"');
  expect(html).toContain('2 项并行');
  expect(html).toContain('展开子任务');
  expect(html).toContain('收起子任务');
  expect(html.indexOf('data-current-task="task:newest"')).toBeLessThan(html.indexOf('monitor-agent-disclosure'));
  expect(html.match(/data-agent-current="true"/g)).toHaveLength(2);
});

it('does not collapse provider-qualified model IDs to indistinguishable suffixes', () => {
  const tasks = buildTasks(run).slice(0, 2).map((task, index) => ({
    ...task, model: JSON.stringify(['provider-' + index, 'reasoner']), reasoning: undefined,
  }));
  const html = renderToStaticMarkup(<MonitorAgents agents={buildAgents(tasks, [])} coordinationCalls={[]} now={0}
    onTask={noop} onCall={noop} onOpen={noop} />);
  expect(html).toContain('>provider-0 / reasoner</strong>');
  expect(html).toContain('>provider-1 / reasoner</strong>');
  expect(html).not.toContain('data-current-task=');
});
