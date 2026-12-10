import { expect, it } from 'vitest';
import { buildAgents, buildTasks, deliveryNodes, summarizeMonitorFlow } from '../src/components/monitor/monitor-data';
import type { AgentInterval, PlanDraftView } from '../src/types/operations';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const run: WorkflowRunDetail = {
  id: 'shipping', title: '预约助手', summary: '交付预约助手', goal: '保存预约',
  specVersion: 'v1.0', status: 'running', stage: 'execute', progress: 0, nodeCount: 0,
  updatedAt: '2026-12-07T09:33:10.000Z',
  nodes: [], edges: [], events: [], conversation: [], nodeConversations: {},
};

const task: WorkflowNode = {
  id: 'deliver', title: '生成预约文件', type: 'implement', status: 'failed', description: '生成本地文件',
  agent: 'OpenCode', agentId: 'opencode', dependsOn: [], files: [], attempts: 1,
};

it('总览定位人工审批，并且只标识真正落盘的集成交付', () => {
  const waiting: WorkflowNode = { ...task, id: 'approval', type: 'approval', status: 'waiting_approval' };
  const merge: WorkflowNode = { ...task, id: 'merge', type: 'route', action: 'merge', status: 'completed' };
  const current = { ...run, nodes: [task, waiting, merge] };
  expect(summarizeMonitorFlow(current)).toMatchObject({ total: 3, done: 1, running: 0, blocked: waiting, delivery: undefined });
  const delivery = { revision: 'r1', files: [{ path: 'index.html', bytes: 10 }], fileCount: 1, removed: [] };
  expect(summarizeMonitorFlow({ ...run, nodes: [{ ...merge, delivery }] }).delivery?.id).toBe('merge');
});

it('以节点失败为准，即使其模型调用已返回', () => {
  const call: AgentInterval = {
    id: 'call', runId: run.id, runTitle: run.title, nodeId: task.id, role: 'implement',
    agentId: 'opencode', agentLabel: 'OpenCode', title: task.title, description: task.description,
    startedAt: '2026-12-07T09:33:00.000Z', finishedAt: '2026-12-07T09:33:03.000Z', status: 'completed',
  };
  const agents = buildAgents(buildTasks({ ...run, nodes: [task] }), [call]);
  expect(agents[0]).toMatchObject({ state: 'failed', currentCall: { status: 'completed' } });
});

it('只显示当前修订的草案，按真实依赖标注等待', () => {
  const plan: PlanDraftView = {
    revision: 'first', attempts: 1,
    dag: { title: run.title, summary: run.summary, nodes: [{ ...task, title: '草案中的文件' }] },
    verification: { agentId: 'codex', status: 'manual', summary: '', findings: [] },
  };
  expect(buildTasks({ ...run, planDraft: { revision: 'latest', at: run.updatedAt } }, plan)).toEqual([]);
  const dependent: WorkflowNode = { ...task, id: 'audit', status: 'pending', dependsOn: [task.id] };
  expect(buildTasks({ ...run, nodes: [task, dependent] })[1]).toMatchObject({ state: 'waiting', statusLabel: '等待依赖' });
});

it('产物列表只使用实际保存的文件清单，区分节点文件和集成交付', () => {
  const delivery = { revision: 'test', files: [{ path: 'src/file.md', bytes: 42 }], fileCount: 1, removed: [] };
  const planned: WorkflowNode = { ...task, deliverables: [{ path: 'proposed.md' }] };
  expect(deliveryNodes([planned])).toEqual({ integrated: undefined, tasks: [] });
  const saved: WorkflowNode = { ...task, status: 'completed', delivery };
  const merge: WorkflowNode = { ...saved, id: 'merge', type: 'route', action: 'merge' };
  expect(deliveryNodes([saved, merge])).toEqual({ integrated: merge, tasks: [saved] });
});
