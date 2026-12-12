import { findAgent } from '../../data/agents';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { AgentInterval, PlanDraftView } from '../../types/operations';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';

export type MonitorState = 'running' | 'completed' | 'failed' | 'pending' | 'waiting' | 'interrupted';

export const monitorStatus: Record<MonitorState, string> = {
  running: '运行中', completed: '已完成', failed: '失败',
  pending: '待执行', waiting: '等待中', interrupted: '已停止',
};

export const callRoles: Record<AgentInterval['role'], string> = {
  spec: '规格访谈', plan: 'PM 分解', check: '草案核对', amend: '调整编排',
  implement: '实现', review: '审查', meeting: '会议', dialogue: '角色对话',
};

export function brandOf(id: string) {
  if (id.startsWith('claude')) return 'orange';
  if (id.startsWith('devin')) return 'green';
  if (id.startsWith('opencode')) return 'amber';
  if (id.startsWith('dsh') || id.startsWith('deepseek')) return 'indigo';
  if (id === 'workbuddy') return 'teal';
  if (id === 'codex') return 'blue';
  if (id === 'approval') return 'amber';
  const colors = ['indigo', 'teal', 'blue', 'green'];
  const key = [...id].reduce((hash, character) => hash + character.charCodeAt(0), 0);
  return colors[key % colors.length]!;
}

export interface MonitorTask {
  id: string;
  title: string;
  type: string;
  agentId?: string;
  agentLabel: string;
  dependencies: string[];
  state: MonitorState;
  statusLabel: string;
  node?: WorkflowNode;
}

export interface MonitorAgent {
  id: string;
  label: string;
  logo?: string;
  model?: string;
  brand: string;
  calls: AgentInterval[];
  tasks: MonitorTask[];
  currentCall?: AgentInterval;
  currentTask?: MonitorTask;
  state: MonitorState;
  stageLabel?: string;
}

const priority: Record<MonitorState, number> = {
  running: 0, failed: 1, waiting: 2, interrupted: 3, pending: 4, completed: 5,
};

export function buildTasks(run: WorkflowRunDetail, draft?: PlanDraftView | null, modelWait?: ReadonlySet<string>): MonitorTask[] {
  if (run.nodes.length === 0) {
    if (!run.planDraft || draft?.revision !== run.planDraft.revision) return [];
    return draft.dag.nodes.map((node) => {
      const profile = findAgent(node.agentId);
      return {
        id: node.id, title: node.title, type: nodeTypeMeta[node.type].label,
        agentId: node.agentId, agentLabel: profile?.label ?? node.agentId ??
          (node.type === 'approval' ? '人工审批' : node.type === 'route' ? '编排器' : '待分派'),
        dependencies: node.dependsOn, state: 'pending', statusLabel: '草案',
      };
    });
  }

  const byId = new Map(run.nodes.map((node) => [node.id, node]));
  const waits = new Map(run.dispatchQueue?.waiting.map(item => [item.id, item.reason]));
  const reasons = { capacity: '等待空位', write: '等待写入范围', boundary: '等待本批结束' };
  return run.nodes.map((node) => {
    const status = displayNodeStatus(node);
    const blocked = status === 'pending' && node.dependsOn.some((id) => byId.get(id)?.status !== 'completed');
    const queued = status === 'running' && modelWait?.has(node.id);
    const wait = status === 'ready' ? waits.get(node.id) : undefined;
    const state: MonitorState = queued || status === 'waiting_approval' || blocked || node.waitingOnWrite || wait
      ? 'waiting' : status === 'ready' || status === 'retry' ? 'pending' : status;
    return {
      id: node.id, title: node.title, type: nodeTypeMeta[node.type].label,
      agentId: node.agentId, agentLabel: node.agent === node.id && node.type === 'approval' ? '人工审批' :
        node.agent === node.id && node.type === 'route' ? '编排器' : node.agent,
      dependencies: node.dependsOn, state, node,
      statusLabel: queued ? '等待模型名额' : wait ? reasons[wait] : node.waitingOnWrite ? '等待写入范围' : blocked ? '等待依赖' : nodeStatusMeta[status].label,
    };
  });
}

