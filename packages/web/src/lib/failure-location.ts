import type { WorkflowRunDetail, WorkflowRunSummary } from '../types/workflow';

export function runRecordHref(run: Pick<WorkflowRunSummary, 'id' | 'status'>, demo = false) {
  const params = new URLSearchParams();
  if (run.status === 'failed') { params.set('view', 'events'); params.set('focus', 'failure'); }
  if (demo) params.set('demo', '1');
  return '/runs/' + encodeURIComponent(run.id) + (params.size ? '?' + params : '');
}

/** Use the recorded terminal timestamp, not DAG order or an assumed attempt number. */
export function latestFailedNode(nodes: WorkflowRunDetail['nodes']) {
  return nodes.filter(node => node.status === 'failed')
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
}

export type AttemptLocation = { number: number; finishedAt?: string; scope: string };

export function matchingFailedAttempt(rows: AttemptLocation[], finishedAt?: string) {
  if (!finishedAt) return undefined;
  const matches = rows.filter(row => row.finishedAt === finishedAt &&
    (row.scope === 'failed' || row.scope === 'rejected'));
  return matches.length === 1 ? matches[0]?.number : undefined;
}
