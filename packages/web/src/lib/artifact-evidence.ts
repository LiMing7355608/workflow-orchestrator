import type { AcceptanceCase, ArtifactExpectation, ArtifactGate, ArtifactVerification, WorkflowNode } from '../types/workflow';

export type ArtifactEvidenceState = 'passed' | 'failed' | 'unavailable' | 'unverified' | 'pending' | 'stale';
export const checkLabels = { passed: '通过', failed: '未通过', unavailable: '未能验证' };

export function readableReceipt(receipt: ArtifactVerification) {
  return typeof receipt.status === 'string' && Object.hasOwn(checkLabels, receipt.status) && Array.isArray(receipt.checks) &&
    receipt.checks.every(check => check && typeof check.path === 'string' &&
      typeof check.status === 'string' && Object.hasOwn(checkLabels, check.status) &&
      [check.reason, check.field, check.scenario].every(value => value === undefined || typeof value === 'string'));
}

export function matchingFieldCheck(receipt: ArtifactVerification | undefined, rule: AcceptanceCase | ArtifactExpectation) {
  if (!receipt || !readableReceipt(receipt)) return undefined;
  const found = receipt.checks.filter(c => c.path === rule.path && c.field === rule.field &&
    c.check === rule.check && c.expected === rule.equals &&
    c.scenario === ('scenario' in rule ? rule.scenario : undefined) &&
    c.blocking === ('blocking' in rule ? rule.blocking : undefined));
  return found?.length === 1 ? found[0] : undefined;
}

export function artifactEvidenceState(node: WorkflowNode, gate?: ArtifactGate, expectation?: ArtifactExpectation): ArtifactEvidenceState {
  const receipt = node.verification;
  const delivery = node.handoff?.observed?.delivery ?? node.delivery;
  const commit = node.handoff?.observed?.publishedCommit ?? node.publishedCommit;
  const expected = expectation?.nodeId === node.id ? expectation : undefined;
  const stale = Boolean((receipt?.commit && commit && receipt.commit !== commit)
    || (receipt?.revision && delivery && receipt.revision !== delivery.revision));
  if (stale || node.deliveryEvidence === 'stale') return 'stale';
  // The publication index checks all declared outputs and required cases.
  // Its result may veto a partial local pass, never promote a missing receipt.
  if (receipt && (!readableReceipt(receipt) || (receipt.status === 'passed' &&
      node.deliveryEvidence !== undefined && node.deliveryEvidence !== 'passed'))) return 'unavailable';
  // A pass for mere file presence does not cover a frozen business-field expectation.
  const fieldCheck = expected && matchingFieldCheck(receipt, expected);
  const incompletePass = receipt?.status === 'passed' && (node.status !== 'completed' || (gate && gate !== receipt.rule) ||
    !commit || !delivery?.revision || !receipt.commit || !receipt.revision || !receipt.checks.length ||
    receipt.checks.some(check => check.blocking !== false && check.status !== 'passed') ||
    (expected && (fieldCheck?.status !== 'passed' || fieldCheck.actual !== expected.equals)));
  return receipt ? (incompletePass ? 'unavailable' : receipt.status) : gate ? 'pending' : 'unverified';
}
