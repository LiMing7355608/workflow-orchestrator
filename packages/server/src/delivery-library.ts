import type { AcceptanceCase, ArtifactExpectation, NodeFacts, RunFacts } from '@orchestrator/core';
import { acceptanceCaseOwners } from './field-check.js';
import type { RunStore } from './store.js';

const LIMIT = 500;
type Evidence = 'passed' | 'failed' | 'stale' | 'unverified';
type Entry = {
  runId: string; runTitle: string; nodeId: string; nodeTitle: string;
  commit: string; revision: string; at: string; fileCount: number; removedCount: number; evidence: Evidence;
};

// The saved receipt describes a particular task snapshot, not the current working tree,
// a later retry, an integrated ZIP, or a human approval.
function evidenceFor(run: RunFacts, node: NodeFacts, owners: readonly string[] | null): Evidence {
  const receipt = node.verification;
  if (!receipt) return 'unverified';
  if ((receipt.commit && receipt.commit !== node.publishedCommit) ||
      (receipt.revision && receipt.revision !== node.delivery?.revision)) return 'stale';
  if (!receipt.commit || !receipt.revision || receipt.rule !== 'nonempty-files-v1' ||
      (run.artifactGate !== undefined && run.artifactGate !== receipt.rule) ||
      !Array.isArray(receipt.checks) || !receipt.checks.length ||
      receipt.checks.some(check => !check || typeof check.path !== 'string' ||
        (check.blocking !== undefined && typeof check.blocking !== 'boolean'))) return 'unverified';

  const required = receipt.checks.filter(check => check.blocking !== false);
  if (receipt.status === 'failed' && required.some(check => check.status === 'failed')) return 'failed';
  if (receipt.status !== 'passed' || !required.length || required.some(check => check.status !== 'passed') ||
      !owners || !node.delivery || !Array.isArray(node.deliverables) || !node.deliverables.length) return 'unverified';

  // A partial or mismatched pass must not be promoted into a green badge.
  const presence = required.filter(c => c.field === undefined);
  const checked = new Map(presence.map(c => [c.path, c]));
  const files = new Map(node.delivery.files.map(file => [file.path, file.bytes]));
  const removals = new Set(node.delivery.removed);
  if (checked.size !== presence.length || checked.size !== node.deliverables.length) return 'unverified';
  for (const item of node.deliverables) {
    const check = checked.get(item.path);
    if (!check) return 'unverified';
    checked.delete(item.path);
    if (item.kind === 'remove') {
      if (!removals.has(item.path) || files.has(item.path)) return 'unverified';
    } else {
      const bytes = files.get(item.path);
      if (!bytes || removals.has(item.path) || (check.bytes !== undefined && check.bytes !== bytes)) return 'unverified';
    }
  }
  const covers = (rule: ArtifactExpectation | AcceptanceCase) => {
    if (typeof rule.field !== 'string' || !rule.field || rule.equals === undefined ||
        (rule.check !== undefined && !['pointer', 'count', 'sum'].includes(rule.check))) return false;
    const found = required.filter(c => c.path === rule.path && c.field === rule.field &&
      c.check === rule.check && c.expected === rule.equals &&
      c.scenario === ('scenario' in rule ? rule.scenario : undefined) &&
      c.blocking === ('blocking' in rule ? rule.blocking : undefined));
    return found.length === 1 && found[0]?.actual === rule.equals;
  };
  const expected = run.artifactExpectation;
  if (expected?.nodeId === node.id && (!node.deliverables.some(d => d.kind !== 'remove' && d.path === expected.path) ||
      !covers(expected))) return 'unverified';
  if (run.acceptanceCases?.some((rule, i) => owners[i] === node.id && rule.blocking && !covers(rule))) return 'unverified';
  return 'passed';
}

