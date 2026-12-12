import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorCoordinator, latestRunningIndex } from '../src/components/monitor/MonitorCoordinator';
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
  expect(view.match(/class="monitor-task-rail-dot" data-flow-end="task:[^"]+" aria-hidden="true"/g)).toHaveLength(7);
  expect(view.match(/data-task-state="running"/g)).toHaveLength(1);
  expect(view.match(/data-flow-end=/g)).toHaveLength(7);
  expect(view).toContain('title="依赖 任务 1"');
  expect(view).not.toContain('依赖 任务 2');
  expect(view).not.toContain('data-flow-end-group=');
  expect(view).toContain('data-flow-end="task:t7"');
  expect(view).not.toContain('<i ');
  expect(view).toContain('<span class="monitor-status" data-state="running">运行中</span>');
  expect(view).toContain('任务 3 · 运行中');
});

it('keeps all 90 tasks reachable in DAG order without expanding and follows the newest running row only', () => {
  const tasks = Array.from({ length: 90 }, (_, i) => task(i + 1, 'pending'));
  const timed = (n: number, seconds: number): MonitorTask => ({
    ...task(n, 'running'), node: { startedAt: new Date(seconds * 1000).toISOString() } as MonitorTask['node'],
  });
  tasks[1] = timed(2, 1);
  tasks[82] = timed(83, 2);
  tasks[83] = timed(84, 2);
  tasks[88] = { ...timed(89, 3), state: 'waiting', statusLabel: '等待模型名额' };
  tasks[89] = { ...task(90, 'waiting'), statusLabel: '等待依赖' };
  expect(latestRunningIndex(tasks)).toBe(82);
  const html = renderToStaticMarkup(<MonitorCoordinator run={run} tasks={tasks} calls={[]} coordinationCalls={[]}
    onTask={noop} onCall={noop} onDelivery={noop} />);
  expect(html).toContain('data-following="true"');
  expect(html).not.toContain('显示更多任务');
  expect([...html.matchAll(/data-flow-row="task:([^"]+)"/g)].map(match => match[1])).toEqual(tasks.map(t => t.id));
  expect(html.match(/data-task-state="running"/g)).toHaveLength(3);
  expect(html.match(/data-task-state="waiting"/g)).toHaveLength(2);
  tasks[82] = task(83, 'completed');
  expect(latestRunningIndex(tasks)).toBe(83);
  expect(latestRunningIndex(tasks.slice(85))).toBe(-1);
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
