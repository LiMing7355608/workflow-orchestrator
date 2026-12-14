import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentUsageRow, OrchestratorEvent, RunFacts } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { createAgentEventRelay } from '@orchestrator/core';
import { AgentActivity, bindPlanningRelay } from '../src/agent-activity.js';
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
  const onCallStart = vi.fn();
  const second = observed.run({ ...request('b'), signal: signal.signal, onCallStart }, () => {});
  expect(onCallStart).not.toHaveBeenCalled();
  expect(pool.snapshot()).toMatchObject({ busy: 1, queued: 1 });
  expect(activity.entries).toMatchObject([{ nodeId: 'a', status: 'running' }]);
  const prior = usage({ ...completed, id: 'evicted' });
  const history = [prior, ...events];
  const scoped = activity.entriesForRun(run, history, deriveTokenUsage(history).rows);
  expect(scoped).toMatchObject([{ id: 'evicted', status: 'completed' }, { id: activity.entries[0]!.id, status: 'running' }]);
  expect(activity.entries).toHaveLength(1);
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
  expect(onCallStart).toHaveBeenCalledTimes(expected - 1);
  if (action === 'admit') {
    const id = activity.entries[1]!.id;
    expect(onCallStart).toHaveBeenCalledWith(id);
    expect(deriveTokenUsage(events).rows.find(row => row.id === id)).toMatchObject({ outputBinding: 'admission-v1' });
    expect(transport.mock.calls[1]![0].onCallStart).toBeUndefined();
  }
  expect(deriveTokenUsage(events).tracked).toBe(expected);
  expect(activity.entries).toHaveLength(expected);
  if (expected === 2) expect(activity.entries[1]!.startedAt >= barrier).toBe(true);
  const live = activity.entries.map(({id, status}) => ({id, status}));
  activity.restore(run, events);
  expect(activity.entries).toMatchObject(live);
});

it('binds planning and checking output at admission and replays late diagnostics only for their own check', async () => {
  const draft = { ...run, frozenAt: undefined, nodes: {}, nodeOrder: [] };
  const events: OrchestratorEvent[] = [{ type: 'plan.started', runId, agentId, at }];
  const activity = new AgentActivity(() => draft, () => {}, undefined, {
    write: async (_, row) => { events.push(usage(row)); }, attempt: () => undefined,
  });
  const relay = createAgentEventRelay({ now: () => at, emit: async e => { events.push(e); } }, { runId, agentId });
  const observed = activity.observe({ run: async input => {
    expect(input.onCallStart).toBeUndefined();
    relay.forward([{ kind: 'text', text: input.nodeId }]);
    return { ok: true, output: '', exitCode: 0 };
  } }, () => undefined, async () => undefined);
  const runner = bindPlanningRelay(observed, relay);
  for (const role of ['plan', 'check-first', 'check-second']) {
    if (role !== 'plan') events.push({ type: 'plan.checking', at, runId, agentId });
    await runner.run(request(role), () => {});
  }
  await relay.flush();
  const ids = activity.entries.map(row => row.id);
  expect(new Set(ids).size).toBe(3);
  expect(events.filter(e => e.type === 'agent.output').map(e => e.callId)).toEqual(ids);
  const error = { type: 'agent.output', kind: 'error', at, runId, agentId, chunk: 'first error' } as const;
  events.push({ ...error, callId: ids[1] }, { ...error, callId: ids[2], agentId: 'other' },
    { ...error, callId: ids[2], nodeId: 'other' }, { ...error, callId: ids[2], kind: 'thinking' },
    { ...error, chunk: 'legacy noise' });
  activity.restore(draft, events);
  expect(activity.entries.find(r => r.id === ids[1])).toMatchObject({ role: 'check', progress: 'first error' });
  expect(activity.entries.find(r => r.id === ids[2])?.progress).toBeUndefined();
  expect(activity.entries.find(r => r.id === ids[0])?.role).toBe('plan');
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

it('scopes admitted public output by ledger identity across a same-ms reset and restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-call-'));
  try {
    const logPath = join(root, 'events.jsonl');
    const store = await RunStore.open(logPath);
    const output = { type:'agent.output', runId, nodeId:'a', at, agentId, kind:'text', chunk:'first', callId:'one' } as const;
    const record = (id:string) => usage({...completed,id,outputBinding:'admission-v1'});
    await store.emitAll([
      { type:'run.created', runId, at, run:{...run,workspaceRoot:root} },
      record('one'), output, {...output,kind:'thinking',chunk:'private'},
      {...output,agentId:'other',chunk:'wrong'}, {...output, nodeId:'b', chunk:'wrong'},
      {...output,kind:'tool',chunk:'raw args',toolCallId:'secret'},
      {...output,kind:'tool',chunk:'raw args',toolName:'PowerShell',toolCallId:'tool-a',toolPhase:'tool_completed',
        toolEvidence: {source:'codebuddy',operation:'shell',command:'Get-Content'}},
      { type:'node.reset', runId, at, nodeId:'a',reason:'retry' },
      record('two'), {...output,callId:'two',chunk:'second'}, usage(completed), {...output,callId:undefined,chunk:'legacy'},
      record('empty'), record('large'), {...output,callId:'large',chunk:'x'.repeat(128001)},
    ]);
    const { app } = await buildApp({ logPath, catalog:[], logger:false });
    try {
      const read = (id:string,node='a',run=runId) => app.inject('/api/runs/'+run+'/nodes/'+node+'/calls/'+id);
      const one = await read('one');
      expect(one.statusCode).toBe(200);
      expect(one.json().events.map((e:{message:string}) => e.message)).toEqual(['first','工具调用','调用工具 PowerShell']);
      expect(one.json().events[2].toolEvidence).toEqual({source:'codebuddy',operation:'shell',command:'Get-Content'});
      expect(one.body).not.toMatch(/secret|private|wrong|second|legacy|raw args|toolCallId/);
      expect((await read('two')).json().events).toMatchObject([{callId:'two',message:'second'}]);
      expect((await read('call-a')).json()).toMatchObject({binding:'unassigned',events:[]});
      expect((await read('empty')).json()).toMatchObject({binding:'admission-v1',events:[],truncated:false});
      expect((await read('large')).json()).toMatchObject({truncated:true});
      expect((await read('one','b')).statusCode).toBe(404);
      expect((await read('one','a','other')).statusCode).toBe(404);
      expect((await read('absent')).statusCode).toBe(404);
    } finally { await app.close(); }
  } finally { await rm(root,{ recursive:true, force:true }); }
});
