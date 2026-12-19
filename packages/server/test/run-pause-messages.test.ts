import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AgentProfile, AgentRunRequest, AgentRunner, AgentRunResult, RunFacts } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import type { RunStore } from '../src/store';

/**
 * 暂停 / 停止必须真正挡住正在跑的 Agent：
 * - 暂停后的 POST /messages 不再启动改图 Agent；
 * - 排队中的改图请求在被暂停后于拿到名额时再次拒绝；
 * - /stop 与 /pause 都会 abort 并等待正在进行的改图 / 节点 Agent，不留迟到落账。
 */

const RUN_ID = 'run-pause-runtime';
const AT = '2026-11-16T00:00:00.000Z';

const tempDirs: string[] = [];
const originalArtifactDir = process.env.AGENT_ARTIFACT_DIR;
const originalWorktreeDir = process.env.AGENT_WORKTREE_DIR;

function agent(id: string): AgentProfile {
  return {
    id,
    label: id,
    vendor: 'test',
    logo: `/logos/${id}.svg`,
    launch: { bin: 'node', args: ['{prompt}'], stdin: false, parser: 'plain' },
    capabilities: { streaming: true, structured: true, resume: false, tools: true },
    availability: 'ready',
    enabled: true,
    permissionArgs: {
      default: [],
      'accept-edits': [],
      auto: [],
      'bypass-permissions': [],
    },
    session: { derive: 'none', resumeArgs: [] },
    timeoutMs: 60_000,
  };
}

function buildRun(runId: string): RunFacts {
  return {
    id: runId,
    title: '暂停运行测试',
    summary: '',
    goal: '验证硬暂停',
    workspaceRoot: '/tmp/target-repo',
    specVersion: 'v1.0',
    stage: 'execute',
    createdAt: AT,
    frozenAt: AT,
    plannerAgentId: 'claude',
    nodeOrder: ['impl-a', 'approval-a'],
    nodes: {
      'impl-a': {
        id: 'impl-a',
        type: 'implement',
        title: '实现',
        description: '',
        dependsOn: [],
        files: ['src/impl-a.md'],
        deliverables: [{ path: 'src/impl-a.md' }],
        acceptance: ['核对实现'],
        agentId: 'codex',
        attempts: 0,
        maxAttempts: 3,
      },
      'approval-a': {
        id: 'approval-a',
        type: 'approval',
        title: '人工审批',
        description: '',
        dependsOn: ['impl-a'],
        files: [],
        executor: '审批人',
        attempts: 0,
        maxAttempts: 3,
      },
    },
  };
}

interface Fixture {
  app: FastifyInstance;
  store: RunStore;
  runId: string;
  target: string;
}

async function createFixture(runner: AgentRunner): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'orchestrator-pause-'));
  tempDirs.push(root);
  process.env.AGENT_ARTIFACT_DIR = join(root, 'artifacts');
  process.env.AGENT_WORKTREE_DIR = join(root, 'worktrees');
  const target = join(root, 'target');
  await mkdir(target, { recursive: true });

  const { app, store } = await buildApp({
    logPath: join(root, 'events.jsonl'),
    catalog: [agent('claude'), agent('codex')],
    runner,
    logger: false,
  });
  await app.ready();
  const run = { ...buildRun(RUN_ID), workspaceRoot: target };
  await store.emit({ type: 'run.created', at: AT, runId: RUN_ID, run });
  await store.emit({ type: 'run.frozen', at: AT, runId: RUN_ID });
  return { app, store, runId: RUN_ID, target };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

afterEach(async () => {
  if (originalArtifactDir === undefined) delete process.env.AGENT_ARTIFACT_DIR;
  else process.env.AGENT_ARTIFACT_DIR = originalArtifactDir;
  if (originalWorktreeDir === undefined) delete process.env.AGENT_WORKTREE_DIR;
  else process.env.AGENT_WORKTREE_DIR = originalWorktreeDir;
  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}),
    ),
  );
  vi.unstubAllEnvs();
});

function waitForSignal(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    signal?.addEventListener('abort', () => resolve(), { once: true });
  });
}

