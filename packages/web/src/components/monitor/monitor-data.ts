import { taskRole } from '../../lib/meeting-team';
import { nodeModel, type ModelIdentity } from '../../lib/node-model';
import { findAgent } from '../../data/agents';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { AgentInterval, ModelPoolView, PlanDraftView } from '../../types/operations';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';

export type MonitorState = 'running' | 'completed' | 'failed' | 'pending' | 'waiting' | 'interrupted';

export const monitorStatus: Record<MonitorState, string> = {
  running: '运行中', completed: '已完成', failed: '失败',
  pending: '待执行', waiting: '等待中', interrupted: '已停止',
};
/** Presentation only. A dependency wait is not a model queue or a running task. */
export function monitorWaitKind(state:MonitorState,label?:string){
  return state==='waiting'?(label==='等待依赖'?'dependency':'queue'):undefined;
}

/** Only task execution carries node timing and scheduler wait receipts. */
const isExecutionCall = (call: AgentInterval) => call.role === 'implement' || call.role === 'review';

/** The activity group is ordered newest-first. Index once, keeping dialogue in its own timeline. */
export function indexExecutionCalls(calls: readonly AgentInterval[]) {
  const newest = new Map<string, AgentInterval>();
  for (const call of calls) {
    if (!isExecutionCall(call) || !call.nodeId || call.skipped) continue;
    const key = call.role + ':' + call.nodeId;
    if (!newest.has(key)) newest.set(key, call);
  }
  return newest;
}

/** An admitted task can be in the scheduler queue before the model starts.
 * Match the run, node and agent; never apply live queue data to a receipt. */
export function monitorCalls(runId: string, intervals: AgentInterval[], waiting: ModelPoolView['waiting'] = [],
  nodes?: readonly WorkflowNode[]) {
  // A late live snapshot cannot resurrect a closed attempt. Historical receipts
  // still belong on the timeline; only impossible "running" rows are suppressed.
  const byNode = nodes && new Map(nodes.map(node => [node.id, node]));
  const valid = byNode ? intervals.filter(call => {
    if (call.runId !== runId) return false;
    if (!isExecutionCall(call) || !call.nodeId || call.status !== 'running' || call.skipped) return true;
    const node = byNode.get(call.nodeId);
    if (!node || node.agentId !== call.agentId || node.type !== call.role) return false;
    const status = displayNodeStatus(node);
    if (status === 'completed' || status==='conditional_waived'||status==='deferred'||status==='deferred_approved'||status === 'failed' || status === 'interrupted') return false;
    return !node.startedAt || Date.parse(call.startedAt) >= Date.parse(node.startedAt);
  }) : intervals;
  const tickets = new Map(waiting.filter(t => t.runId === runId).map(t => [JSON.stringify([t.nodeId, t.agentId]), t]));
  return valid.map(call => {
    if (call.runId !== runId || !call.nodeId || call.status !== 'running' || call.queue || call.skipped || !isExecutionCall(call)) return call;
    const ticket = tickets.get(JSON.stringify([call.nodeId, call.agentId]));
    return ticket ? { ...call, queue: { queuedAt: ticket.queuedAt, reason: ticket.reason } } : call;
  });
}

export function callState(call: AgentInterval): MonitorState {
  return call.skipped ? 'interrupted' : call.status === 'running' && call.queue ? 'waiting' : call.status;
}

export function callLabel(call: AgentInterval) {
  const state = callState(call);
  if (call.skipped) return '已跳过';
  if (state === 'waiting') return call.queue?.reason === 'total' ? '等待全局名额' : '等待模型名额';
  return state === 'completed' ? '已返回' : monitorStatus[state];
}

