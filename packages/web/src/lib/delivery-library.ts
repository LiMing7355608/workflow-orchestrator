import type { WorkflowNode, WorkflowRunDetail } from '../types/workflow';

export type DeliveryEvidence = 'passed' | 'failed' | 'stale' | 'unverified';

export interface DeliveryItem {
  runId: string;
  runTitle: string;
  generation?: number;
  parentRunId?: string;
  nodeId: string;
  nodeTitle: string;
  commit: string;
  revision: string;
  at: string;
  fileCount: number;
  removedCount: number;
  evidence: DeliveryEvidence;
}

export interface DeliveryIndex {
  items: DeliveryItem[];
  total: number;
  unavailableCount: number;
  frozenCount: number;
  runner: 'mock' | 'real';
}

export type DeliveryPin = Pick<DeliveryItem, 'runId' | 'nodeId' | 'commit' | 'revision'>;

export function deliveryLink(item: DeliveryPin, target: 'evidence' | 'review' | 'workbench' | 'visual') {
  if (target === 'visual') return '/preview?' + new URLSearchParams({runId:item.runId,nodeId:item.nodeId,visual:'1',expectedCommit:item.commit,expectedRevision:item.revision});
  if (target === 'workbench') {
    return '/preview?' + new URLSearchParams({
      runId: item.runId, files: '1', nodeId: item.nodeId, expectedCommit: item.commit, expectedRevision: item.revision,
    });
  }
  const params = target === 'review'
    ? new URLSearchParams({ view: 'plan', deliveryNode: item.nodeId })
    : new URLSearchParams({ view: 'graph', node: item.nodeId, section: 'delivery' });
  params.set('expectedCommit', item.commit);
  params.set('expectedRevision', item.revision);
  return '/runs/' + encodeURIComponent(item.runId) + '?' + params;
}

export function nodeWorkbenchLink(run: WorkflowRunDetail, node: WorkflowNode) {
  const commit = node.publishedCommit, revision = node.delivery?.revision;
  if (!commit || !revision || !matchesDeliveryVersion(run, new URLSearchParams({
    node: node.id, expectedCommit: commit, expectedRevision: revision,
  }))) return undefined;
  return deliveryLink({ runId: run.id, nodeId: node.id, commit, revision }, 'workbench');
}

// A reset can replace the same node between the index read and route load.
// Unpinned links from the rest of the workbench retain their existing behavior.
export function matchesDeliveryVersion(run: WorkflowRunDetail, params: URLSearchParams) {
  if (!params.has('expectedCommit') && !params.has('expectedRevision')) return true;
  const commits = params.getAll('expectedCommit');
  const revisions = params.getAll('expectedRevision');
  const nodes = params.getAll('node');
  const reviews = params.getAll('deliveryNode');
  if (nodes.length > 1 || reviews.length > 1 || (nodes.length && reviews.length && nodes[0] !== reviews[0])) return false;
  const ids = nodes.length ? nodes : reviews;
  if (commits.length !== 1 || revisions.length !== 1 || ids.length !== 1 ||
      !commits[0] || !revisions[0] || !ids[0]) return false;
  const matches = run.nodes.filter(node => node.id === ids[0]);
  const node = matches[0];
  if (matches.length !== 1 || node?.type !== 'implement' ||
      node.publishedCommit !== commits[0] || node.delivery?.revision !== revisions[0]) return false;
  // A gate can derive "failed" from stale/missing proof even for a completed
  // publication. Reject actual failures and resets, not the evidence gap itself.
  if (run.recoveryIssue || (node.status !== 'completed' && node.status !== 'failed') || !node.finishedAt || !Number.isFinite(Date.parse(node.finishedAt)) ||
      node.failureReason !== undefined || node.interruptedAt || node.pendingPublication) return false;
  const observed = node.handoff?.observed;
  return !node.handoff || Boolean(observed &&
    (observed.publishedCommit === undefined || observed.publishedCommit === commits[0]) &&
    (!observed.delivery || observed.delivery.revision === revisions[0]));
}

// Keep a pin only when moving between the same node's evidence and review.
export function deliveryDeskQuery(params: URLSearchParams, nodeId: string, showRecord = false) {
  const next = new URLSearchParams({ view: 'plan', deliveryNode: nodeId });
  if (showRecord) next.set('node', nodeId);
  if ((params.get('node') ?? params.get('deliveryNode')) === nodeId) {
    for (const key of ['expectedCommit', 'expectedRevision']) {
      const value = params.get(key);
      if (value) next.set(key, value);
    }
  }
  return '?' + next;
}

export function clearDeliveryPin(params: URLSearchParams) {
  params.delete('expectedCommit');
  params.delete('expectedRevision');
  return params;
}

const changes = new Set([
  'run.created', 'run.deleted', 'run.frozen', 'run.completed', 'dag.amended',
  'node.started', 'node.artifact', 'node.publication.prepared', 'node.published',
  'node.completed', 'node.failed', 'node.interrupted', 'node.reset', 'node.merged',
]);

export function affectsDeliveryIndex(type?: string) {
  return !type || changes.has(type);
}

export function deliveryMatches(items: DeliveryItem[], query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return items.filter(item => {
    const text = [item.runTitle, item.nodeTitle, item.runId, item.nodeId, item.commit, item.revision].join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  });
}
