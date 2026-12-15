import { deliveryEvidenceFor, deriveNodeStatusFor, type ApprovalRecord, type NodeFacts, type RunFacts } from '@orchestrator/core';

const hex = (value?: string, digest = false) => value && (digest ? /^[a-f0-9]{64}$/ : /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/).test(value) ? value : null;

/** Explicit allowlist: no titles, actors, paths, prompts, diagnostics or file contents. */
export function deliveryHandoff(run: RunFacts, integration: NodeFacts, approvals: readonly ApprovalRecord[], at: string) {
  const delivery = integration.delivery!;
  const stamp = delivery.archive;
  const mergeCommit = hex(integration.mergeReceipt?.commit) ?? hex(stamp?.commit);
  const digest = mergeCommit && stamp?.algorithm === 'sha256' && hex(stamp.commit) === mergeCommit &&
    Number.isSafeInteger(stamp.bytes) && stamp.bytes > 0 ? hex(stamp.digest, true) : null;
  const nodes = run.nodeOrder.map(id => run.nodes[id]).filter(node => node !== undefined);
  const evidence = deliveryEvidenceFor(run);
  const statusFor = deriveNodeStatusFor(run);
  const entries = nodes.map((node, index) => {
    const v = node.verification;
    const status = statusFor(node);
    const commit = hex(node.publishedCommit);
    // Unknown or obsolete checks never become "passed" just because a node finished.
    const bound = Boolean(v && commit && v.commit === commit && node.delivery?.revision && v.revision === node.delivery.revision);
    const result = evidence(node);
    const artifactCheck = !v ? 'not-recorded' : !bound ? 'not-current'
      : result === 'passed' || result === 'failed' ? result : 'unavailable';
    return { sequence: index + 1, kind: node.type, attemptCount: node.attempts, status, commit,
      artifactCheck,
      review: node.verdict ?? null };
  });
  const scoped = approvals.filter(a => a.runId === run.id);
  return {
    schema: 'workflow-delivery-handoff/v1',
    exportedAt: at,
    version: {
      generation: run.iteration?.generation ?? 1, revision: delivery.revision,
      integrationCommit: mergeCommit, recordedArchiveSha256: digest, recordedArchiveBytes: digest ? stamp!.bytes : null,
      archiveCheckedOnExport: false,
    },
    approvals: {
      pending: scoped.filter(a => a.status === 'pending').length,
      history: scoped.map(a => ({
        sequence: nodes.findIndex(n => n.id === a.nodeId) + 1 || null,
        status: a.status,
        verifiedInputs: a.verifiedInputs?.map(input => ({ sequence: nodes.findIndex(n => n.id === input.nodeId) + 1 || null, commit: hex(input.commit) })) ?? [],
      })),
    },
    nodes: entries,
    limits: { signed: false, behaviorVerifiedByExport: false, individualReviewCommentsIncluded: false },
  };
}
