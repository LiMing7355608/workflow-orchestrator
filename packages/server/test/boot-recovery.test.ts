import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSeedEvents } from '../src/seed.js';
import { deriveRunStatus } from '@orchestrator/core';
import { buildApp } from '../src/app.js';

const AT = '2026-11-16T00:00:00.000Z';
const RUN_ID = 'run-boot';

let cleanup: string | undefined;

// Recovery replays the journal; it does not depend on installed CLI versions.
beforeEach(() => vi.stubEnv('AGENT_RUNNER', 'mock'));

afterEach(async () => {
  vi.unstubAllEnvs();
  if (cleanup) {
    await rm(cleanup, { recursive: true, force: true }).catch(() => {});
    cleanup = undefined;
  }
});

async function tempLogPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orch-boot-'));
  cleanup = dir;
  return join(dir, 'events.jsonl');
}

/**
 * 造一个「事实说在跑、实际没进程」的场景：直接发 node.started 而不发完成，
 * 然后关掉应用——相当于上一轮服务带着在跑的节点被硬杀。
 */
async function seedStaleRun(logPath: string): Promise<void> {
  const { app, store } = await buildApp({ logPath });
  await store.emit({
    type: 'run.created',
    at: AT,
    runId: RUN_ID,
    run: {
      id: RUN_ID,
      title: '重启自愈用例',
      summary: '',
      goal: '验证启动自愈',
      workspaceRoot: '/tmp/target-repo',
      specVersion: 'v1.0',
      stage: 'execute',
      createdAt: AT,
      frozenAt: AT,
      nodeOrder: ['impl-a'],
      nodes: {
        'impl-a': {
          id: 'impl-a',
          type: 'implement',
          title: '甲实现',
          description: '',
          dependsOn: [],
          files: [],
          agentId: 'claude',
          attempts: 0,
          maxAttempts: 3,
        },
      },
    },
  });
  await store.emit({
    type: 'node.started',
    at: AT,
    runId: RUN_ID,
    nodeId: 'impl-a',
  });
  await app.close();
}