export function buildAgents(tasks: MonitorTask[], calls: AgentInterval[]): MonitorAgent[] {
  const groups = new Map<string, { tasks: MonitorTask[]; calls: AgentInterval[] }>();
  const positions = new Map(tasks.map((task, index) => [task.id, index]));
  const order = (agent: MonitorAgent) => positions.get(agent.tasks[Math.floor(agent.tasks.length / 2)]?.id ?? '') ?? tasks.length;
  function group(id: string) {
    const existing = groups.get(id);
    if (existing) return existing;
    const created = { tasks: [], calls: [] };
    groups.set(id, created);
    return created;
  }
  for (const task of tasks) if (task.agentId) group(task.agentId).tasks.push(task);
  for (const call of calls) group(call.agentId).calls.push(call);

  return [...groups].map(([id, { tasks, calls }]): MonitorAgent => {
    const orderedCalls = [...calls].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    // Pool/dispatch snapshots can already report a wait while an older interval still looks active.
    const active = orderedCalls.find((call) => call.status === 'running' &&
      !tasks.some(task => task.id === call.nodeId && task.state === 'waiting'));
    const currentTask = tasks.find((task) => task.id === active?.nodeId) ??
      [...tasks].sort((a, b) => priority[a.state] - priority[b.state] ||
        (b.node?.finishedAt ?? '').localeCompare(a.node?.finishedAt ?? ''))[0];
    const currentCall = active ?? (currentTask
      ? orderedCalls.find((call) => call.nodeId === currentTask.id)
      : orderedCalls[0]);
    const profile = findAgent(id);
    const dispatching = !active && currentTask?.state === 'running';
    return {
      id, label: orderedCalls[0]?.agentLabel ?? currentTask?.agentLabel ?? profile?.label ?? id,
      logo: orderedCalls[0]?.agentLogo ?? profile?.logo, brand: brandOf(id),
      model: currentCall?.model, tasks, calls: orderedCalls, currentCall, currentTask,
      state: active ? 'running' : dispatching ? 'pending' : currentTask?.state ?? currentCall?.status ?? 'pending',
      stageLabel: dispatching ? '调度中' : undefined,
    };
  }).sort((a, b) => order(a) - order(b) || priority[a.state] - priority[b.state] || a.label.localeCompare(b.label));
}

export function summarizeMonitorFlow(run: WorkflowRunDetail) {
  const total = run.nodes.length;
  const done = run.nodes.filter((node) => node.status === 'completed').length;
  const running = run.nodes.filter((node) => node.status === 'running').length;
  // Count direct dependants actually waiting, not every possible descendant of a gate.
  const waiters = new Map<string, number>();
  for (const node of run.nodes) if (displayNodeStatus(node) === 'pending') {
    for (const id of new Set(node.dependsOn)) waiters.set(id, (waiters.get(id) ?? 0) + 1);
  }
  const rank = { waiting_approval: 0, failed: 1, interrupted: 2 } as const;
  const gates = run.nodes.flatMap((node) => {
    const status = displayNodeStatus(node);
    if (status !== 'waiting_approval' && status !== 'failed' && status !== 'interrupted') return [];
    return [{ node, status, impact: waiters.get(node.id) ?? 0 }];
  }).sort((a, b) => b.impact - a.impact || rank[a.status] - rank[b.status]);
  const gate = gates[0];
  const blocked = gate?.node;
  const blockedReason = gate?.status === 'failed' ? blocked?.failureReason || '节点执行失败，查看任务日志'
    : gate?.status === 'interrupted' ? '任务已停止，等待恢复'
    : gate ? '等待人工审批' : undefined;
  const delivery = run.nodes.find((node) => node.action === 'merge' && node.status === 'completed' && node.delivery);
  return { total, done, running, blocked, blockedReason, blockedDependants: gate?.impact ?? 0, delivery };
}

export function deliveryNodes(nodes: WorkflowNode[]) {
  const saved = nodes.filter((node) => node.delivery);
  const integrated = saved.filter((node) => node.action === 'merge')
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
  return { integrated, tasks: saved.filter((node) => node.action !== 'merge') };
}
