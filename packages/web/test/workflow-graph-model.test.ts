import { expect, it } from 'vitest';
import { dependencyState, layoutTopology, topologyKey } from '../src/components/run/workflow-graph-model';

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