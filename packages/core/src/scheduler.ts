import { deriveNodeStatusFor } from './derive.js';
import { selectCompatibleBatch, writeScopeConflict } from './write-scope.js';
import { isHeld, supervisorNodeLocked } from './supervision.js';
import type { NodeFacts, RunFacts, OrchestratorEvent } from './types.js';

/** 默认并发上限。真实值由配置控制，避免一次拉起太多 Agent 进程。 */
export const DEFAULT_CONCURRENCY = 3;

/** Conservative comparison of the declared scope of two implementation nodes. */
export function filesConflict(left: string[], right: string[]): boolean {
  return writeScopeConflict({ id: 'left', type: 'implement', files: left },
    { id: 'right', type: 'implement', files: right });
}

/** A PM assertion cannot create implementation, review, approval or merge evidence. */
export function canCompleteCoordinationTask(run: RunFacts, id: string): boolean {
  const node = Object.hasOwn(run.nodes, id) ? run.nodes[id] : undefined;
  if (!node || supervisorNodeLocked(run, id) || node.files.length || node.deliverables?.length || node.acceptance?.length) return false;
  const coordination = node.type === 'route' && node.action !== 'merge';
  const noOutputTask = node.type === 'implement' && !run.requireDeliverables && !run.artifactGate;
  if (!coordination && !noOutputTask) return false;
  const holds = { ...run.supervisor?.holds };
  delete holds[id];
  const input = run.supervisor ? { ...run, supervisor: { ...run.supervisor, holds } } : run;
  return deriveNodeStatusFor(input)(node) === 'ready';
}

/** 节点的依赖已就绪，且调度器可以自动派发。 */
export function readyNodes(run: RunFacts): NodeFacts[] {
  const status = deriveNodeStatusFor(run);
  return run.nodeOrder
    .map((id) => run.nodes[id])
    .filter((node): node is NodeFacts => Boolean(node))
    .filter((node) => !isHeld(run, node.id) && (!run.supervisor || node.action !== 'checkpoint') && status(node) === 'ready');
}

/**
 * 从就绪集合里挑出这一批可以并行执行的节点。
 *
 * 规则：按并发上限截断，且批内实现节点的独占文件范围必须互不相交。
 * 审查与审批节点没有文件范围，不参与冲突检查。
 */
export function pickBatch(
  run: RunFacts,
  concurrency: number = DEFAULT_CONCURRENCY,
  active: readonly NodeFacts[] = [],
): NodeFacts[] {
  return selectCompatibleBatch(readyNodes(run), active, concurrency);
}

/**
 * 审查被驳回的次数是否已经超限。
 * 超限后不再自动回退，而是升级到人工审批。
 */
export function shouldEscalate(node: NodeFacts): boolean {
  return node.attempts > node.maxAttempts;
}

/**
 * 一轮调度之后，是否应当宣告整次运行结束。
 * 判据是事实：所有节点都已完成，且没有节点还在跑。
 */
export function isRunSettled(run: RunFacts): boolean {
  const nodes = Object.values(run.nodes);
  if (nodes.length === 0) {
    return false;
  }
  const status = deriveNodeStatusFor(run);
  // Workflow progress is not a certification of a promised deliverable,
  // even on a malformed graph with no downstream merge gate.
  if(nodes.some(n=>missingManualDelivery(run,n)))return false;
  return nodes.every((node) => status(node) === 'completed');
}

/** 是否存在需要人工介入的节点（审批等待或审查超限升级）。 */
export function pendingHumanWork(run: RunFacts): NodeFacts[] {
  const status = deriveNodeStatusFor(run);
  return Object.values(run.nodes).filter(
    (node) => status(node) === 'waiting_approval',
  );
}


/** Preserve automatic legacy completion, but never let the supervisor or scheduler
 * supply the user's final signature. Bind settlement to the graph it observed. */
export function runSettlementEvent(run: RunFacts, at: string): OrchestratorEvent | undefined {
  if (run.completedAt || run.pausedAt || !isRunSettled(run)) return;
  const s = run.supervisor;
  if (!s) return {type:'run.completed', runId:run.id, at};
  if (!run.frozenAt || s.awaitingConfirmation || Object.keys(s.holds).length) return;
  return {type:'supervisor.delivery.ready', runId:run.id, at,
    graphVersion:s.graphVersion, deliveryVersion:s.deliveryVersion};
}

export function missingManualDelivery(run:RunFacts,n:NodeFacts){
  return n.type==='implement' && n.completion && n.completion.mode!=='agent' &&
    (n.deliverables?.length || run.requireDeliverables || run.artifactGate) && !n.publishedCommit;
}
