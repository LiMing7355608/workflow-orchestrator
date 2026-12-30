import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcceptanceCase, ArtifactVerification, NodeFacts, RunFacts } from '@orchestrator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { deliveryLibrary } from '../src/delivery-library.js';
import { RunStore } from '../src/store.js';

const at = '2026-11-30T12:00:00.000Z';
const commit = 'a'.repeat(40);
const path = 'private-result.json';
const delivery = { revision: 'v1', files: [{ path, bytes: 7 }], fileCount: 1, removed: [] };
const verification: ArtifactVerification = {
  rule: 'nonempty-files-v1', at, commit, revision: delivery.revision, status: 'passed',
  checks: [{ path, status: 'passed', bytes: 7, reason: 'private-reason' }],
};
function task(id: string, fields: Partial<NodeFacts> = {}): NodeFacts {
  return {
    id, type: 'implement', title: '任务 ' + id, description: 'private-description',
    files: [path], dependsOn: [], attempts: 0, maxAttempts: 2, deliverables: [{ path }],
    startedAt: at, finishedAt: at, publishedCommit: commit, delivery, verification, ...fields,
  };
}
function run(id: string, nodes: NodeFacts[], fields: Partial<RunFacts> = {}): RunFacts {
  return {
    id, title: '运行 ' + id, summary: 'private-summary', goal: 'private-goal', specVersion: 'v1.0',
    workspaceRoot: '', stage: 'execute', createdAt: at, frozenAt: at, nodeOrder: nodes.map(n => n.id),
    nodes: Object.fromEntries(nodes.map(n => [n.id, n])), ...fields,
  };
}
const created = (facts: RunFacts) => ({ type: 'run.created' as const, at, runId: facts.id, run: facts });

