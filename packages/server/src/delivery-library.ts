import { projectLineage } from './run-lineage.js';
import { deliveryEvidenceFor, hasPublishedDelivery, type DeliveryEvidence, type NodeFacts, type RunFacts } from '@orchestrator/core';
import type { RunStore } from './store.js';

const LIMIT = 500;
type Entry = {
  runId: string; runTitle: string; generation: number; parentRunId?: string; nodeId: string; nodeTitle: string;
  commit: string; revision: string; at: string; fileCount: number; removedCount: number; evidence: DeliveryEvidence;
};

function published(run: RunFacts, node: NodeFacts, evidence: ReturnType<typeof deliveryEvidenceFor>): Entry | undefined {
  if (!hasPublishedDelivery(node)) return;
  const { publishedCommit: commit, delivery, finishedAt } = node;
  return {
    runId: run.id, runTitle: typeof run.title === 'string' ? run.title : run.id,
    generation:run.iteration?.generation??1,...(run.iteration?{parentRunId:run.iteration.parentRunId}:{}),
    nodeId: node.id, nodeTitle: typeof node.title === 'string' ? node.title : node.id,
    commit, revision: delivery.revision, at: new Date(finishedAt).toISOString(),
    fileCount: delivery.fileCount, removedCount: delivery.removed.length, evidence: evidence(node),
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
  const evidence = deliveryEvidenceFor(run);
  const edition = projectLineage(run,store.snapshot.runs);
  for (const node of nodes) {
    if (duplicate.has(node.id)) continue;
    const item = published(run, node, evidence);
    if (item) yield {...item, runTitle:edition.title || item.runTitle};
  }
}

/** One read of the live replay projection. No event history, filesystem, Git or agent access. */
export function deliveryLibrary(store: RunStore, runner: 'mock' | 'real',historical:ReadonlyMap<string,RunFacts>=new Map()) {
  const items: Entry[] = [];
  let total = 0;
  for (const run of Object.values(store.snapshot.runs)) {
    for (const item of publishedForRun(store,historical.get(run.id)??run)) {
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
