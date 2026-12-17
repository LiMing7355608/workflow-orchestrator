import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { deliveryEvidenceFor, hasPublishedDelivery, type NodeFacts, type RunFacts } from '@orchestrator/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Meetings } from './meetings.js';
import { projectRunPath } from './project-files.js';
import type { RunStore } from './store.js';

type Mode = NonNullable<RunFacts['meetingHandoff']>['mode'];
type Current = 'same' | 'changed' | 'unknown';
type Room = ReturnType<Meetings['get']>;
const maxBytes = 4 * 1024 * 1024;
const safeId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const text = (max: number) => z.string().min(1).max(max);
const snapshotSchema = z.object({
  mode: z.enum(['confirmed', 'trial', 'early']).optional(),
  meetings: z.array(z.object({
    meetingId: safeId, title: text(100), checkedAt: z.string().datetime(), review: z.unknown(),
  })).min(1).max(32),
});

// Validate just the public projection. In particular, never echo evidence bodies, model
// replies, issue sources, prompts or the unfiltered file into a run/preview response.
const reviewSchema = z.object({
  number: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  issues: z.array(z.object({
    id: text(140), title: text(100), impact: z.enum(['blocking', 'material', 'minor']).optional(),
  })).max(128).default([]),
  openIssueIds: z.array(text(140)).max(128).optional(),
  plan: z.object({
    tasks: z.array(z.object({
      id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
      title: text(130), owner: text(100), state: z.enum(['ready', 'conditional']),
      issueIds: z.array(text(140)).max(40), artifacts: z.array(text(500)).min(1).max(10),
      acceptance: z.array(z.object({ procedure: text(1100), expected: text(1100) })).min(1).max(8),
    })).min(1).max(36),
  }).optional(),
});

function visible(store: RunStore, id: string) {
  return Object.hasOwn(store.snapshot.runs, id) && store.snapshot.runs[id]?.id === id &&
    !store.wasDeleted(id) && !store.isUnavailable(id) && !store.recoveryIssue(id);
}

// This is a candidate, not proof: the room must also match the trace's mode, id and
// current revision. Do not let an early handoff obscure a subsequent formal run.
export function decisionRunFor(store: RunStore, meetingId: string) {
  let latest: RunFacts | undefined;
  let priority = 0;
  for (const run of Object.values(store.snapshot.runs)) {
    if (run.sourceMeetingId !== meetingId && !run.sourceMeetingIds?.includes(meetingId)) continue;
    if (run.id.startsWith('run-early-') || run.meetingHandoff?.mode === 'early' ||
        run.meetingHandoff?.mode === 'trial' || !visible(store, run.id)) continue;
    const rank = run.sourceMeetingId !== meetingId ? 1 : run.meetingHandoff?.mode === 'formal' ? 3 : 2;
    if (!latest || rank > priority || (rank === priority && run.createdAt > latest.createdAt)) {
      latest = run;
      priority = rank;
    }
  }
  return latest?.id;
}

function currentReview(room: Room | undefined, entry: z.infer<typeof snapshotSchema>['meetings'][number],
  revision: number, mode: Mode): Current {
  if (!room) return 'unknown';
  // JSON persistence drops undefined fields. Compare all frozen review content, not
  // just the round number: edits and adjudication can happen within a single round.
  if (!room.focused || room.title !== entry.title || room.revision !== revision || room.reportStale ||
      !isDeepStrictEqual(JSON.parse(JSON.stringify(room.focused)), entry.review)) return 'changed';
  if (mode === 'early') return room.updatedAt === entry.checkedAt ? 'same' : 'changed';
  return room.runHandoff === (mode === 'trial' ? 'trial' : 'confirmed') ? 'same' : 'changed';
}

function relative(path: string) {
  return !/[\\:*?"<>|\p{Cc}\p{Cf}]/u.test(path) && path.split('/').every(segment =>
    !!segment && segment !== '.' && segment !== '..' && !/[. ]$/.test(segment));
}

function linksFor(run: RunFacts, mentions: Map<string, number>) {
  const owners = new Map<string, { node: NodeFacts; path: string } | null>();
  const assess = deliveryEvidenceFor(run);
  if (run.frozenAt && run.nodeOrder.length <= 500) {
    for (const id of run.nodeOrder) {
      const node = run.nodes[id];
      if (!node || node.id !== id || node.type !== 'implement') continue;
      for (const file of node.deliverables ?? []) {
        const key = file.path.toLowerCase();
        // Case variants collide on Windows. Never bind by title, node id, basename,
        // a deletion, or a path also promised by a second task.
        owners.set(key, owners.has(key) || (file.kind && file.kind !== 'file') ? null : { node, path: file.path });
      }
    }
  }
  function evidence(node: NodeFacts, path: string) {
    const receipt = node.verification;
    if (!hasPublishedDelivery(node) || receipt?.rule !== 'nonempty-files-v1' ||
        receipt.commit !== node.publishedCommit || receipt.revision !== node.delivery.revision ||
        !node.delivery.files.some(file => file.path === path) || !Array.isArray(receipt.checks)) return;
    const checks = receipt.checks.filter(check => check?.path === path);
    const version = { commit: node.publishedCommit, revision: node.delivery.revision };
    if (checks.some(check => check.status === 'failed')) return { ...version, status: 'failed' as const };
    if (checks.length && checks.every(check => check.status === 'passed') && assess(node) === 'passed')
      return { ...version, status: 'passed' as const };
  }
  return (path: string) => {
    const key = path.toLowerCase(), match = owners.get(key);
    if (!match || match.path !== path || mentions.get(key) !== 1 || !safeId.safeParse(match.node.id).success) return [];
    return [{ nodeId: match.node.id, path, evidence: evidence(match.node, path) }];
  };
}

