import type { NodeStatus, WorkflowEdge, WorkflowNode } from '../../types/workflow';
import { layoutDag, type DagLayoutOptions } from '../../lib/dag-layout';

export type DependencyState = 'satisfied' | 'ready' | 'running' | 'passed' | 'waiting' | 'failed' | 'pending' | 'interrupted' | 'retry';

export function dependencyState(source?: NodeStatus, target?: NodeStatus): DependencyState {
  if (source === 'failed') return 'failed';
  if (source === 'interrupted') return 'interrupted';
  if (source !== 'completed') return 'pending';
  if (target === 'pending') return 'satisfied';
  if (target === 'ready') return 'ready';
  if (target === 'waiting_approval') return 'waiting';
  if (target === 'completed') return 'passed';
  if (target === 'failed' || target === 'running' || target === 'retry' || target === 'interrupted') return target;
  return 'pending';
}

// Order affects placement; titles, timestamps, status and selection do not.
export function topologyKey(nodes: ReadonlyArray<Pick<WorkflowNode, 'id'>>, edges: ReadonlyArray<Pick<WorkflowEdge, 'source' | 'target'>>) {
  return JSON.stringify([nodes.map(({ id }) => id), edges.map(({ source, target }) => [source, target])]);
}

export function layoutTopology(key: string, options: DagLayoutOptions) {
  const [ids, links] = JSON.parse(key) as [string[], Array<[string, string]>];
  return layoutDag(ids.map((id) => ({ id })), links.map(([source, target]) => ({ source, target })), options);
}

export const edgeMeta: Record<DependencyState, { color: string; label: string }> = {
  satisfied: { color: '#54816e', label: '此前置已满足，下游尚未就绪' },
  ready: { color: '#36718c', label: '下游依赖已齐，等待调度' },
  pending: { color: '#adb6c3', label: '依赖尚未执行' },
  running: { color: '#2563eb', label: '下游执行中' },
  passed: { color: '#599079', label: '依赖链已完成' },
  waiting: { color: '#b26b14', label: '下游待审批' },
  failed: { color: '#ba4750', label: '链路有失败节点' },
  interrupted: { color: '#687885', label: '链路已中断' },
  retry: { color: '#9d641f', label: '下游待重试' },
};

// Display the incoming prerequisites, not an inferred scheduler state.
export function prerequisitesFor(id: string, declared: readonly string[], edges: ReadonlyArray<Pick<WorkflowEdge, 'source' | 'target'>>, nodes: ReadonlyMap<string, Pick<WorkflowNode, 'status'>>) {
  const ids = new Set([...declared, ...edges.filter(edge => edge.target === id).map(edge => edge.source)]);
  let met = 0, stopped = 0, unknown = 0;
  for (const key of ids) {
    const upstream = nodes.get(key);
    if (!upstream) unknown++;
    else if (upstream.status === 'completed') met++;
    else if (upstream.status === 'failed' || upstream.status === 'interrupted') stopped++;
  }
  return { total: ids.size, met, stopped, unknown };
}