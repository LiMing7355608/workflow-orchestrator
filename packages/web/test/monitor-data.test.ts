import { buildRunPhases } from '../src/components/monitor/run-phases';
import { expect, it } from 'vitest';
import { buildAgents, buildTasks, callState, indexExecutionCalls, monitorCalls, deliveryNodes, summarizeMonitorFlow } from '../src/components/monitor/monitor-data';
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

it('分别展示实现、审查所依据的提交、人工审批和真实交付', () => {
  const impl: WorkflowNode = { ...task, status: 'completed', publishedCommit: 'new' };
  const review: WorkflowNode = { ...task, id: 'review', type: 'review', status: 'completed',
    verifiedInputs: [{ nodeId: impl.id, commit: 'old' }] };
  const approval: WorkflowNode = { ...task, id: 'approval', type: 'approval', status: 'waiting_approval' };
  const merge: WorkflowNode = { ...task, id: 'merge', type: 'route', action: 'merge', status: 'completed' };
  expect(buildRunPhases({ ...run, nodes: [impl, review, approval, merge] })).toMatchObject([
    { state: 'done' }, { state: 'done', status: '1 / 1 个实现已完成' },
    { state: 'attention', status: '提交已变更 · 待复核', nodeId: 'review' }, { state: 'queued', status: '成品尚未落盘' },
  ]);
  const saved = { ...merge, delivery: { revision: 'r1', files: [], fileCount: 3, removed: [] } };
  const current = { ...review, verifiedInputs: [{ nodeId: impl.id, commit: 'new' }] };
  expect(buildRunPhases({ ...run, nodes: [impl, current, approval, saved] }).slice(2)).toMatchObject([
    { state: 'attention', status: '等待人工审批' }, { state: 'done', status: '成品已落盘' },
  ]);
});

it('从派发决策区分等空位、等写入与控制节点，不覆盖失败事实', () => {
  const tasks = buildTasks({ ...run,
    nodes: ['a','b','c','d'].map(id => ({ ...task, id, status: id === 'd' ? 'failed' : 'ready' })),
    dispatchQueue: { limit:1, occupied:['busy'], eligible:[], waiting:[
      { id:'a', reason:'capacity' }, { id:'b', reason:'write', scope:'src', blocker:'busy' },
      { id:'c', reason:'boundary' }, { id:'d', reason:'capacity' },
    ] },
  });
  expect(tasks.map(t => t.statusLabel)).toEqual(['等待空位','等待写入范围','等待本批结束','失败']);
  expect(tasks.map(t => t.state)).toEqual(['waiting','waiting','waiting','failed']);
});

it('displays a reserved node waiting for a model without masking terminal results',()=>{
 const tasks=buildTasks({...run,nodes:[{...task,id:'a',status:'running'},{...task,id:'b',status:'failed'}]},null,new Set(['a','b']));
 expect(tasks[0]).toMatchObject({state:'waiting',statusLabel:'等待模型名额'});
 expect(tasks[1]?.state).toBe('failed');
});

it('binds waiting to the matching live task without counting queued time as model execution', () => {
  const ticket = {runId:run.id,nodeId:task.id,agentId:task.agentId!,model:'test',reason:'total' as const,queuedAt:run.updatedAt};
  const live: AgentInterval = {id:'live',role:'implement',agentId:task.agentId!,agentLabel:task.agent!,runId:run.id,runTitle:run.title,
    nodeId:task.id,title:task.title,description:task.description,startedAt:run.updatedAt,status:'running'};
  const list = [live,{...live,status:'completed' as const},{...live,agentId:'other'},{...live,nodeId:'other'},{...live,runId:'other'}, {...live,role:'dialogue' as const},{...live,role:'check' as const}];
  const calls=monitorCalls(run.id,list,[ticket]);
  expect(calls.map(callState)).toEqual(['waiting','completed','running','running','running','running','running']);
  expect(live.queue).toBeUndefined();
  expect(calls[5]).toBe(list[5]);
  expect(calls[6]).toBe(list[6]);
  const tasks=buildTasks({...run,nodes:[{...task,status:'running'}]},null,new Map([[task.id,'total']]));
  expect(tasks[0]).toMatchObject({state:'waiting',statusLabel:'等待全局名额'});
  expect(buildAgents(tasks,calls.slice(0,2))[0]).toMatchObject({state:'waiting',stageLabel:'等待全局名额'});
  expect(buildAgents([],calls.slice(0,1))[0]).toMatchObject({state:'waiting',stageLabel:'等待全局名额'});
  expect(buildAgents(tasks,[...calls.slice(0,1),calls[3]!])[0]?.state).toBe('running');
  const indexed = indexExecutionCalls([
    {...live, id:'dialogue', role:'dialogue'}, {...live,id:'skip',skipped:true},
    {...live,id:'review',role:'review'}, live, {...live,id:'older'},
  ]);
  expect(indexed.get('implement:' + task.id)).toBe(live);
  expect(indexed.get('review:' + task.id)?.id).toBe('review');
  expect(indexed.size).toBe(2);
});
