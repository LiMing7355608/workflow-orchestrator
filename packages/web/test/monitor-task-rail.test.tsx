import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorCoordinator } from '../src/components/monitor/MonitorCoordinator';
import type { MonitorTask } from '../src/components/monitor/monitor-data';
import type { WorkflowRunDetail } from '../src/types/workflow';
import type { AgentInterval } from '../src/types/operations';

const run = { title: '桌面应用设计', nodes: [] } as unknown as WorkflowRunDetail;
const noop = () => undefined;
const task = (index: number, state: MonitorTask['state'], dependencies: string[] = []): MonitorTask => ({
  id: 't' + index, title: '任务 ' + index, state, type: '实现', agentId: 'codex', agentLabel: 'Codex',
  dependencies, statusLabel: state === 'running' ? '运行中' : '待执行',
});

it('groups visible jobs on the rail with the timeline marker as the only incoming connector anchor', () => {
  const tasks = [task(1, 'completed'), task(2, 'pending'), task(3, 'running', ['t1']), task(4, 'pending'), task(5, 'pending'), task(6, 'pending'), task(7, 'pending')];
  const view = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={tasks} calls={[]} coordinationCalls={[]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(view).toContain('子任务顺序（依赖关系以任务标注为准）');
  expect(view.match(/class="monitor-task-rail-dot" data-flow-end="task:[^"]+" aria-hidden="true"/g)).toHaveLength(6);
  expect(view.match(/data-task-state="running"/g)).toHaveLength(1);
  expect(view.match(/data-flow-end=/g)).toHaveLength(6);
  expect(view).toContain('title="依赖 任务 1"');
  expect(view).not.toContain('依赖 任务 2');
  expect(view).toContain('data-flow-end-group="[&quot;task:t7&quot;]"');
  expect(view).not.toContain('data-flow-end="task:t7"');
});

it('rails fallback call records without marking a returned call as running', () => {
  const call: AgentInterval = {
    id: 'check', runId: 'run', runTitle: '桌面应用设计', agentId: 'opencode', agentLabel: 'OpenCode',
    role: 'plan', title: '任务草案交叉核对', description: '', status: 'completed', startedAt: '2026-12-11T00:00:00Z',
  };
  const view = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={[]} calls={[call]} coordinationCalls={[call]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(view).toContain('编排调用记录');
  expect(view).toContain('data-flow-end="call:check"');
  expect(view).toContain('已返回');
  expect(view).not.toContain('data-task-state="running"');
});
