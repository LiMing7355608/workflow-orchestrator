import type { WorkflowNode, WorkflowRunDetail } from '../types/workflow';
import { artifactEvidenceState } from './artifact-evidence';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from './workflow-meta';

export interface RecoveryBlocker {
  node: WorkflowNode;
  kind: 'failed' | 'interrupted' | 'approval' | 'retry';
  direct: WorkflowNode[];
  /** Includes direct waits. gateOnly has no uninterrupted chain of ordinary waiting tasks. */
  downstream: WorkflowNode[];
  gateOnly: WorkflowNode[];
  evidence: string[];
}

export interface RecoveryReport {
  unavailable?: string;
  blockers: RecoveryBlocker[];
  affected: WorkflowNode[];
  shared: WorkflowNode[];
  /** Not waiting on the listed blockers. Does not imply schedulability. */
  independent: WorkflowNode[];
  completed: number;
}

type Snapshot = Pick<WorkflowRunDetail, 'nodes' | 'edges' | 'nodeCount' | 'status' | 'recoveryIssue'
  | 'planFailure' | 'planDraft' | 'artifactGate' | 'artifactExpectation' | 'pendingApprovals'>;

const invalid = '任务状态或依赖记录不一致。请重新读取运行记录，再核对影响范围。';
const oversized = '任务图过大，未计算局部结果。请在编排图中查看依赖。';
const maxNodes = 500;
const maxEdges = 10_000;

function unavailable(reason: string): RecoveryReport {
  return { unavailable: reason, blockers: [], affected: [], shared: [], independent: [], completed: 0 };
}

function classify(node: WorkflowNode): RecoveryBlocker['kind'] | undefined {
  const status = displayNodeStatus(node);
  if (status === 'waiting_approval') return 'approval';
  if (status === 'failed' || status === 'interrupted' || status === 'retry') return status;
}

// Use only structured facts from this snapshot. No event text, filesystem paths,
// raw errors or provider output are ever interpolated into these recommendations.
function evidence(run: Snapshot, { kind, node, gateOnly }: RecoveryBlocker) {
  const notes: string[] = [];
  if (kind === 'approval') {
    const requests = Array.isArray(run.pendingApprovals)
      ? run.pendingApprovals.filter(item => item?.nodeId === node.id) : [];
    const requestId = requests[0]?.id;
    if (run.status === 'paused') notes.push('运行已暂停，先核对暂停前的审批记录。');
    else if (requests.length !== 1 || typeof requestId !== 'string' || !requestId.trim()) notes.push('没有唯一对应的审批请求，请先核对审批事件。');
    else notes.push('对照本次审批请求和上游交付版本，不要沿用上一轮的决定。');
  } else if (kind === 'interrupted') {
    notes.push('先看「执行记录」里的停止时间和最后一次回执。停止不等于失败。');
  } else if (kind === 'retry') {
    notes.push('先看上轮退回意见和最新调度记录，确认是否已经开始重做。');
  } else if (node.action === 'merge') {
    notes.push('对照上游提交和合并事件，确认哪一步没有完成。');
  } else if (node.type === 'review') {
    notes.push('核对审查意见及对应的输入版本，区分审查未通过和调用失败。');
  } else {
    notes.push('先看「执行记录」中最后一次调用的结果，再核对是否已有重跑回执。');
  }

  if (typeof node.pendingPublication === 'string' && node.pendingPublication.trim()) notes.push('发布记录仍待核验，请先核对提交和交付清单。');
  else if (typeof node.recovery?.revision === 'string' && node.recovery.revision.trim()) notes.push('有待验收草稿，先核对已保存内容，避免覆盖已有工作。');

  const state = artifactEvidenceState(node, run.artifactGate, run.artifactExpectation);
  if (state === 'stale') notes.push('凭证属于旧版本，请在「交付证据」核对当前提交和产物版本。');
  else if (state === 'failed') notes.push('交付规则未通过，请在「交付证据」对照具体检查项。');
  else if (state === 'unavailable') notes.push('当前凭证不足，请在「交付证据」核对版本和检查范围。');
  else if (node.type === 'implement' && !node.pendingPublication && !node.recovery && kind !== 'approval') {
    notes.push('在「交付证据」查看轮次差异。没有回执并不代表文件没有写入。');
  }
  if (gateOnly.length) notes.push('部分等待来自上游实现任务的交付核验，不是画布上的直接连线。');
  return notes;
}

type GraphNode = {
  node: WorkflowNode;
  parents: Set<string>;
  children: Set<string>;
  remaining: number;
};