describe('暂停后的总控消息', () => {
  it('run.paused 后 POST /messages 返回 409 run_paused，且不新增 Agent 调用、用量或输出', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let calls = 0;
    const runner: AgentRunner = {
      async run() {
        calls += 1;
        return { ok: true, output: 'late', exitCode: 0 };
      },
    };
    const { app, store, runId } = await createFixture(runner);
    try {
      await store.emit({ type: 'run.paused', at: AT, runId });
      const before = store.eventsForRun(runId).length;
      const response = await app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/messages`,
        payload: { text: '把审查节点换成 codex' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: 'run_paused',
        message: '运行已暂停，请先继续运行再修改计划。',
      });
      expect(calls).toBe(0);
      expect(store.eventsForRun(runId)).toHaveLength(before);
      expect(
        store.eventsForRun(runId).some((event) =>
          event.type === 'orchestrator.message' || event.type === 'dag.amended' ||
          event.type === 'agent.output' || event.type === 'agent.usage'),
      ).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('排队中的改图请求在拿到名额时复核暂停态，不再启动 Agent', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let calls = 0;
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const runner: AgentRunner = {
      async run() {
        calls += 1;
        entered();
        await gate;
        return { ok: false, exitCode: null, output: '', cancelled: true, error: 'cancelled' };
      },
    };
    const { app, store, runId } = await createFixture(runner);
    try {
      const first = app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/messages`,
        payload: { text: '第一条指令' },
      });
      await running;
      const second = app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/messages`,
        payload: { text: '排队中的第二条指令' },
      });
      // 让第二条请求走到 acquireAmendSlot 的等待队列
      await sleep(60);
      await store.emit({ type: 'run.paused', at: AT, runId });
      release();
      const firstResult = await first;
      expect(firstResult.statusCode).toBe(422);
      const secondResult = await second;
      expect(secondResult.statusCode).toBe(409);
      expect(secondResult.json()).toMatchObject({ error: 'run_paused' });
      expect(calls).toBe(1);
      expect(store.eventsForRun(runId).some((event) => event.type === 'dag.amended')).toBe(false);
    } finally {
      release();
      await app.close();
    }
  }, 12_000);
});

describe('硬停止 / 硬暂停', () => {
  it('/stop 中止正在进行的改图 Agent，等待其退出且不落 dag.amended', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let calls = 0;
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let activeSignal: AbortSignal | undefined;
    const runner: AgentRunner = {
      async run(request: AgentRunRequest): Promise<AgentRunResult> {
        calls += 1;
        activeSignal = request.signal;
        entered();
        await waitForSignal(request.signal);
        return { ok: false, exitCode: null, output: '', cancelled: true, error: 'cancelled' };
      },
    };
    const { app, store, runId } = await createFixture(runner);
    try {
      const pending = app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/messages`,
        payload: { text: '调整任务描述' },
      });
      await running;
      expect(activeSignal?.aborted).toBe(false);
      const stopped = await app.inject({ method: 'POST', url: `/api/runs/${runId}/stop` });
      expect(stopped.statusCode).toBe(200);
      expect(stopped.json()).toMatchObject({ ok: true, status: 'paused' });
      expect(activeSignal?.aborted).toBe(true);

      const result = await pending;
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({ interrupted: true, applied: [] });
      expect(store.eventsForRun(runId).some((event) => event.type === 'dag.amended')).toBe(false);
      expect(store.eventsForRun(runId).some((event) =>
        event.type === 'orchestrator.message' && event.role === 'orchestrator' &&
        event.text.includes('本次总控指令已停止'))).toBe(true);
      // 停止返回后不应还有迟到的 Agent 输出/完成事件
      const countAtStop = store.eventsForRun(runId).length;
      await sleep(120);
      expect(store.eventsForRun(runId)).toHaveLength(countAtStop);
      expect(calls).toBe(1);
    } finally {
      await app.close();
    }
  }, 12_000);

  it('/pause 对运行中的节点 Agent 是硬暂停：abort 信号、调用 runner.cancel、节点不落完成', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let activeSignal: AbortSignal | undefined;
    const cancel = vi.fn(async () => 1);
    const runner: AgentRunner = {
      cancel,
      async run(request: AgentRunRequest): Promise<AgentRunResult> {
        activeSignal = request.signal;
        entered();
        await waitForSignal(request.signal);
        return { ok: false, exitCode: null, output: '', cancelled: true, error: 'cancelled' };
      },
    };
    const { app, store, runId } = await createFixture(runner);
    try {
      const advance = app.inject({ method: 'POST', url: `/api/runs/${runId}/advance` });
      await running;
      expect(activeSignal?.aborted).toBe(false);
      const paused = await app.inject({ method: 'POST', url: `/api/runs/${runId}/pause` });
      expect(paused.statusCode).toBe(200);
      expect(paused.json()).toEqual({ ok: true });
      expect(activeSignal?.aborted).toBe(true);
      expect(cancel).toHaveBeenCalledWith({ runId });
      await advance;

      const facts = store.snapshot.runs[runId]!.nodes['impl-a']!;
      expect(facts.finishedAt).toBeUndefined();
      expect(facts.interruptedAt).toBeDefined();
      expect(facts.failureReason).toBeUndefined();
      expect(store.eventsForRun(runId).some((event) => event.type === 'node.completed')).toBe(false);
      expect(store.snapshot.runs[runId]!.pausedAt).toBeDefined();
    } finally {
      await app.close();
    }
  }, 12_000);
});
