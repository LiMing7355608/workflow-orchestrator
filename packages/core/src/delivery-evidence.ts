import type { AcceptanceCase, ArtifactExpectation, ArtifactVerification, NodeFacts, RunFacts, SavedTaskFiles } from './types.js';

export type DeliveryEvidence = 'passed' | 'failed' | 'stale' | 'unverified';
type Declaration = { id: string; type: string; deliverables?: readonly { path: string; kind?: string }[] };
type Published = NodeFacts & { finishedAt: string; publishedCommit: string; delivery: SavedTaskFiles };
const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

export function acceptanceCaseOwners(nodes: readonly Declaration[], cases: readonly AcceptanceCase[]): string[] | null {
  const owners: string[] = [];
  if (!Array.isArray(cases)) return null;
  if (!cases.length) return owners;
  if (nodes.some(n => n.deliverables !== undefined && (!Array.isArray(n.deliverables) ||
      n.deliverables.some(d => typeof d?.path !== 'string' || !d.path)))) return null;
  const seen = new Set<string>();
  for (const rule of cases) {
    if (typeof rule?.path !== 'string' || !rule.path || typeof rule.blocking !== 'boolean') return null;
    const key = JSON.stringify([rule.path.toLowerCase(), rule.field]);
    if (seen.has(key)) return null;
    seen.add(key);
    const lower = rule.path.toLowerCase();
    const samePath = nodes.filter(n => n.type === 'implement' && n.deliverables?.some(d => d.path.toLowerCase() === lower));
    const owner = samePath[0];
    if (samePath.length !== 1 || !owner?.deliverables?.some(d => d.path === rule.path && d.kind !== 'remove')) return null;
    owners.push(owner.id);
  }
  return owners;
}

function hasManifest(delivery?: SavedTaskFiles): delivery is SavedTaskFiles {
  return typeof delivery?.revision === 'string' && /^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(delivery.revision) &&
    Array.isArray(delivery.files) && Array.isArray(delivery.removed) &&
    delivery.fileCount === delivery.files.length && delivery.fileCount + delivery.removed.length > 0 &&
    delivery.files.every(f => typeof f?.path === 'string' && !!f.path && Number.isSafeInteger(f.bytes) && f.bytes >= 0) &&
    delivery.removed.every(path => typeof path === 'string' && !!path);
}

/** A saved version can remain visible even if its verification is incomplete. */
export function hasPublishedDelivery(node: NodeFacts): node is Published {
  const { publishedCommit: commit, delivery, finishedAt, handoff } = node;
  return node.type === 'implement' && node.failureReason === undefined && !node.interruptedAt && !node.publication &&
    typeof finishedAt === 'string' && Number.isFinite(Date.parse(finishedAt)) &&
    typeof commit === 'string' && commitId.test(commit) && hasManifest(delivery) &&
    (!handoff || !!handoff.observed &&
      (handoff.observed.publishedCommit === undefined || handoff.observed.publishedCommit === commit) &&
      (!handoff.observed.delivery || handoff.observed.delivery.revision === delivery.revision));
}

function ruleOwners(run: RunFacts) {
  const expected = run.artifactExpectation;
  if (expected) {
    const producer = run.nodes[expected.nodeId];
    if (!producer || producer.type !== 'implement' || !Array.isArray(producer.deliverables) ||
        !producer.deliverables.some(d => d?.path === expected.path && d.kind !== 'remove')) return null;
  }
  if (run.acceptanceCases === undefined) return [];
  return acceptanceCaseOwners(Object.values(run.nodes), run.acceptanceCases);
}

