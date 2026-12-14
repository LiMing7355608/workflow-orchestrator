import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactVerification, NodeFacts, RunFacts } from '@orchestrator/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';

const at = '2026-12-12T12:00:00.000Z';
const commit = 'a'.repeat(40);
const path = 'private-result.json';
const iteration = { parentRunId: 'base', generation: 2, baseCommit: commit };
const verification: ArtifactVerification = {
  rule: 'nonempty-files-v1', status: 'passed', at, commit, revision: 'v1',
  checks: [{ path, reason: 'private-reason', status: 'passed', bytes: 7 }],
};
function task(id: string, fields: Partial<NodeFacts> = {}): NodeFacts {
  return {
    id, title: '任务 ' + id, description: 'private-description', type: 'implement',
    agentId: 'private-agent', nativeSessionId: 'private-session',
    files: [path], dependsOn: [], attempts: 1, maxAttempts: 2, startedAt: at, finishedAt: at,
    ...fields,
  };
}
function run(id: string, nodes = [task('one')], fields: Partial<RunFacts> = {}): RunFacts {
  return {
    id, title: '运行 ' + id, summary: 'private-summary', goal: 'private-goal', specVersion: 'v1.0',
    workspaceRoot: 'D:\\private-workspace\\demo', stage: 'execute', createdAt: at, frozenAt: at, pausedAt: at,
    nodeOrder: nodes.map(n => n.id), nodes: Object.fromEntries(nodes.map(n => [n.id, n])), ...fields,
  };
}
const created = (facts: RunFacts) => JSON.stringify({ type: 'run.created', at, runId: facts.id, run: facts }) + '\n';
let dir: string;
let service: Awaited<ReturnType<typeof buildApp>> | undefined;
beforeEach(async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  dir = await mkdtemp(join(tmpdir(), 'orch-compare-'));
});
afterEach(async () => {
  await service?.app.close();
  service = undefined;
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});
async function open(runs: RunFacts[]) {
  const logPath = join(dir, 'events.jsonl');
  const runner = { run: vi.fn() };
  await writeFile(logPath, runs.map(created).join(''));
  service = await buildApp({ logPath, runner, logger: false });
  return { ...service, runner };
}

