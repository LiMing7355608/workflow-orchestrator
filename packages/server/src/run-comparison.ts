import { posix, win32 } from 'node:path';
import { deriveNodeStatus, deriveRunStatus, deriveUpdatedAt, type NodeFacts, type RunFacts } from '@orchestrator/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { publishedForRun } from './delivery-library.js';
import type { RunStore } from './store.js';

const MAX_CANDIDATES = 100;
const MAX_NODES = 500;
const MAX_EDGES = 10_000;
const relationOrder = { parent: 0, child: 1, sibling: 2, meeting: 3, workspace: 4 };
type Relation = keyof typeof relationOrder;

// Only short display labels. Never fall back to a goal, a model reply or a file name.
function label(title: string, id: string): string {
  if (typeof title !== 'string' || title.length > 512 ||
      /[\\/\p{Cc}\p{Cf}<>]|[a-z0-9_-]{32}|(?:sk-|gh[pousr]_|github_pat_|bearer\s|authorization|password|secret|token|api[-_ ]?key|密钥|密码)\s*[:=：]?\s*\S/iu.test(title)) return id;
  const text = [...title.trim()];
  return text.length > 80 ? text.slice(0, 79).join('') + '…' : text.join('') || id;
}

// Compare recorded absolute directories, not a basename, cwd, or a guessed default.
// No disk access: an old project may no longer be mounted on this computer.
function directory(root: string) {
  if (typeof root !== 'string' || !root || root.includes('\0') || /(^|[\\/])\.\.?([\\/]|$)/.test(root)) return;
  const path = root.startsWith('/') ? posix : win32;
  if (!path.isAbsolute(root) || (path === win32 && !/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(root))) return;
  const value = path.normalize(root);
  if (value === path.parse(value).root) return;
  return value.replace(/^[a-z]:/, drive => drive.toUpperCase()).replace(/[\\/]$/, '');
}

function relation(run: RunFacts, other: RunFacts, id: z.ZodString): Relation | undefined {
  if (run.id === other.id) return;
  const a = run.iteration?.parentRunId, b = other.iteration?.parentRunId;
  const here = directory(run.workspaceRoot), there = directory(other.workspaceRoot);
  if (!here || !there || here === there) {
    if (a === other.id && b !== run.id) return 'parent';
    if (b === run.id && a !== other.id) return 'child';
    if (a && a === b && a !== run.id && a !== other.id && id.safeParse(a).success) return 'sibling';
  }
  if (run.sourceMeetingId && run.sourceMeetingId === other.sourceMeetingId &&
      id.safeParse(run.sourceMeetingId).success) return 'meeting';
  if (here && here === there) return 'workspace';
}

function visible(store: RunStore, key: string): RunFacts | undefined {
  const runs = store.snapshot.runs;
  if (!Object.hasOwn(runs, key) || store.isUnavailable(key) || store.wasDeleted(key) || store.recoveryIssue(key)) return;
  const run = runs[key];
  // An unconfirmed plan has no comparable graph. It must not look like all tasks were deleted.
  return run?.id === key && run.frozenAt ? run : undefined;
}

const validStamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const stringList = (value: unknown) => Array.isArray(value) && value.every(v => typeof v === 'string');

// A shard may predate planner validation. Check the graph itself, not just the list's length.
function hasCycle(run: RunFacts): boolean {
  const active = new Set<string>(), done = new Set<string>();
  function visit(id: string): boolean {
    if (active.has(id)) return true;
    if (done.has(id)) return false;
    active.add(id);
    if (run.nodes[id]!.dependsOn.some(visit)) return true;
    active.delete(id);
    done.add(id);
    return false;
  }
  return run.nodeOrder.some(visit);
}

