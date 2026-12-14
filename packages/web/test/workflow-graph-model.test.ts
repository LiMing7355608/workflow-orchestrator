import { expect, it } from 'vitest';
import type { WorkflowNode } from '../src/types/workflow';
import { canvasActivityLabel, canvasTargets, nextCanvasTarget, dependencyState, layoutTopology, topologyKey } from '../src/components/run/workflow-graph-model';

it('highlights only a real handoff into a running node', () => {
  expect(dependencyState('completed', 'running')).toBe('running');
  for (const status of ['pending', 'running', 'ready', 'retry'] as const) {
    expect(dependencyState(status, 'running')).toBe('pending');
  }
});
it('distinguishes blocked, stopped, retry and approval from a live handoff', () => {
  expect(dependencyState('failed', 'pending')).toBe('failed');
  expect(dependencyState('interrupted', 'ready')).toBe('interrupted');
  expect(dependencyState('completed', 'interrupted')).toBe('interrupted');
  expect(dependencyState('completed', 'waiting_approval')).toBe('waiting');
  expect(dependencyState('completed', 'retry')).toBe('retry');
  expect(dependencyState(undefined, undefined)).toBe('pending');
});
it('retains geometry across status snapshots but detects a new dependency', () => {
  const nodes = [{ id: 'a|b', status: 'ready' }, { id: ':c', status: 'pending' }];
  const edges = [{ source: 'a|b', target: ':c' }];
  const key = topologyKey(nodes, edges);
  expect(topologyKey(nodes.map(n => ({ ...n, status: 'completed' })), [...edges])).toBe(key);
  expect(topologyKey(nodes, [])).not.toBe(key);
  const layout = layoutTopology(key, { nodeHeight: 90, verticalGap: 10 });
  expect(layout.get(':c')?.y).toBe(100);
});

it('does not mark a satisfied edge of a join as unexecuted or prematurely executing', () => {
  // A,B -> review: A finished first, then B finishes, then scheduler starts review.
  expect([dependencyState('completed','pending'), dependencyState('running','pending')]).toEqual(['satisfied','pending']);
  expect(dependencyState('completed','ready')).toBe('ready');
  expect(dependencyState('completed','running')).toBe('running');
  expect(dependencyState('completed','completed')).toBe('passed');
  expect(dependencyState('completed',undefined)).toBe('pending');
});

import { prerequisitesFor } from '../src/components/run/workflow-graph-model';
it('deduplicates prerequisites and never infers readiness from partial or missing parents', () => {
  const states = new Map([['a', {status: 'completed' as const}], ['b', {status: 'failed' as const}]]);
  expect(prerequisitesFor('x', ['a','missing'], [{source:'a',target:'x'},{source:'b',target:'x'}], states))
    .toEqual({total:3, met:1, stopped:1, unknown:1});
  expect(prerequisitesFor('start', [], [], states)).toEqual({total:0, met:0, stopped:0, unknown:0});
});
it('cycles pending approvals from another branch and skips resolved nodes', () => {
  const approvals = [{ id: 'review1' }, { id: 'review2' }];
  expect(nextCanvasTarget(approvals, 'running')?.id).toBe('review1');
  expect(nextCanvasTarget(approvals, 'review1')?.id).toBe('review2');
  expect(nextCanvasTarget(approvals, 'review2')?.id).toBe('review1');
  expect(nextCanvasTarget(approvals.slice(1), 'review1')?.id).toBe('review2');
  expect(nextCanvasTarget([], 'review2')).toBeUndefined();
});

it('reports both parallel activities without masking a paused or failed run', () => {
  expect(canvasActivityLabel('running', 1, 2)).toBe('1 个执行中 · 2 个待审批');
  expect(canvasActivityLabel('running', 1, 0)).toBe('1 个执行中');
  expect(canvasActivityLabel('running', 0, 1)).toBe('1 个待审批');
  expect(canvasActivityLabel('paused', 1, 1)).toBe('运行已暂停 · 1 个待审批');
  expect(canvasActivityLabel('failed', 0, 1)).toBe('运行失败 · 1 个待审批');
  expect(canvasActivityLabel('completed', 0, 0)).toBe('');
});

it('uses the same display state for locating every parallel card and for prerequisite counts', () => {
  const statuses = ['running', 'waiting_approval', 'failed', 'pending', 'ready', 'completed', 'failed'] as const;
  const tasks = statuses.map((status, i) => ({ id: 't' + i, status, interruptedAt: i >= 3 ? '2026-12-10' : undefined } as WorkflowNode));
  const targets = canvasTargets(tasks);
  expect(targets.running.map(n => n.id)).toEqual(['t0']);
  expect(targets.waiting_approval.map(n => n.id)).toEqual(['t1']);
  expect(targets.interrupted.map(n => n.id)).toEqual(['t3', 't4']);
  expect(nextCanvasTarget(targets.failed, 't2')?.id).toBe('t6');
  expect(nextCanvasTarget(targets.failed, 't6')?.id).toBe('t2');
  expect(prerequisitesFor('downstream', ['t3', 't4', 't5'], [], new Map(tasks.map(task => [task.id, task]))))
    .toEqual({ total: 3, met: 1, stopped: 2, unknown: 0 });
});
