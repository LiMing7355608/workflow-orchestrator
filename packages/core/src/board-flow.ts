/**
 * Keep the desktop board and the API's board projection in sync. Follow direct
 * reviews and their approvals, never unrelated gates beyond another task.
 */
export function boardFlow<T extends { id: string; type: string; status: string }>(
  implement: T,
  downstream: (id: string) => T[],
): {
  lane: 'working' | 'needs_you' | 'in_review' | 'ready';
  focus: T;
  review?: T;
  approval?: T;
  reviews: T[];
  approvals: T[];
} {
  const direct = downstream(implement.id);
  const reviews: T[] = [];
  const approvals: T[] = [];
  const seen = new Set<string>();
  for (const node of direct) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    if (node.type === 'review') reviews.push(node);
    if (node.type === 'approval' || (node.type === 'review' && node.status === 'waiting_approval')) {
      approvals.push(node);
    }
  }
  for (const review of reviews) {
    for (const node of downstream(review.id)) {
      if (node.type !== 'approval' || seen.has(node.id)) continue;
      seen.add(node.id);
      approvals.push(node);
    }
  }

  const pending = approvals.find(node => node.status === 'waiting_approval');
  const blocker = (nodes: T[]) => nodes.find(node => node.status === 'failed')
    ?? nodes.find(node => node.status === 'running')
    ?? nodes.find(node => node.status !== 'completed');
  const openReview = blocker(reviews);
  const openApproval = blocker(approvals);
  const review = pending?.type === 'review' ? pending : openReview ?? reviews[0];
  const approval = pending ?? openApproval ?? approvals[0];
  const gates = { review, approval, reviews, approvals };

  if (pending) return { ...gates, lane: 'needs_you', focus: pending };
  if (openReview && (implement.status === 'completed' || openReview.status === 'running')) {
    return { ...gates, lane: 'in_review', focus: openReview };
  }
  if (implement.status !== 'completed') return { ...gates, lane: 'working', focus: implement };
  if (openApproval) return { ...gates, lane: 'working', focus: openApproval };
  return { ...gates, lane: 'ready', focus: implement };
}