function validateGraph(run: RunFacts, id: z.ZodString): 'too_large' | 'unavailable' | undefined {
  if (!Array.isArray(run.nodeOrder) || !run.nodeOrder.length || !run.nodes) return 'unavailable';
  if (run.nodeOrder.length > MAX_NODES) return 'too_large';
  if (!validStamp(run.createdAt) || !validStamp(run.frozenAt) ||
      (run.acceptanceCases !== undefined && (!Array.isArray(run.acceptanceCases) ||
        run.acceptanceCases.some(c => typeof c?.path !== 'string' || typeof c.field !== 'string' ||
            typeof c.blocking !== 'boolean')))) return 'unavailable';
  const keys = new Set(run.nodeOrder);
  if (keys.size !== run.nodeOrder.length || keys.size !== Object.keys(run.nodes).length) return 'unavailable';
  let edges = 0;
  for (const key of keys) {
    const n = run.nodes[key];
    if (!id.safeParse(key).success || !Object.hasOwn(run.nodes, key) || !n || n.id !== key ||
        !['implement', 'review', 'approval', 'route'].includes(n.type) ||
        !Number.isSafeInteger(n.attempts) || n.attempts < 0 || n.attempts > Number.MAX_SAFE_INTEGER / MAX_NODES ||
        !Array.isArray(n.dependsOn) || !stringList(n.files) ||
        (n.acceptance !== undefined && !stringList(n.acceptance)) ||
        (n.deliverables !== undefined && (!Array.isArray(n.deliverables) ||
          n.deliverables.some(item => typeof item?.path !== 'string' || !item.path)))) return 'unavailable';
    edges += n.dependsOn.length;
    if (edges > MAX_EDGES) return 'too_large';
    if (new Set(n.dependsOn).size !== n.dependsOn.length ||
        n.dependsOn.some(dep => dep === key || !keys.has(dep))) return 'unavailable';
  }
  if (hasCycle(run) || !validStamp(deriveUpdatedAt(run))) return 'unavailable';
}

function summary(run: RunFacts) {
  return {
    id: run.id, title: label(run.title, run.id), status: deriveRunStatus(run),
    updatedAt: new Date(deriveUpdatedAt(run)).toISOString(), nodeCount: run.nodeOrder.length,
  };
}