function ruleOwners(run: RunFacts, nodes: NodeFacts[]) {
  // Imported journals may predate validation of optional declarations.
  const rules = run.acceptanceCases ?? [];
  if (!Array.isArray(rules) || rules.some(rule => typeof rule?.path !== 'string' || typeof rule.blocking !== 'boolean') ||
      nodes.some(n => n.deliverables !== undefined && (!Array.isArray(n.deliverables) ||
        n.deliverables.some(item => typeof item?.path !== 'string' || !item.path)))) return null;
  return acceptanceCaseOwners(nodes, rules);
}

function published(run: RunFacts, node: NodeFacts, owners: readonly string[] | null): Entry | undefined {
  const { publishedCommit: commit, delivery, finishedAt, handoff } = node;
  if (node.type !== 'implement' || node.failureReason !== undefined || node.interruptedAt || node.publication ||
      typeof finishedAt !== 'string' || !Number.isFinite(Date.parse(finishedAt)) ||
      typeof commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit) ||
      typeof delivery?.revision !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(delivery.revision) ||
      !Array.isArray(delivery.files) || !Array.isArray(delivery.removed) ||
      delivery.fileCount !== delivery.files.length || (!delivery.fileCount && !delivery.removed.length) ||
      delivery.files.some(f => typeof f?.path !== 'string' || !f.path || !Number.isSafeInteger(f.bytes) || f.bytes < 0) ||
      delivery.removed.some(path => typeof path !== 'string' || !path)) return;
  // The review desk prefers the observed handoff. Never link to a different version there.
  if (handoff && (!handoff.observed ||
      (handoff.observed.publishedCommit !== undefined && handoff.observed.publishedCommit !== commit) ||
      (handoff.observed.delivery && handoff.observed.delivery.revision !== delivery.revision))) return;
  return {
    runId: run.id, runTitle: typeof run.title === 'string' ? run.title : run.id,
    nodeId: node.id, nodeTitle: typeof node.title === 'string' ? node.title : node.id,
    commit, revision: delivery.revision, at: new Date(finishedAt).toISOString(),
    fileCount: delivery.fileCount, removedCount: delivery.removed.length, evidence: evidenceFor(run, node, owners),
  };
}

function compare(a: Entry, b: Entry) {
  if (a.at !== b.at) return a.at > b.at ? -1 : 1;
  if (a.runId !== b.runId) return a.runId < b.runId ? -1 : 1;
  return a.nodeId === b.nodeId ? 0 : a.nodeId < b.nodeId ? -1 : 1;
}

// Reuse the exact same projection in the run detail; no global limit on one run.
export function* publishedForRun(store: RunStore, run: RunFacts): Generator<Entry> {
  if (!run.frozenAt || store.isUnavailable(run.id) || store.wasDeleted(run.id) || store.recoveryIssue(run.id)) return;
  const seen = new Set<string>(), duplicate = new Set<string>();
  for (const id of run.nodeOrder) {
    if (seen.has(id)) duplicate.add(id);
    seen.add(id);
  }
  const nodes = [...seen].flatMap(id => {
    const node = run.nodes[id];
    return node?.id === id ? [node] : [];
  });
  const owners = ruleOwners(run, nodes);
  for (const node of nodes) {
    if (duplicate.has(node.id)) continue;
    const item = published(run, node, owners);
    if (item) yield item;
  }
}

/** One read of the live replay projection. No event history, filesystem, Git or agent access. */
export function deliveryLibrary(store: RunStore, runner: 'mock' | 'real') {
  const items: Entry[] = [];
  let total = 0;
  for (const run of Object.values(store.snapshot.runs)) {
    for (const item of publishedForRun(store, run)) {
      total++;
      items.push(item);
      // Keep a bounded working set even for years of run history.
      if (items.length === LIMIT * 2) items.sort(compare).length = LIMIT;
    }
  }
  return {
    items: items.sort(compare).slice(0, LIMIT), total, runner,
    unavailableCount: store.unavailableRunIds().length, frozenCount: store.heldRunCount,
  };
}
