import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentUsageRow, OrchestratorEvent, RunFacts } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { AgentActivity } from '../src/agent-activity.js';
import { ModelPool } from '../src/model-pool.js';
import { deriveTokenUsage } from '../src/token-usage.js';
import { RunStore } from '../src/store.js';
import { buildApp } from '../src/app.js';

const at = '2026-12-12T12:00:00.000Z';
const runId = 'run-admission-test';
const agentId = 'workbuddy';
const task = (id: string) => ({ id, type: 'implement' as const, agentId, title: id, description: id,
  dependsOn: [], files: [], attempts: 0, maxAttempts: 3 });
const run: RunFacts = { id: runId, title: '测试', goal: '', summary: '', specVersion: 'v1', stage: 'execute',
  workspaceRoot: tmpdir(), createdAt: at, frozenAt: at, nodeOrder: ['a','b'], nodes: { a: task('a'), b: task('b') } };
const request = (nodeId: string): AgentRunRequest => ({ runId, nodeId, agentId, bin: 'fixture',
  argv: [], cwd: tmpdir(), policy: 'default', timeoutMs: 8000 });
const usage = (record: AgentUsageRow): OrchestratorEvent => ({ type: 'agent.usage', at, runId, record });
const pending: AgentUsageRow = { id: 'call-a', nodeId: 'a', title: 'a', agentId, startedAt: at, status: 'pending' };
const finish = '2026-12-12T12:00:04.000Z';
const completed: AgentUsageRow = { ...pending, status: 'completed', finishedAt: finish, tokens: { total: 25 } };

it.each(['abort','cancel','admit'])('observes the transport, not the waiting ticket: %s', async action => {
  const events: OrchestratorEvent[] = [];
  const activity = new AgentActivity(() => run, () => {}, undefined, {
    write: async (_, row) => { events.push(usage(row)); }, attempt: () => 1,
  });
  let release!: () => void;
  const transport = vi.fn(async (r: AgentRunRequest) => {
    if (r.nodeId === 'a') await new Promise<void>(resolve => { release = resolve; });
    return { ok: true, output: '', exitCode: 0 };
  });
  const pool = new ModelPool({ run: transport }, { total: 1, perModel: 1 }, () => undefined, () => {});
  const observed = activity.observe(pool, () => undefined, async () => undefined);
  const signal = new AbortController();
  const first = observed.run(request('a'), () => {});
  const second = observed.run({ ...request('b'), signal: signal.signal }, () => {});
  expect(pool.snapshot()).toMatchObject({ busy: 1, queued: 1 });
  expect(activity.entries).toMatchObject([{ nodeId: 'a', status: 'running' }]);
  expect(deriveTokenUsage(events).rows).toMatchObject([{ id: activity.entries[0]!.id, status: 'pending' }]);
  const barrier = new Date().toISOString();
  if (action === 'abort') signal.abort();
  if (action === 'cancel') await observed.cancel!({ runId, nodeId: 'b' });
  release();
  await first;
  const result = await second;
  expect(!!result.cancelled).toBe(action !== 'admit');
  const expected = action === 'admit' ? 2 : 1;
  expect(transport).toHaveBeenCalledTimes(expected);
  expect(deriveTokenUsage(events).tracked).toBe(expected);
  expect(activity.entries).toHaveLength(expected);
  if (expected === 2) expect(activity.entries[1]!.startedAt >= barrier).toBe(true);
  const live = activity.entries.map(({id, status}) => ({id, status}));
  activity.restore(run, events);
  expect(activity.entries).toMatchObject(live);
});

it('holds the slot after a rejected pending write and notifies after final persistence', async () => {
  let release!: () => void;
  const order: string[] = [];
  const activity = new AgentActivity(() => run, () => { order.push('notify'); }, undefined, {
    write: async (_, row) => {
      if (row.status === 'pending') throw new Error('journal busy');
      await Promise.resolve();
      order.push('saved:' + row.nodeId);
    },
    attempt: () => 1,
  });
  const pool = new ModelPool({ run: async r => {
    order.push('invoke:' + r.nodeId);
    if (r.nodeId === 'a') await new Promise<void>(resolve => { release = resolve; });
    return { ok:true, output:'', exitCode:0 };
  } }, { total:1, perModel:1 }, () => undefined, () => {});
  const observed = activity.observe(pool, () => undefined, async () => undefined);
  const first = observed.run(request('a'), () => {});
  const second = observed.run(request('b'), () => {});
  await new Promise(resolve => setImmediate(resolve));
  expect(pool.snapshot()).toMatchObject({ busy:1, queued:1 });
  expect(order).toEqual(['notify','invoke:a']);
  release();
  expect((await Promise.all([first,second])).every(r => r.ok)).toBe(true);
  expect(order).toEqual(['notify','invoke:a','saved:a','notify','notify','invoke:b','saved:b','notify']);
});

it.each(['delivery-only','business-failure','queue-cancel'])('reopens the real journal: %s', async scenario => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-admission-'));
  const logPath = join(root, 'events.jsonl');
  vi.stubEnv('AGENT_RUNNER', 'real');
  try {
    const store = await RunStore.open(logPath);
    const node = { runId, nodeId: 'a', at: finish };
    await store.emit({ type:'run.created', runId, at, run:{...run,workspaceRoot:root} });
    await store.emit({ ...node, at, type:'node.started' });
    if (scenario !== 'queue-cancel') {
      await store.emitAll([usage(pending), usage(completed), usage(pending)]);
    }
    if (scenario === 'business-failure') {
      await store.emit({ ...node, type:'node.failed', reason:'交付失败' });
    } else {
      if (scenario === 'delivery-only') await store.emit({ ...node, type:'node.published', commit:'a'.repeat(40), fingerprint:'test' });
      await store.emit({ ...node, type:'node.interrupted', reason:'停止' });
      if (scenario === 'delivery-only') await store.emitAll([
        { ...node, type:'node.started', restoring:true }, { ...node, type:'node.completed' },
      ]);
    }
    const transport = vi.fn(async () => ({ ok:true, output:'', exitCode:0 }));
    const host = await buildApp({ logPath, catalog:[], logger:false, runner:{ run:transport } });
    try {
      const response = await host.app.inject('/api/agents/activity?runId='+runId);
      expect(response.statusCode).toBe(200);
      const data = response.json();
      expect(data.active).toBe(0);
      expect(data.intervals).toMatchObject(scenario === 'queue-cancel' ? [] :
        [{ id:completed.id, status:'completed', startedAt:at, finishedAt:finish, nodeId:'a' }]);
      expect(data.tokenUsage.tracked).toBe(scenario === 'queue-cancel' ? 0 : 1);
      expect(transport).not.toHaveBeenCalled();
    } finally { await host.app.close(); }
  } finally { vi.unstubAllEnvs(); await rm(root, {recursive:true,force:true}); }
}, 20_000);