export const callRoles: Record<AgentInterval['role'], string> = {
  spec: '规格访谈', plan: 'PM 分解', check: '草案核对', amend: '调整编排',
  implement: '实现', review: '审查', meeting: '会议', dialogue: '历史问答',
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

interface WorkerIdentity extends ModelIdentity {
  roleId?: string;
  roleLabel?: string;
  lane?: 'implement' | 'review';
}

function assignment(team: WorkflowRunDetail['meetingTeam'], node: { meetingRoleId?: string; type: string }) {
  const roleLabel = taskRole(team, node);
  const lane = node.type === 'implement' || node.type === 'review' ? node.type : undefined;
  return roleLabel && lane ? { roleLabel, roleId: node.meetingRoleId, lane } as const : {};
}

export interface MonitorTask extends WorkerIdentity {
  modelSlot?: string;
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

export function memberKey(agentId: string, { model, reasoning, roleId, lane }: WorkerIdentity) {
  // One authorized CLI model can work as multiple specialists. Do not collapse them.
  if (roleId) return JSON.stringify([agentId, model, reasoning?.level ?? reasoning?.mode, roleId, lane]);
  return model || reasoning ? JSON.stringify([agentId, model, reasoning?.level ?? reasoning?.mode]) : agentId;
}

/** A monitoring receipt is an identity, not a selection label: keep the provider
 * when different endpoints report the same model name. Never change the value sent to a CLI. */
export function monitorModel(raw?: string) {
  if (!raw?.startsWith('[')) return raw;
  try {
    const parts: unknown = JSON.parse(raw);
    if (Array.isArray(parts) && parts.length && parts.every(id => typeof id === 'string')) return parts.join(' / ');
  } catch { /* Literal model IDs may also start with a bracket. */ }
  return raw;
}

export function memberLabel(agent: MonitorAgent) {
  const identity = [monitorModel(agent.model) || '模型未记录', agent.reasoning ? '思考 ' + agent.reasoning.label : undefined];
  return [agent.roleLabel, agent.label, ...identity].filter(Boolean).join(' · ');
}

export interface MonitorAgent extends WorkerIdentity {
  agentId?: string;
  id: string;
  label: string;
  logo?: string;
  brand: string;
  calls: AgentInterval[];
  tasks: MonitorTask[];
  currentCall?: AgentInterval;
  currentTask?: MonitorTask;
  state: MonitorState;
  stageLabel?: string;
  /** Fleet-only completed coordination stage; individual calls are unchanged. */
  completedCoordination?: true;
}

const priority: Record<MonitorState, number> = {
  running: 0, failed: 1, waiting: 2, interrupted: 3, pending: 4, completed: 5,
};

export function buildTasks(run: WorkflowRunDetail, draft?: PlanDraftView | null,
  modelWait?: ReadonlySet<string> | ReadonlyMap<string, 'total' | 'model'>, calls: readonly AgentInterval[] = []): MonitorTask[] {
  if (run.nodes.length === 0) {
    if (!run.planDraft || draft?.revision !== run.planDraft.revision) return [];
    return draft.dag.nodes.map((node) => {
      const profile = findAgent(node.agentId);
      return {
        ...nodeModel(node, draft.modelGrants ?? run.modelGrants),
        ...assignment(draft.meetingTeam ?? run.meetingTeam, node), modelSlot: node.modelSlot,
        id: node.id, title: node.title, type: nodeTypeMeta[node.type].label,
        agentId: node.agentId, agentLabel: profile?.label ?? node.agentId ??
          (node.type === 'approval' ? '人工审批' : node.type === 'route' ? '编排器' : '待分派'),
        dependencies: node.dependsOn, state: 'pending', statusLabel: '草案',
      };
    });
  }

  const byId = new Map(run.nodes.map((node) => [node.id, node]));
  // The run and activity feeds arrive independently. Bind the latest worker
  // receipt in this attempt only, never a chat, another CLI, or the last retry.
  const receipts = new Map<string, AgentInterval>();
  for (const call of calls) {
    if (call.runId !== run.id || !call.nodeId || !isExecutionCall(call) || call.skipped) continue;
    const node = byId.get(call.nodeId);
    if (!node?.startedAt || node.status !== 'running' || node.type !== call.role || node.agentId !== call.agentId ||
        !(Date.parse(call.startedAt) >= Date.parse(node.startedAt))) continue;
    const latest = receipts.get(node.id);
    if (!latest || Date.parse(latest.startedAt) < Date.parse(call.startedAt)) receipts.set(node.id, call);
  }
  const waits = new Map(run.dispatchQueue?.waiting.map(item => [item.id, item.reason]));
  const reasons = { capacity: '等待空位', write: '等待写入范围', boundary: '等待本批结束' };
  return run.nodes.map((node) => {
    const status = displayNodeStatus(node);
    const blocked = status === 'pending' && node.dependsOn.some((id) => byId.get(id)?.status !== 'completed');
    const receipt = receipts.get(node.id);
    const live = receipt?.status === 'running' ? receipt : undefined;
    const queued = status === 'running' && (modelWait?.has(node.id) || Boolean(live?.queue));
    const reason = modelWait && 'get' in modelWait ? modelWait.get(node.id) : undefined;
    const queueLabel = (reason ?? live?.queue?.reason) === 'total' ? '等待全局名额' : '等待模型名额';
    const wait = status === 'ready' ? waits.get(node.id) : undefined;
    const state: MonitorState = queued || status === 'waiting_approval' || blocked || node.waitingOnWrite || wait
      ? 'waiting' : status === 'ready' || status === 'retry' ? 'pending' : status==='conditional_waived'||status==='deferred'||status==='deferred_approved'?'completed':status;
    const assigned = nodeModel(node, run.modelGrants);
    // A takeover is a distinct actor, not an extra invocation of the assigned model.
    // The host records the original assignment in the version-bound review receipt.
    if (node.externalReview?.assignedModel && assigned.model !== node.externalReview.assignedModel) {
      assigned.model = node.externalReview.assignedModel;
      assigned.reasoning = undefined;
    }
    const identity = live && state === 'running' ? {
      model: live.model ?? assigned.model,
      reasoning: live.reasoning ?? (!live.model || live.model === assigned.model ? assigned.reasoning : undefined),
    } : assigned;
    return {
      id: node.id, title: node.title, type: nodeTypeMeta[node.type].label,
      ...identity, ...assignment(run.meetingTeam, node), modelSlot: node.modelSlot,
      agentId: node.agentId, agentLabel: node.agent === node.id && node.type === 'approval' ? '人工审批' :
        node.agent === node.id && node.type === 'route' ? '编排器' : node.agent,
      dependencies: node.dependsOn, state, node,
      statusLabel: queued ? queueLabel : wait ? reasons[wait] : node.waitingOnWrite ? '等待写入范围' : blocked ? '等待依赖' : nodeStatusMeta[status].label,
    };
  });
}

export function buildAgents(tasks: MonitorTask[], calls: AgentInterval[]): MonitorAgent[] {
  const groups = new Map<string, { agentId: string; identity: WorkerIdentity; tasks: MonitorTask[]; calls: AgentInterval[] }>();
  const positions = new Map(tasks.map((task, index) => [task.id, index]));
  const order = (agent: MonitorAgent) => positions.get(agent.tasks[Math.floor(agent.tasks.length / 2)]?.id ?? '') ?? tasks.length;
  function group(agentId: string, { model, reasoning, roleId, roleLabel, lane }: WorkerIdentity) {
    const identity = { model, reasoning, roleId, roleLabel, lane };
    const id = memberKey(agentId, identity);
    const existing = groups.get(id);
    if (existing) return existing;
    const created = { agentId, identity, tasks: [], calls: [] };
    groups.set(id, created);
    return created;
  }
  for (const task of tasks) if (task.agentId) group(task.agentId, task).tasks.push(task);
  const byNode = new Map(tasks.map(task => [task.id, task]));
  for (const call of calls) {
    const task = call.nodeId ? byNode.get(call.nodeId) : undefined;
    const sameWorker = task?.agentId === call.agentId && isExecutionCall(call) && (!task.lane || task.lane === call.role);
    const fallback = sameWorker && (!call.model || call.model === task?.model) ? task : undefined;
    group(call.agentId, {
      model: call.model ?? fallback?.model, reasoning: call.reasoning ?? fallback?.reasoning,
      ...(sameWorker && task.node && { roleId: task.roleId, roleLabel: task.roleLabel, lane: task.lane }),
    }).calls.push(call);
  }

  return [...groups].map(([id, { agentId, identity, tasks, calls }]): MonitorAgent => {
    const orderedCalls = [...calls].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    // Pool/dispatch snapshots can already report a wait while an older interval still looks active.
    const active = orderedCalls.find((call) => callState(call) === 'running' &&
      !tasks.some(task => task.id === call.nodeId && task.state === 'waiting'));
    const queued = orderedCalls.find(call => callState(call) === 'waiting');
    const currentTask = tasks.find((task) => task.id === (active ?? queued)?.nodeId) ??
      [...tasks].sort((a, b) => priority[a.state] - priority[b.state] ||
        (b.node?.finishedAt ?? '').localeCompare(a.node?.finishedAt ?? ''))[0];
    const currentCall = active ?? queued ?? (currentTask
      ? orderedCalls.find((call) => call.nodeId === currentTask.id)
      : orderedCalls[0]);
    const profile = findAgent(agentId);
    const dispatching = !active && !queued && currentTask?.state === 'running';
    const state = active ? 'running' : queued ? 'waiting' : dispatching ? 'pending' :
      currentTask?.state ?? (currentCall ? callState(currentCall) : 'pending');
    return {
      id, agentId, label: orderedCalls[0]?.agentLabel ?? currentTask?.agentLabel ?? profile?.label ?? agentId,
      logo: orderedCalls[0]?.agentLogo ?? profile?.logo, brand: brandOf(agentId),
      ...identity, reasoning: currentCall?.reasoning ?? identity.reasoning, tasks, calls: orderedCalls, currentCall, currentTask,
      state, stageLabel: currentTask?.node?.conditionalDisposition==='waived'?'有条件放行':dispatching ? '调度中' : !active && queued ? callLabel(queued) : undefined,
    };
  }).sort((a, b) => (a.agentId ?? a.id).localeCompare(b.agentId ?? b.id) ||
    (a.model ?? '').localeCompare(b.model ?? '') || order(a) - order(b) || priority[a.state] - priority[b.state]);
}

/** One durable audit, two views. Hiding a resolved fleet alert must not rewrite a
 * provider receipt, the timeline, usage, or another run. An assigned worker (or
 * one with other outstanding calls) is never removed with its dismissed alert. */
export function monitorAgentViews(tasks: MonitorTask[], calls: AgentInterval[],
  run: Pick<WorkflowRunDetail, 'id' | 'monitorHiddenCallIds'> &
    Partial<Pick<WorkflowRunDetail, 'nodes' | 'stage' | 'status' | 'supervisorAwaitingConfirmation'>>) {
  const history = buildAgents(tasks, calls);
  let fleet = history;
  if (run.monitorHiddenCallIds?.length) {
    const ids = new Set(run.monitorHiddenCallIds);
    const hidden = new Set(calls.filter(c => c.runId === run.id && c.status === 'failed' && !c.skipped && ids.has(c.id)));
    if (hidden.size) {
      const dismissed = new Set(history.filter(agent => !agent.tasks.length && agent.calls[0] && hidden.has(agent.calls[0]) &&
        !agent.calls.some(c => !hidden.has(c) && (c.status === 'failed' || c.status === 'running'))).map(agent => agent.id));
      fleet = buildAgents(tasks, calls.filter(c => !hidden.has(c))).filter(agent => !dismissed.has(agent.id));
    }
  }
  // The fleet shows the current graph, not the last historical request. A
  // failed amendment of the PM does not invalidate a later verified graph.
  // Only settle a real former coordinator who made a successful contribution,
  // after every current node is complete and the host accepted delivery or is
  // waiting for final sign-off. No positive inference from percentages alone.
  const settled = run.stage === 'execute' && (run.status === 'completed' || run.supervisorAwaitingConfirmation === true) &&
    !!run.nodes?.length && run.nodes.every(n => n.status === 'completed') &&
    tasks.length === run.nodes.length && tasks.every(t => t.state === 'completed') &&
    !calls.some(c => c.runId !== run.id || c.status === 'running');
  if (!settled) return { history, fleet };
  const coordination = new Set<AgentInterval['role']>(['plan', 'amend', 'check', 'spec']);
  fleet = fleet.map(agent => !agent.tasks.length && agent.state === 'failed' &&
    agent.calls.every(c => coordination.has(c.role)) &&
    agent.calls.some(c => !c.skipped && c.status === 'completed')
    ? { ...agent, state: 'completed', completedCoordination: true } : agent);
  return { history, fleet };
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