describe('启动自愈', () => {
  it('单条形状损坏的 JSON 不得阻塞工作台启动、串入别的运行或留下可执行的审批', async () => {
    const logPath = await tempLogPath();
    const seed = buildSeedEvents(new Date(AT));
    const healthy = seed[0]!.runId;
    const errors = [
      { type: 'run.created' },
      { type: 'run.created', run: { id: healthy, title: '错误归属', nodeOrder: [], nodes: {}, createdAt: AT } },
      { type: 'run.frozen', nodes: [{ id: 'bad', files: [] }] },
      { type: 'dag.amended', changes: [null] },
      { type: 'approval.requested' },
      { type: 'approval.decided', approvalId: 'bad', nodeId: 'approval-contacts' },
      { type: 'node.failed', nodeId: 'approval-contacts' },
      { type: 'approval.requested', record: { id: 'wrong', runId: healthy, nodeId: 'approval-contacts', status: 'pending', requestedAt: AT } },
      { type: 'agent.output', agentId: 'test', kind: 'error', chunk: 42, callId: 'test' },
    ];
    const line = (value: unknown) => JSON.stringify(value) + '\n';
    const write = async (id: string, bytes: string) => {
      const root = join(dirname(logPath), id);
      await mkdir(root);
      await writeFile(join(root, 'events.jsonl'), bytes);
    };
    const original = seed.map(line).join('');
    await write(healthy, original);
    const broken = errors.map((entry, i) => {
      const id = 'run-invalid-' + i;
      const bytes = original.replaceAll(healthy, id).replaceAll('ap-contacts-1', 'ap-held-' + i)
        + line({ ...entry, runId: id, at: AT });
      return { id, bytes };
    });
    for (const { id, bytes } of broken) await write(id, bytes);
    const runner = { run: vi.fn() };
    const { app, store } = await buildApp({ logPath, logger: false, runner });
    try {
      expect((await app.inject('/api/health')).json()).toMatchObject({ recoveryHeldRuns: broken.length, approvals: 1 });
      expect((await app.inject('/api/approvals')).json()).toEqual([expect.objectContaining({ runId: healthy })]);
      expect((await app.inject('/api/runs/' + healthy)).json()).toMatchObject({
        title: '团队协作平台 · 首期核心体验', pendingApprovals: [{ id: 'ap-contacts-1' }],
      });
      for (const { id, bytes } of broken) {
        const detail = (await app.inject('/api/runs/' + id)).json();
        expect(detail).toMatchObject({
          status: 'paused', recoveryIssue: { kind: 'invalid-record', line: seed.length + 1 },
          pendingApprovals: [],
        });
        expect(detail).not.toHaveProperty('dispatchQueue');
        expect(store.eventsForRun(id)).toHaveLength(seed.length);
        expect(store.snapshot.approvals.some(a => a.runId === id)).toBe(true); // history is intact
        expect((await app.inject('/api/runs/' + id + '/events')).statusCode).toBe(200);
        expect((await app.inject({ method: 'POST', url: '/api/runs/' + id + '/nodes/approval-contacts/approval',
          payload: { decision: 'approve' } })).json().error).toBe('run_recovery_required');
        expect(await readFile(join(dirname(logPath), id, 'events.jsonl'), 'utf8')).toBe(bytes);
      }
      expect(runner.run).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it.each(['mid', 'tail', 'archive', 'missing-event'] as const)('隔离受损运行但保留历史与健康运行 (%s)', async (damage) => {
    const logPath = await tempLogPath();
    await seedStaleRun(logPath);
    const prepared = await buildApp({ logPath, logger: false });
    const baseline = prepared.store.snapshot.runs[RUN_ID]!;
    expect(baseline.nodes['impl-a']?.interruptedAt).toBeDefined();
    await prepared.store.emit({ type: 'node.started', at: AT, runId: RUN_ID, nodeId: 'impl-a' });
    const healthy = 'run-healthy';
    await prepared.store.emit({ type: 'run.created', at: AT, runId: healthy, run: { ...baseline, id: healthy, title: '健康对照' } });
    await prepared.app.close();
    const dir = join(dirname(logPath), RUN_ID);
    const path = join(dir, 'events.jsonl');
    const intact = await readFile(path, 'utf8');
    const corrupt = '{"type":"node.completed","unsafe":"MUST_NOT_LEAK"';
    const terminal = JSON.stringify({ type: 'run.completed', at: AT, runId: RUN_ID }) + '\n';
    const line = intact.split('\n').length;
    const bytes = damage === 'missing-event'
      ? intact + terminal // 整条 node.completed 缺失，其余各行仍是完整 JSON。
      : intact + corrupt + (damage === 'mid' ? '\n' + terminal : '');
    await writeFile(path, bytes);
    let evidencePath = path;
    if (damage === 'archive') {
      const archive = join(dir, 'archive');
      await mkdir(archive);
      evidencePath = join(archive, 'events.1.jsonl');
      await rename(path, evidencePath);
      await writeFile(path, terminal);
    }
    // A bad row in the old shared layout cannot quarantine an arbitrary run.
    await writeFile(logPath, 'unowned-bad-row\n');
    for (let boot = 0; boot < 2; boot++) {
      let calls = 0;
      const { app, store } = await buildApp({ logPath, logger: false,
        runner: { async run() { calls++; return { ok: true, output: '', exitCode: 0 }; } } });
      try {
        const url = '/api/runs/' + RUN_ID;
        const issue = damage === 'missing-event'
          ? { kind: 'inconsistent-completion', eventNumber: bytes.split('\n').filter(Boolean).length }
          : { shard: damage === 'archive' ? 'events.1.jsonl' : 'events.jsonl',
          line, kind: damage === 'tail' ? 'truncated-tail' : 'invalid-record' };
        const detail = await app.inject(url);
        expect(detail.json()).toMatchObject({ status: 'paused', recoveryIssue: issue });
        expect(detail.body).not.toContain('MUST_NOT_LEAK');
        expect((await app.inject(url + '/events')).statusCode).toBe(200);
        expect((await app.inject('/api/runs')).json()).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: RUN_ID, status: 'paused', recoveryIssue: issue }),
        ]));
        for (const path of ['/resume', '/advance', '/retry-failed', '/nodes/impl-a/run', '/nodes/impl-a/reset']) {
          const denied = await app.inject({ url: url + path, method: 'POST', payload: {} });
          expect(denied.statusCode, path).toBe(409);
          expect(denied.json().error, path).toBe('run_recovery_required');
        }
        for (const action of ['retry-preview', 'reset-preview']) {
          const preview = await app.inject(url + '/nodes/impl-a/' + action);
          expect(preview.json().error).toBe('run_recovery_required');
        }
        expect((await app.inject({ url, method: 'DELETE' })).statusCode).toBe(409);
        expect((await app.inject('/api/health')).json()).toMatchObject({ recoveryHeldRuns: 1, legacyJournalIssues: 1 });
        expect(store.recoveryIssue(healthy)).toBeUndefined();
        expect(store.snapshot.runs[healthy]?.pausedAt).toBeDefined();
        expect((await app.inject('/api/runs/' + healthy)).statusCode).toBe(200);
        expect(store.eventsForRun(RUN_ID).filter(event => event.type === 'node.interrupted')).toHaveLength(1);
        expect(await readFile(evidencePath, 'utf8')).toBe(bytes);
        expect(calls).toBe(0);
      } finally { await app.close(); }
    }
  });
  it('区分缺失任务图的执行与空归档、正常终态和重置后的旧完成事件', async () => {
    const logPath = await tempLogPath();
    await seedStaleRun(logPath);
    const prepared = await buildApp({ logPath, logger: false });
    const baseline = prepared.store.snapshot.runs[RUN_ID]!;
    const nodeId = 'impl-a';
    try {
      for (const runId of ['lost-graph', 'archive', 'draft', 'healthy', 'reset', 'failed', 'contradiction', 'retried']) {
        const empty = ['lost-graph', 'archive', 'draft'].includes(runId);
        await prepared.store.emit({ type: 'run.created', runId, at: AT, run: {
          ...baseline, id: runId, ...(empty ? { nodes: {}, nodeOrder: [], frozenAt: undefined } : {}),
        } });
        if (runId === 'draft') continue;
        if (runId !== 'archive') {
          await prepared.store.emit({ type: 'node.started', runId, nodeId, at: AT });
          if (['failed', 'contradiction', 'retried'].includes(runId)) {
            await prepared.store.emit({ type: 'node.failed', runId, nodeId, at: AT, reason: '测试失败' });
            if (runId === 'failed') continue;
            if (runId === 'retried') await prepared.store.emit({ type: 'node.started', runId, nodeId, at: AT });
          }
          if (runId !== 'contradiction') await prepared.store.emit({ type: 'node.completed', runId, nodeId, at: AT });
        }
        await prepared.store.emit({ type: 'run.completed', runId, at: AT });
        if (runId === 'reset') {
          await prepared.store.emit({ type: 'node.reset', runId, nodeId, at: AT, reason: '明确重置' });
        }
      }
    } finally { await prepared.app.close(); }
    const { app, store } = await buildApp({ logPath, logger: false });
    try {
      expect(store.heldRunCount).toBe(2);
      expect(store.recoveryIssue('contradiction')).toEqual({ kind: 'inconsistent-completion', eventNumber: 4 });
      expect((await app.inject('/api/runs/lost-graph')).json()).toMatchObject({
        status: 'paused', recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 4 },
      });
      expect((await app.inject('/api/runs/healthy')).json().status).toBe('completed');
      for (const id of ['archive', 'draft', 'healthy', 'reset', 'failed', 'retried']) {
        expect(store.recoveryIssue(id), id).toBeUndefined();
      }
    } finally { await app.close(); }
  });

  it('把没有进程在跑的运行中节点收敛成可恢复的中断', async () => {
    const logPath = await tempLogPath();
    await seedStaleRun(logPath);

    // 重新构建应用 = 模拟一次服务重启（没有 registry，说明没有任何活进程）
    const { app, store } = await buildApp({ logPath });

    const node = store.snapshot.runs[RUN_ID]?.nodes['impl-a'];
    expect(node?.startedAt).toBeUndefined();
    expect(node?.finishedAt).toBeUndefined();
    expect(node?.interruptedAt).toBeDefined();
    // 不是失败：它只是没在跑，人可以再点运行
    expect(node?.failureReason).toBeUndefined();

    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect((health.json() as { recoveredNodes: number }).recoveredNodes).toBe(1);

    await app.close();
  });

  it('重启两次不会把同一次中断记两遍', async () => {
    const logPath = await tempLogPath();
    await seedStaleRun(logPath);

    const first = await buildApp({ logPath });
    expect(first.store.history.length).toBeGreaterThan(0);
    await first.app.close();

    const second = await buildApp({ logPath });
    const health = await second.app.inject({ method: 'GET', url: '/api/health' });
    // 第一次已经收敛过，第二次没有僵死节点可收敛
    expect((health.json() as { recoveredNodes: number }).recoveredNodes).toBe(0);
    await second.app.close();
  });

  /**
   * 拆解是异步的：创建与冻结之间存在一个「有运行、没有图」的窗口。那个窗口
   * 里服务被重启，就再也没人会把它拆完——自愈必须把这件事说成失败，而不是
   * 标成「已暂停」，后者会给出一个续不出任何东西的「继续」按钮。
   */
  it('拆解中途被重启：收敛成失败，不给一个续不上的「继续」', async () => {
    const logPath = await tempLogPath();
    const runId = 'run-planning-boot';

    const booted = await buildApp({ logPath });
    await booted.store.emit({
      type: 'run.created',
      at: AT,
      runId,
      run: {
        id: runId,
        title: '拆到一半被重启',
        summary: '',
        goal: '验证拆解中断',
        workspaceRoot: '/tmp/target-repo',
        specVersion: 'v1.0',
        stage: 'orchestrate',
        createdAt: AT,
        nodeOrder: [],
        nodes: {},
      },
    });
    await booted.app.close();

    const restarted = await buildApp({ logPath });
    const run = restarted.store.snapshot.runs[runId];
    expect(run?.pausedAt).toBeUndefined();
    expect(run?.planFailure?.message).toContain('拆解被中断');
    expect(run ? deriveRunStatus(run) : undefined).toBe('failed');

    const health = await restarted.app.inject({ method: 'GET', url: '/api/health' });
    expect((health.json() as { interruptedPlans: number }).interruptedPlans).toBe(1);
    await restarted.app.close();

    // 再来一次：同一次中断不该被记第二遍
    const again = await buildApp({ logPath });
    const healthAgain = await again.app.inject({ method: 'GET', url: '/api/health' });
    expect(
      (healthAgain.json() as { interruptedPlans: number }).interruptedPlans,
    ).toBe(0);
    await again.app.close();
  });
});