type Candidate = ReturnType<typeof summary> & { relation: Relation };
function sortCandidates(a: Candidate, b: Candidate) {
  return relationOrder[a.relation] - relationOrder[b.relation] ||
    b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

function candidatesFor(store: RunStore, run: RunFacts, id: z.ZodString) {
  const candidates: Candidate[] = [];
  let total = 0;
  for (const key in store.snapshot.runs) {
    const other = visible(store, key);
    if (!other || !id.safeParse(key).success) continue;
    const kind = relation(run, other, id);
    if (!kind || validateGraph(other, id)) continue;
    candidates.push({ ...summary(other), relation: kind });
    total++;
    if (candidates.length === 2 * MAX_CANDIDATES) candidates.sort(sortCandidates).length = MAX_CANDIDATES;
  }
  return { candidates: candidates.sort(sortCandidates).slice(0, MAX_CANDIDATES), truncated: total > MAX_CANDIDATES };
}

// IDs only align rows. Detect reused IDs by comparing declarations locally. Neither
// declarations nor their hashes leave this process. Declaration order isn't meaningful.
function definition(n: NodeFacts) {
  return JSON.stringify([
    n.type, n.action, n.title, n.description, n.maxAttempts, [...n.files].sort(), [...(n.acceptance ?? [])].sort(),
    (n.deliverables ?? []).map(d => JSON.stringify([d.path, d.kind ?? 'file', d.description])).sort(),
  ]);
}

function rules(run: RunFacts) {
  const entry = run.artifactExpectation;
  return JSON.stringify([
    run.artifactGate, run.applicationGate, run.requireDeliverables ?? false,
    entry && [entry.nodeId, entry.path, entry.field, entry.check, entry.equals],
    (run.acceptanceCases ?? []).map(c =>
      JSON.stringify([c.path, c.field, c.check, c.equals, c.scenario, c.blocking])).sort(),
  ]);
}

function snapshot(store: RunStore, run: RunFacts) {
  const evidence = new Map(Array.from(publishedForRun(store, run), item => [item.nodeId, item.evidence] as const));
  const side = { ...summary(run), completed: 0, failed: 0, attempts: 0, edges: 0, verified: 0 };
  const nodes = new Map(run.nodeOrder.map(id => {
    const n = run.nodes[id]!;
    const status = deriveNodeStatus(run, n);
    const verification = evidence.get(id) ?? 'unverified';
    if (verification === 'passed') side.verified++;
    if (status === 'completed') side.completed++;
    if (status === 'failed') side.failed++;
    side.attempts += n.attempts;
    side.edges += n.dependsOn.length;
    return [id, {
      title: label(n.title, id), type: n.type, attempts: n.attempts, dependencies: n.dependsOn.length, verification,
      status: n.interruptedAt && (status === 'pending' || status === 'ready') ? 'interrupted' as const : status,
    }] as const;
  }));
  return { side, nodes };
}

function assignmentChanged(a: NodeFacts, b: NodeFacts, base: RunFacts, target: RunFacts) {
  if (a.agentId !== b.agentId || a.executor !== b.executor) return true;
  if (a.type === b.type && (a.type === 'implement' || a.type === 'review') &&
      base.roleModels?.[a.type] !== target.roleModels?.[a.type]) return true;
  // Missing dispatch records are common for old or not-yet-started tasks.
  return a.dispatch && b.dispatch && (a.dispatch.agentId !== b.dispatch.agentId ||
    a.dispatch.requestedModel !== b.dispatch.requestedModel);
}

function compare(store: RunStore, run: RunFacts, other: RunFacts, kind: Relation) {
  const old = snapshot(store, other), next = snapshot(store, run);
  const rows = Array.from(new Set([...run.nodeOrder, ...other.nodeOrder]), nodeId => {
    const a = other.nodes[nodeId], b = run.nodes[nodeId];
    const before = old.nodes.get(nodeId), after = next.nodes.get(nodeId);
    const changes: string[] = [];
    if (a && b && before && after) {
      if (definition(a) !== definition(b)) changes.push('definition');
      if (before.status !== after.status) changes.push('status');
      if (a.attempts !== b.attempts) changes.push('attempts');
      if ([...a.dependsOn].sort().join(',') !== [...b.dependsOn].sort().join(',')) changes.push('dependencies');
      if (assignmentChanged(a, b, other, run)) changes.push('assignment');
      if (before.verification !== after.verification) changes.push('verification');
    }
    const match = !before ? 'added' : !after ? 'removed' : changes.includes('definition') ? 'replaced' :
      changes.length ? 'changed' : 'same';
    return { nodeId, match, before, after, changes };
  });
  return { relation: kind, baseline: old.side, current: next.side, rulesChanged: rules(run) !== rules(other), rows };
}

export function registerRunComparison(app: FastifyInstance, store: RunStore, id: z.ZodString) {
  const query = z.object({ baseline: id.optional() }).strict();
  app.get<{ Params: { id: string } }>('/api/runs/:id/compare', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = query.safeParse(request.query);
    const key = request.params.id;
    if (!id.safeParse(key).success || !parsed.success || parsed.data.baseline === key)
      return reply.code(400).send({ error: 'invalid' });
    const run = visible(store, key);
    const baseline = parsed.data.baseline;
    const other = baseline && visible(store, baseline);
    const kind = run && other && relation(run, other, id);
    if (!run || (baseline && (!other || !kind))) return reply.code(404).send({ error: 'unavailable' });
    const problem = validateGraph(run, id) ?? (other ? validateGraph(other, id) : undefined);
    if (problem) return reply.code(problem === 'too_large' ? 413 : 404).send({ error: problem });
    return other && kind ? compare(store, run, other, kind) : candidatesFor(store, run, id);
  });
}