async function trace(run: RunFacts, root: string | undefined, meetings: Meetings) {
  const pin = run.meetingHandoff;
  const missing = { runId: run.id, mode: pin?.mode, meetings: [], unavailable: true };
  const sources = new Set(run.sourceMeetingIds);
  if (run.sourceMeetingId) sources.add(run.sourceMeetingId);
  if (!sources.size) return { runId: run.id, mode: 'interview', meetings: [], unavailable: false };
  if (!root) return missing;
  const path = await projectRunPath(root, run.id, 'meeting-handoff.json');
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes) return missing;
  const bytes = await readFile(path);
  if (bytes.length > maxBytes || (pin && createHash('sha256').update(bytes).digest('hex') !== pin.hash)) return missing;
  const snapshot = snapshotSchema.parse(JSON.parse(bytes.toString('utf8')));
  const mode = snapshot.mode === 'confirmed' ? 'formal' : snapshot.mode ?? 'interview';
  if (pin && pin.mode !== mode) return missing;
  const ids = new Set(snapshot.meetings.map(m => m.meetingId));
  if (ids.size !== snapshot.meetings.length || snapshot.meetings.some(m => !sources.has(m.meetingId)) ||
      (run.sourceMeetingId && !ids.has(run.sourceMeetingId))) return missing;
  const mentions = new Map<string, number>();
  const rows = snapshot.meetings.flatMap(entry => {
    const { meetingId, title, checkedAt } = entry;
    const parsed = reviewSchema.safeParse(entry.review);
    if (!parsed.success || (!parsed.data.plan && mode !== 'early')) return [];
    const review = parsed.data, tasks = review.plan?.tasks ?? [];
    if (new Set(tasks.map(t => t.id)).size !== tasks.length) return [];
    let room: Room | undefined;
    try { room = meetings.get(meetingId); } catch { /* A deleted room cannot replace a frozen review. */ }
    const current = currentReview(room, entry, review.revision, mode);
    // Legacy runs have no journal digest. Never promote a changed or absent source
    // to trusted history solely because its current file happens to have the same id.
    if (!pin && (current !== 'same' || checkedAt !== room?.updatedAt)) return [];
    const gates = new Set<string>();
    const issues = review.issues.map(({ id, title, impact }) => {
      const open = review.openIssueIds?.includes(id) ?? impact !== 'minor';
      if (open && impact !== 'minor') gates.add(id);
      return { id, title, open };
    });
    const projected = tasks.map(task => {
      const artifacts = [...new Set(task.artifacts.filter(relative))];
      for (const file of artifacts) {
        const key = file.toLowerCase();
        mentions.set(key, (mentions.get(key) ?? 0) + 1);
      }
      const state = task.issueIds.some(id => gates.has(id)) ? 'conditional' as const : task.state;
      return { ...task, state, issueIds: [...new Set(task.issueIds)], artifacts };
    });
    return [{ meetingId, title, checkedAt, current, round: review.number, issues, tasks: projected }];
  });
  const unavailable = rows.length !== sources.size;
  const link = linksFor(run, mentions);
  return { runId: run.id, mode, unavailable, meetings: rows.map(row => ({
    ...row, tasks: row.tasks.map(task => ({ ...task, links: unavailable ? [] : task.artifacts.flatMap(link) })),
  })) };
}

export function registerMeetingTrace(app: FastifyInstance, store: RunStore, meetings: Meetings, id: z.ZodString) {
  app.get<{ Params: { id: string } }>('/api/runs/:id/meeting-trace', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const key = request.params.id;
    if (!id.safeParse(key).success || !z.object({}).strict().safeParse(request.query).success)
      return reply.code(400).send({ error: 'invalid' });
    const run = store.snapshot.runs[key];
    if (!run || !visible(store, key)) return reply.code(404).send({ error: 'unavailable' });
    try {
      const result = await trace(run, store.projectWorkspace(key), meetings);
      if (!visible(store, key)) return reply.code(404).send({ error: 'unavailable' });
      return result;
    } catch {
      return { runId: key, mode: run.meetingHandoff?.mode, meetings: [], unavailable: true };
    }
  });
}