let dir: string;
let logPath: string;
beforeEach(async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  dir = await mkdtemp(join(tmpdir(), 'orch-library-'));
  logPath = join(dir, 'events.jsonl');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('交付版本库', () => {
  it('只读当前已发布版本；跨重启排除冻结、未载入、已删除的运行，重做后旧条目消失', async () => {
    const runner = { run: vi.fn() };
    for (const id of ['ready', 'held', 'offline', 'deleted']) {
      await mkdir(join(dir, id));
      const journal = JSON.stringify(created(run(id, [task('one')]))) + '\n';
      await writeFile(join(dir, id, 'events.jsonl'), journal + (id === 'held' ? 'bad-line\n' : ''));
    }
    await mkdir(join(dir, '.project-runs'));
    await writeFile(join(dir, '.project-runs', 'offline.json'), JSON.stringify({ workspaceRoot: join(dir, 'missing') }));
    await writeFile(join(dir, '.project-runs', 'deleted.json'), JSON.stringify({ deleted: true }));
    const { app, store } = await buildApp({ logPath, runner, logger: false });
    try {
      const historySize = store.history.length;
      const res = await app.inject('/api/deliveries');
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.json()).toEqual({
        items: [{
          runId: 'ready', runTitle: '运行 ready', generation:1, nodeId: 'one', nodeTitle: '任务 one',
          at, commit, revision: 'v1', fileCount: 1, removedCount: 0, evidence: 'passed',
        }],
        total: 1, runner: 'mock', unavailableCount: 1, frozenCount: 1,
      });
      expect(res.body).not.toContain('private-');
      expect((await app.inject('/api/runs/ready')).json().nodes[0].deliveryEvidence).toBe('passed');
      expect((await app.inject('/api/runs/held')).json().nodes[0].deliveryEvidence).toBeUndefined();
      expect(store.history.length).toBe(historySize);
      await store.emit({ type: 'node.reset', nodeId: 'one', runId: 'ready', reason: 'again', at });
      expect((await app.inject('/api/deliveries')).json()).toMatchObject({ items: [], total: 0 });
      expect((await app.inject('/api/runs/ready')).json().nodes[0].deliveryEvidence).toBeUndefined();
      expect(runner.run).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('候选、整合、恢复草稿和冲突交接不能冒充正式交付；保留纯删除和未验证记录', async () => {
    const store = await RunStore.open(logPath);
    await store.emit(created(run('draft', [task('draft')], { frozenAt: undefined })));
    await store.emit(created(run('r', [
      task('candidate', { failureReason: 'private-error' }),
      task('integration', { type: 'route', action: 'merge' }),
      task('prepared', { publication: { commit, fingerprint: 'private' } }),
      task('recovery', { delivery: undefined, recovery: delivery }),
      task('interrupted', { interruptedAt: at }),
      task('unbound', { publishedCommit: 'abc123' }),
      task('mismatch', { handoff: {
        version: 1, consumedInputs: [], declared: { writeFiles: [], deliverables: [], acceptance: [] },
        observed: { publishedCommit: commit, delivery: { ...delivery, revision: 'older' } },
      } }),
      task('removed', { deliverables: [{ path, kind: 'remove' }],
        delivery: { revision: 'v1', files: [], fileCount: 0, removed: [path] } }),
      task('unknown', { verification: undefined }),
    ])));
    const result = deliveryLibrary(store, 'real');
    expect(result.items.map(x => [x.nodeId, x.fileCount, x.removedCount, x.evidence])).toEqual([
      ['removed', 0, 1, 'passed'], ['unknown', 1, 0, 'unverified'],
    ]);
  });

  it('凭证须同时绑定提交和版本，缺失、失败、矛盾、过期分别处理且不把建议项视作阻断项', async () => {
    const store = await RunStore.open(logPath);
    const failed = { ...verification.checks[0]!, status: 'failed' as const };
    await store.emit(created(run('r', [
      task('sha', { verification: { ...verification, commit: 'b'.repeat(40) } }),
      task('rev', { verification: { ...verification, revision: 'older' } }),
      task('old', { verification: { ...verification, revision: undefined } }),
      task('empty', { verification: { ...verification, checks: [] } }),
      task('contradiction', { verification: { ...verification, checks: [failed] } }),
      task('failed', { verification: { ...verification, status: 'failed', checks: [failed] } }),
      task('advisory', { verification: { ...verification, checks: [...verification.checks, { ...failed, blocking: false }] } }),
    ])));
    expect(Object.fromEntries(deliveryLibrary(store, 'mock').items.map(x => [x.nodeId, x.evidence]))).toEqual({
      sha: 'stale', rev: 'stale', old: 'unverified', empty: 'unverified', contradiction: 'unverified',
      failed: 'failed', advisory: 'passed',
    });
  });

  it('冻结验收要求与检查方法、场景、实际值或归属不符时不显示通过', async () => {
    const store = await RunStore.open(logPath);
    const rule: AcceptanceCase = { path, scenario: 'private-test', check: 'count', field: '/rows', equals: 0, blocking: true };
    const field = {
      path, field: rule.field, check: rule.check, scenario: rule.scenario, blocking: true,
      status: 'passed' as const, reason: '', expected: 0, actual: 0,
    };
    const node = task('one', { verification: { ...verification, checks: [...verification.checks, field] } });
    for (const facts of [
      run('ok', [node], { acceptanceCases: [rule] }),
      run('changed', [node], { acceptanceCases: [{ ...rule, check: 'sum' }] }),
      run('renamed', [node], { acceptanceCases: [{ ...rule, scenario: 'different' }] }),
      run('fixed', [node], { artifactExpectation: { path, nodeId: node.id, field: 'total', equals: false } }),
      run('ambiguous', [node, task('two', { deliverables: [{ path: path.toUpperCase() }] })], { acceptanceCases: [rule] }),
      run('wrong', [task('one', { verification: { ...verification, checks: [...verification.checks, { ...field, actual: 1 }] } })],
        { acceptanceCases: [rule] }),
    ]) await store.emit(created(facts));
    const rows = deliveryLibrary(store, 'mock').items;
    expect(rows).toHaveLength(7);
    expect(rows.filter(x => x.evidence === 'passed').map(x => x.runId)).toEqual(['ok']);
  });

  it('不能仅凭建议项或损坏的检查明细报通过；单条异常不影响其他运行', async () => {
    const store = await RunStore.open(logPath);
    const invalid = [
      { ...verification, checks: [{ ...verification.checks[0], blocking: false }] },
      { ...verification, checks: [null] },
      { ...verification, checks: 'private-field' },
      { ...verification, checks: [{ ...verification.checks[0], bytes: 0 }] },
    ];
    const tasks = invalid.map((receipt, i) => task('old-' + i, { verification: receipt as ArtifactVerification }));
    tasks.push(task('broken', { delivery: { ...delivery, files: [null!] } }));
    tasks.push(task('duplicate'), task('duplicate'));
    await store.emit(created(run('legacy', tasks)));
    await store.emit(created(run('healthy', [task('current')])));
    const rows = deliveryLibrary(store, 'mock').items;
    expect(rows.map(x => x.nodeId)).toEqual(['current', 'old-0', 'old-1', 'old-2', 'old-3']);
    expect(rows.map(x => x.evidence)).toEqual(['passed', 'unverified', 'unverified', 'unverified', 'unverified']);
  });

  it('稳定返回最近 500 个节点并保留真实总数', async () => {
    const store = await RunStore.open(logPath);
    const nodes = Array.from({ length: 1001 }, (_, i) => task('n' + String(i).padStart(4, '0'))).reverse();
    nodes.push(task('latest', { finishedAt: '2026-11-30T15:00:00.000+01:00' }));
    await store.emit(created(run('r', nodes)));
    const result = deliveryLibrary(store, 'mock');
    expect(result.total).toBe(1002);
    expect(result.items).toHaveLength(500);
    expect(result.items[0]?.nodeId).toBe('latest');
    expect(result.items.at(-1)?.nodeId).toBe('n0498');
  });
  it('重放后运行、版本库与交接导出一致：总状态写通过但缺少必过项，不能放行', async () => {
    const revision = '01e250b5-882f-42af-a5be-9bcdedf01f4f';
    const integration: NodeFacts = {
      id:'merge', title:'integration', type:'route', action:'merge', description:'', dependsOn:['producer'],
      attempts:0, maxAttempts:1, files:[], finishedAt:at, mergedBranch:'fixture', delivery:{ ...delivery, revision },
    };
    const runner = { run: vi.fn() };
    const rule: AcceptanceCase = { path, field:'total', scenario:'金额', equals:10, blocking:true };
    const field = { path, field:rule.field, scenario:rule.scenario, blocking:true, expected:10, actual:10,
      status:'passed' as const, reason:'private-field' };
    const logs = ['complete', 'missing', 'stale'].map(id => created(run(id, [
      task('producer', { verification:{ ...verification, commit:id === 'stale' ? 'b'.repeat(40) : commit,
        checks:id === 'missing' ? verification.checks : [...verification.checks,field] } }),
      integration,
    ], { completedAt:at, artifactGate:'nonempty-files-v1', acceptanceCases:[rule] })));
    await writeFile(logPath, logs.map(log => JSON.stringify(log)).join('\n') + '\n');
    const { app, store } = await buildApp({ logPath, runner, logger:false });
    try {
      const count = store.history.length;
      const rows = (await app.inject('/api/deliveries')).json().items;
      for (const [id, evidence, exported] of [
        ['complete', 'passed', 'passed'], ['missing', 'unverified', 'unavailable'], ['stale', 'stale', 'not-current'],
      ]) {
        const url = '/api/runs/' + id;
        const node = (await app.inject(url)).json().nodes[0];
        expect(node.status).toBe(evidence === 'passed' ? 'completed' : 'failed');
        expect(node.deliveryEvidence).toBe(evidence);
        expect(rows.find((r: {runId:string}) => r.runId === id)?.evidence).toBe(evidence);
        const result = await app.inject(url+'/delivery-handoff?revision='+revision);
        expect(result.statusCode, result.body).toBe(200);
        expect(result.json().nodes[0].artifactCheck).toBe(exported);
        expect(result.body).not.toContain('private-');
      }
      expect(store.history.length).toBe(count);
      expect(runner.run).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});

it('same project V1 and V2 projections retain distinct run, generation, parent and exact delivery revision',async()=>{
 const store=await RunStore.open(logPath);
 const a=run('origin',[task('same')],{title:'同一项目'});
 const b=run('next',[task('same',{delivery:{...delivery,revision:'v2'}})],{title:'同一项目',
   iteration:{parentRunId:a.id,baseCommit:commit,generation:2}});
 await store.emit(created(a));await store.emit(created(b));
 const {items}=deliveryLibrary(store,'mock');
 expect(items.find(x=>x.runId===a.id)).toMatchObject({generation:1,revision:'v1'});
 expect(items.find(x=>x.runId===a.id)?.parentRunId).toBeUndefined();
 expect(items.find(x=>x.runId===b.id)).toMatchObject({generation:2,parentRunId:a.id,revision:'v2'});
});