// Shared by the producer, replay, scheduling, the library and the unsigned export.
// A matching SHA and revision are necessary, but a summary alone is not proof.
function assess(run: RunFacts, node: NodeFacts, delivery: SavedTaskFiles, receipt: ArtifactVerification,
  owners: readonly string[] | null): DeliveryEvidence {
  if (receipt.rule !== 'nonempty-files-v1' || (run.artifactGate !== undefined && run.artifactGate !== receipt.rule) ||
      !Array.isArray(receipt.checks) || !receipt.checks.length ||
      receipt.checks.some(c => !c || typeof c.path !== 'string' ||
        (c.blocking !== undefined && typeof c.blocking !== 'boolean'))) return 'unverified';
  const required = receipt.checks.filter(c => c.blocking !== false);
  if (receipt.status === 'failed' && required.some(c => c.status === 'failed')) return 'failed';
  if (receipt.status !== 'passed' || required.some(c => c.status !== 'passed') || !owners ||
      !Array.isArray(node.deliverables) || !node.deliverables.length) return 'unverified';

  const presence = required.filter(c => c.field === undefined);
  const checked = new Map(presence.map(c => [c.path, c]));
  const files = new Map(delivery.files.map(file => [file.path, file.bytes]));
  const removals = new Set(delivery.removed);
  if (checked.size !== presence.length || checked.size !== node.deliverables.length ||
      files.size !== delivery.files.length || removals.size !== delivery.removed.length ||
      files.size + removals.size !== checked.size) return 'unverified';
  for (const item of node.deliverables) {
    if (typeof item?.path !== 'string' || !item.path) return 'unverified';
    const check = checked.get(item.path);
    if (!check || (item.kind !== undefined && item.kind !== 'file' && item.kind !== 'remove')) return 'unverified';
    checked.delete(item.path);
    if (item.kind === 'remove') {
      if (!removals.has(item.path) || files.has(item.path)) return 'unverified';
    } else {
      const bytes = files.get(item.path);
      if (!bytes || removals.has(item.path) || (check.bytes !== undefined && check.bytes !== bytes)) return 'unverified';
    }
  }

  const fields = required.filter(c => c.field !== undefined);
  const covers = (rule: ArtifactExpectation | AcceptanceCase) => {
    if (typeof rule.field !== 'string' || !rule.field || rule.equals === undefined ||
        (rule.check !== undefined && !['pointer', 'count', 'sum'].includes(rule.check))) return false;
    const found = fields.filter(c => c.path === rule.path && c.field === rule.field &&
      c.check === rule.check && c.expected === rule.equals &&
      c.scenario === ('scenario' in rule ? rule.scenario : undefined) &&
      c.blocking === ('blocking' in rule ? rule.blocking : undefined));
    return found.length === 1 && found[0]?.actual === rule.equals;
  };
  const rules: (ArtifactExpectation | AcceptanceCase)[] = (run.acceptanceCases ?? [])
    .filter((rule, i) => owners[i] === node.id && rule.blocking);
  if (run.artifactExpectation?.nodeId === node.id) rules.push(run.artifactExpectation);
  return fields.length === rules.length && rules.every(covers) ? 'passed' : 'unverified';
}

/** Validate a newly minted receipt before a node.completed event is written. */
export function candidatePassed(run: RunFacts, node: NodeFacts, delivery: SavedTaskFiles | undefined,
  receipt: ArtifactVerification): boolean {
  return !!receipt.commit && commitId.test(receipt.commit) && hasManifest(delivery) &&
    receipt.revision === delivery.revision && assess(run, node, delivery, receipt, ruleOwners(run)) === 'passed';
}

/** Resolve frozen rule ownership once for this snapshot; never cache across a retry or amendment. */
export function deliveryEvidenceFor(run: RunFacts): (node: NodeFacts) => DeliveryEvidence {
  const owners = ruleOwners(run);
  return node => {
    const receipt = node.verification;
    if (!receipt) return 'unverified';
    if ((receipt.commit && receipt.commit !== node.publishedCommit) ||
        (receipt.revision && receipt.revision !== node.delivery?.revision)) return 'stale';
    if (!receipt.commit || !receipt.revision || !hasPublishedDelivery(node)) return 'unverified';
    return assess(run, node, node.delivery, receipt, owners);
  };
}