const endpoint = '/api/runs/now/compare';
const pair = endpoint + '?baseline=base';
describe('运行对比：只读本地快照', () => {
  it('按直接上一版、后续、同源、会议和工作目录排序，不通过同名或空目录猜测关系', async () => {
    const { app } = await open([
      run('now', undefined, { iteration, sourceMeetingId: 'room' }),
      run('sibling', undefined, { iteration }), run('base'),
      run('new', undefined, { iteration: { ...iteration, parentRunId: 'now' } }),
      run('conference', undefined, { workspaceRoot: '/elsewhere', sourceMeetingId: 'room' }),
      run('neighbor', undefined, { workspaceRoot: 'd:/private-workspace/demo/' }),
      run('other', undefined, { title: '运行 now', workspaceRoot: 'D:\\other\\demo' }),
      run('legacy', undefined, { workspaceRoot: '' }), run('blank', undefined, { workspaceRoot: '' }),
    ]);
    const response = await app.inject(endpoint);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      candidates: ['base', 'new', 'sibling', 'conference', 'neighbor'].map((id, i) => ({
        id, title: '运行 ' + id, nodeCount: 1, status: 'paused', updatedAt: at,
        relation: ['parent', 'child', 'sibling', 'meeting', 'workspace'][i],
      })), truncated: false,
    });
    expect(response.body).not.toContain('private-');
    expect((await app.inject('/api/runs/legacy/compare')).json()).toEqual({ candidates: [], truncated: false });
    expect((await app.inject(endpoint + '?baseline=other')).statusCode).toBe(404);
  });

  it('保留状态、记录尝试数、同数量换依赖和改派，截断标签，不读取原文或重跑', async () => {
    const before = task('job', { dependsOn: ['a'] });
    const after = task('job', { dependsOn: ['b'], agentId: 'new-agent', attempts: 3, failureReason: 'private-error' });
    const { app, runner, store } = await open([
      run('base', [task('a'), task('b'), before, task('gone')]),
      run('now', [task('a'), task('b'), after, task('add', {
        title: 'C:\\private-dir\\file', interruptedAt: at, startedAt: undefined, finishedAt: undefined,
      })], { iteration, title: 'API_KEY=private-credential' }),
    ]);
    const original = JSON.stringify(store.snapshot);
    const length = store.history.length;
    const response = await app.inject(pair);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).not.toContain('private-');
    expect(response.body).not.toContain('new-agent');
    expect(response.body).not.toContain(commit);
    expect(response.json()).toMatchObject({
      relation: 'parent', rulesChanged: false,
      baseline: { id: 'base', completed: 4, failed: 0, attempts: 4, edges: 1, verified: 0 },
      current: { id: 'now', title: 'now', completed: 2, failed: 1, attempts: 6, edges: 1, verified: 0 },
      rows: [
        { nodeId: 'a', match: 'same', changes: [] }, { nodeId: 'b', match: 'same', changes: [] },
        { nodeId: 'job', match: 'changed', before: { status: 'completed' }, after: { status: 'failed' },
          changes: ['status', 'attempts', 'dependencies', 'assignment'] },
        { nodeId: 'add', match: 'added', after: { title: 'add', status: 'interrupted' } },
        { nodeId: 'gone', match: 'removed' },
      ],
    });
    expect(response.json().rows[3]).not.toHaveProperty('before');
    expect(response.json().rows[4]).not.toHaveProperty('after');
    expect((await app.inject(pair)).body).toBe(response.body);
    expect(JSON.stringify(store.snapshot)).toBe(original);
    expect(store.history).toHaveLength(length);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('不把复用 ID 的新定义当作回归，纯重排不产生虚假变动；区分冻结的规则算子', async () => {
    const rule = { check: 'count' as const, path, field: '/rows', equals: 1, blocking: true, scenario: 'private-case' };
    const stable = task('stable', { dependsOn: ['job', 'route'], files: ['a', 'b'], acceptance: ['x', 'y'] });
    const { app } = await open([
      run('base', [task('job', { deliverables: [{ path }] }), task('route', { type: 'route' }), stable],
        { acceptanceCases: [rule] }),
      run('now', [
        task('route', { type: 'route', action: 'merge' }),
        task('job', { deliverables: [{ path, kind: 'remove' }] }),
        { ...stable, dependsOn: ['route', 'job'], files: ['b', 'a'], acceptance: ['y', 'x'] },
      ], { acceptanceCases: [{ ...rule, check: 'sum' }] }),
    ]);
    const response = await app.inject(pair);
    expect(response.body).not.toContain('private-');
    expect(response.json()).toMatchObject({
      rulesChanged: true, rows: [
        { nodeId: 'route', match: 'replaced', changes: ['definition'] },
        { nodeId: 'job', match: 'replaced', changes: ['definition'] },
        { nodeId: 'stable', match: 'same', changes: [] },
      ],
    });
  });

  it('与交付版本库复用核验证据；过期版本、候选与缺回执均不计入通过', async () => {
    const good = task('job', { publishedCommit: commit, verification, deliverables: [{ path }],
      delivery: { revision: 'v1', files: [{ path, bytes: 7 }], fileCount: 1, removed: [] } });
    const { app } = await open([
      run('base', [good]),
      run('now', [
        { ...good, verification: { ...verification, revision: 'v0' } },
        { ...good, id: 'candidate', failureReason: 'private-error' },
        { ...good, id: 'missing', verification: undefined },
        { ...good, id: 'failed', verification: { ...verification, status: 'failed',
          checks: [{ path, reason: 'private-error', status: 'failed' }] } },
      ]),
    ]);
    expect((await app.inject(pair)).json()).toMatchObject({
      baseline: { verified: 1 }, current: { verified: 0 }, rows: [
        { nodeId: 'job', before: { verification: 'passed' }, after: { verification: 'stale' }, changes: ['verification'] },
        { nodeId: 'candidate', after: { verification: 'unverified' } },
        { nodeId: 'missing', after: { verification: 'unverified' } },
        { nodeId: 'failed', after: { verification: 'failed' } },
      ],
    });
  });

  it('两侧均拒绝不完整、已删除和不可用的记录；不接受多重参数、同一记录或歧义 ID', async () => {
    await mkdir(join(dir, 'held'));
    await writeFile(join(dir, 'held', 'events.jsonl'), created(run('held')) + 'broken-line\n');
    await mkdir(join(dir, '.project-runs'));
    await writeFile(join(dir, '.project-runs', 'offline.json'), JSON.stringify({ workspaceRoot: join(dir, 'missing') }));
    await writeFile(join(dir, '.project-runs', 'deleted.json'), JSON.stringify({ deleted: true }));
    const { app } = await open([
      run('now'), run('deleted'), run('offline'), run('draft', [], { frozenAt: undefined }),
      run('duplicate', [task('one'), task('one')]), run('badref', [task('x', { dependsOn: ['missing'] })]),
      run('huge', Array.from({ length: 501 }, (_, i) => task('n-' + i))),
    ]);
    expect((await app.inject(endpoint)).json()).toEqual({ candidates: [], truncated: false });
    for (const id of ['absent', 'held', 'deleted', 'offline', 'draft', 'duplicate', 'badref', 'constructor']) {
      for (const url of [endpoint + '?baseline=' + id, '/api/runs/' + id + '/compare?baseline=now']) {
        const response = await app.inject(url);
        expect(response.statusCode, url).toBe(404);
        expect(response.json()).toEqual({ error: 'unavailable' });
      }
    }
    for (const query of ['baseline=now', 'baseline=', 'baseline=a&baseline=b', 'baseline=../x', 'extra=1']) {
      expect((await app.inject(endpoint + '?' + query)).statusCode, query).toBe(400);
    }
    expect((await app.inject(endpoint + '?baseline=huge')).statusCode).toBe(413);
  });

  it('隔离旧日志中的可选字段损坏、无效时间与依赖环，不影响其他项目记录', async () => {
    const { app } = await open([
      run('now'), run('base'),
      run('badtime', undefined, { createdAt: 'broken', frozenAt: 'broken' }),
      run('badcases', undefined, { acceptanceCases: [null!] }),
      run('badfiles', [task('bad', { deliverables: [null!] })]),
      run('cycle', [task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })]),
    ]);
    expect((await app.inject(endpoint)).json().candidates).toMatchObject([{ id: 'base' }]);
    for (const id of ['badtime', 'badcases', 'badfiles', 'cycle']) {
      expect((await app.inject(endpoint + '?baseline=' + id)).statusCode).toBe(404);
    }
    expect((await app.inject(pair)).statusCode).toBe(200);
  });

  it('区分角色模型调整与任务定义变化，不输出模型名称', async () => {
    const { app } = await open([
      run('now', undefined, { roleModels: { implement: 'private-A' } }),
      run('base', undefined, { roleModels: { implement: 'private-B' } }),
    ]);
    const response = await app.inject(pair);
    expect(response.body).not.toContain('private-');
    expect(response.json().rows).toMatchObject([{ nodeId: 'one', match: 'changed', changes: ['assignment'] }]);
  });

  it('限制候选数量，保留明确的上一版；不因同组记录多而漏验关系', async () => {
    const { app } = await open([
      run('now', undefined, { iteration }), run('base'),
      ...Array.from({ length: 205 }, (_, i) => run('peer-' + i)),
    ]);
    const result = (await app.inject(endpoint)).json();
    expect(result.truncated).toBe(true);
    expect(result.candidates).toHaveLength(100);
    expect(result.candidates[0]).toMatchObject({ id: 'base', relation: 'parent' });
    expect((await app.inject(pair)).statusCode).toBe(200);
  });
});