// Compare what the canvas draws with the dependency facts used by the scheduler.
// Kahn's order is independent of arrival order; never project a partial cyclic graph.
function graph(run: Snapshot): GraphNode[] | string {
  if (!Array.isArray(run.nodes) || run.nodeCount !== run.nodes.length || !Array.isArray(run.edges)) return invalid;
  if (run.nodes.length > maxNodes || run.edges.length > maxEdges) return oversized;
  if (!run.nodes.length) {
    if (run.planFailure || run.status === 'failed') return '任务拆解尚未完成，请先查看拆解事件。';
    if (run.planDraft) return '任务草案尚未确认，暂时没有可分析的执行依赖。';
    return '还没有任务图，生成后再查看影响范围。';
  }
  if (!['running', 'paused', 'failed', 'waiting_for_boss', 'completed'].includes(run.status) ||
      (run.artifactGate !== undefined && run.artifactGate !== 'nonempty-files-v1')) return invalid;
  const index = new Map<string, GraphNode>();
  let declared = 0;
  for (const node of run.nodes) {
    if (!node || typeof node.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(node.id) ||
        index.has(node.id) || typeof node.title !== 'string' || !Array.isArray(node.dependsOn) ||
        typeof node.status !== 'string' || !Object.hasOwn(nodeStatusMeta, node.status) ||
        typeof node.type !== 'string' || !Object.hasOwn(nodeTypeMeta, node.type) ||
        (node.interruptedAt !== undefined && typeof node.interruptedAt !== 'string') ||
        (run.status === 'completed' && node.status !== 'completed')) return invalid;
    declared += node.dependsOn.length;
    if (declared > maxEdges) return oversized;
    // deriveEdges also deduplicates repeated declarations in older plans.
    const parents = new Set(node.dependsOn);
    index.set(node.id, { node, parents, children: new Set(), remaining: parents.size });
  }
  for (const edge of run.edges) {
    const source = index.get(edge?.source);
    if (!source || !index.get(edge.target)?.parents.has(edge.source) || source.children.has(edge.target)) return invalid;
    source.children.add(edge.target);
  }
  for (const { node, parents } of index.values()) {
    for (const id of parents) {
      const parent = index.get(id);
      if (!parent?.children.has(node.id) || (node.status === 'ready' && parent.node.status !== 'completed')) return invalid;
    }
  }

  // upstreamGateBlock also requires every producer for a merge. These are
  // scheduling constraints only: do not turn them into visible dependency edges.
  let count = run.edges.length;
  if (run.artifactGate) {
    const producers = [...index.values()].filter(item => item.node.type === 'implement');
    for (const item of index.values()) {
      if (item.node.action !== 'merge') continue;
      for (const producer of producers) {
        if (item.node.status === 'ready' && producer.node.status !== 'completed') return invalid;
        if (producer.children.has(item.node.id)) continue;
        if (++count > maxEdges) return oversized;
        producer.children.add(item.node.id);
        item.remaining++;
      }
    }
  }
  const order = [...index.values()].filter(item => !item.remaining);
  for (const item of order) {
    for (const id of item.children) {
      const next = index.get(id)!;
      if (--next.remaining === 0) order.push(next);
    }
  }
  return order.length === index.size ? order : '任务依赖存在循环，暂时无法判断影响范围。请核对编排图。';
}

type Roots = Set<RecoveryBlocker>;
function include(target: Roots, from: Roots) {
  for (const root of from) target.add(root);
}

/** A read-only explanation of this snapshot, not a retry scope or a dispatch preview. */
export function deriveRecovery(run: Snapshot): RecoveryReport {
  if (run?.recoveryIssue) return unavailable('运行记录不完整，恢复前需先核对已保存事件。');
  if (!run) return unavailable(invalid);
  const order = graph(run);
  if (typeof order === 'string') return unavailable(order);

  const report: RecoveryReport = { blockers: [], affected: [], shared: [], independent: [], completed: 0 };
  const roots = new Map<string, RecoveryBlocker>();
  for (const node of run.nodes) {
    const kind = classify(node);
    if (kind) roots.set(node.id, { node, kind, direct: [], downstream: [], gateOnly: [], evidence: [] });
  }
  const reasons = new Map<string, { ordinary: Roots; all: Roots; upstream: Roots }>();
  const producerHolds: Roots = new Set();
  for (const { node, parents } of order) {
    const ordinary: Roots = new Set(), all: Roots = new Set(), upstream: Roots = new Set();
    const root = roots.get(node.id);
    // A completed or running stage, or a separate issue, breaks an ordinary
    // waiting chain. Only waiting tasks can count towards downstream impact.
    const waiting = !root && node.status === 'pending';
    for (const parent of parents) {
      const previous = reasons.get(parent)!;
      if (waiting) {
        include(ordinary, previous.ordinary);
        include(all, previous.all);
      }
      // The delivery gate checks all producer ancestors, even across a finished review.
      if (run.artifactGate) include(upstream, previous.upstream);
    }
    if (node.status === 'ready' && upstream.size) return unavailable(invalid);
    if (root) {
      ordinary.add(root);
      all.add(root);
    } else if (waiting && run.artifactGate) {
      include(all, upstream);
      if (node.action === 'merge') include(all, producerHolds);
    }
    if (run.artifactGate && node.type === 'implement') {
      include(upstream, all);
      include(producerHolds, all);
    }
    reasons.set(node.id, { ordinary, all, upstream });
  }

  for (const { node, parents } of order) {
    if (node.status === 'completed') { report.completed++; continue; }
    if (roots.has(node.id)) continue;
    const { ordinary, all } = reasons.get(node.id)!;
    if (!all.size) { report.independent.push(node); continue; }
    report.affected.push(node);
    if (all.size > 1) report.shared.push(node);
    for (const reason of all) {
      reason.downstream.push(node);
      if (parents.has(reason.node.id)) reason.direct.push(node);
      if (!ordinary.has(reason)) reason.gateOnly.push(node);
    }
  }
  report.blockers = [...roots.values()].sort((a, b) => b.downstream.length - a.downstream.length);
  for (const reason of report.blockers) reason.evidence = evidence(run, reason);
  return report;
}
