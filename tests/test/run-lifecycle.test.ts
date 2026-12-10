import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProfile } from '@orchestrator/core';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '@orchestrator/server';

/**
 * 系统级端到端：只通过 HTTP 接口驱动，验证「建运行 → 拆解冻结 → 执行 → 审批 → 完成」
 * 这条主链路在真实服务实例上能否走通。
 *
 * 与 packages/server/test 里的集成测试的区别：那里按功能点切开逐个验证，这里只关心
 * 整条链路串起来之后是否仍然成立，因此断言落在**跨阶段的顺序**上（事件先后、下游是否
 * 被门禁挡住），而不是单个接口的返回值细节。
 *
 * 执行层用 mock 回放器 + 临时目录工作区：不拉起任何真实 Agent 进程，但路由、事件、
 * 持久化、调度这些真实代码全部走一遍，结论与机器快慢、模型可用性无关。
 */

type AppContext = Awaited<ReturnType<typeof buildApp>>;

const tempDirs: string[] = [];
const originalEnv = {
  runner: process.env.AGENT_RUNNER,
  workspace: process.env.AGENT_WORKSPACE,
  artifact: process.env.AGENT_ARTIFACT_DIR,
  worktree: process.env.AGENT_WORKTREE_DIR,
  target: process.env.AGENT_TARGET_DIR,
  planner: process.env.PLANNER_AGENT_ID,
};

/** 一个「本机装好了」的 Agent：探测只看可执行文件能否解析到，与装了哪些 CLI 无关。 */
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

/** 手写图：跳过拆解，用于只关心审批门禁的用例。 */
const APPROVAL_DAG = {
  title: '审批门禁',
  summary: '人工审批挡住下游',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl',
      type: 'implement',
      title: '实现功能',
      description: '按目标实现',
      dependsOn: [],
      files: ['src/**'],
      agentId: 'claude',
      maxAttempts: 3,
    },
    {
      id: 'gate',
      type: 'approval',
      title: '人工验收',
      description: '验收上游产出',
      dependsOn: ['impl'],
      files: [],
    },
    {
      id: 'deliver',
      type: 'route',
      title: '交付',
      description: '审批通过后交付',
      dependsOn: ['gate'],
      files: [],
    },
  ],
};

async function createApp(): Promise<AppContext> {
  const root = await mkdtemp(join(tmpdir(), 'orchestrator-e2e-'));
  tempDirs.push(root);

  process.env.AGENT_RUNNER = 'mock';
  // 临时目录工作区：不碰真实 git 仓库，用例之间互不影响
  process.env.AGENT_WORKSPACE = 'temp';
  process.env.AGENT_ARTIFACT_DIR = join(root, 'artifacts');
  process.env.AGENT_WORKTREE_DIR = join(root, 'worktrees');
  process.env.AGENT_TARGET_DIR = join(root, 'target');
  delete process.env.PLANNER_AGENT_ID;

  const context = await buildApp({
    logPath: join(root, 'events.jsonl'),
    catalog: [agent('claude'), agent('codex')],
    logger: false,
  });
  await context.app.ready();
  return context;
}

/** 轮询到条件成立。不用固定睡眠：那是在断言时间，不是断言行为。 */
async function waitFor<T>(
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`等待超时（${timeoutMs}ms）：条件始终没有成立`);
    }
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
  }
}

/** 事实层里的事件类型序列：用来断言跨阶段先后，不依赖任何展示层投影。 */
function typesOf(context: AppContext, runId: string): string[] {
  return context.store.eventsForRun(runId).map((event): string => event.type);
}

afterEach(async () => {
  const restore = (key: string, value: string | undefined): void => {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  };
  restore('AGENT_RUNNER', originalEnv.runner);
  restore('AGENT_WORKSPACE', originalEnv.workspace);
  restore('AGENT_ARTIFACT_DIR', originalEnv.artifact);
  restore('AGENT_WORKTREE_DIR', originalEnv.worktree);
  restore('AGENT_TARGET_DIR', originalEnv.target);
  restore('PLANNER_AGENT_ID', originalEnv.planner);

  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}),
    ),
  );
});

describe('端到端主链路', () => {
  it('创建 → 拆解冻结 → 节点执行 → 全部完成', async () => {
    const context = await createApp();
    try {
      const created = await context.app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { title: '端到端主链路', goal: '做一个待办清单，支持增删改查与本地持久化' },
      });
      expect(created.statusCode).toBe(201);

      const body = created.json() as {
        id: string;
        status: string;
        stage: string;
        nodes: unknown[];
      };
      // 第一次响应就该可跳转：id 有了，图还没有
      expect(body.id).toMatch(/^run-/);
      expect(body.status).toBe('draft');
      expect(body.stage).toBe('orchestrate');
      expect(body.nodes).toEqual([]);

      await waitFor(() => (typesOf(context, body.id).includes('run.frozen') ? true : undefined));

      // 拆解阶段的先后：开始 → Agent 输出 → 冻结。顺序错了说明异步链路被改坏
      const planning = typesOf(context, body.id);
      expect(planning.indexOf('plan.started')).toBeLessThan(planning.indexOf('agent.output'));
      expect(planning.indexOf('agent.output')).toBeLessThan(planning.indexOf('run.frozen'));

      const completed = await waitFor(async () => {
        const detail = await context.app.inject({ method: 'GET', url: `/api/runs/${body.id}` });
        const view = detail.json() as {
          status: string;
          stage: string;
          nodeCount: number;
          nodes: Array<{ id: string; status: string }>;
        };
        return view.status === 'completed' ? view : undefined;
      }, 60_000);

      expect(completed.stage).toBe('execute');
      expect(completed.nodeCount).toBeGreaterThan(0);
      expect(completed.nodes).toHaveLength(completed.nodeCount);
      // 运行完成必须建立在「所有节点都完成」之上，而不是提前收工
      expect(completed.nodes.every((node) => node.status === 'completed')).toBe(true);
      expect(typesOf(context, body.id)).toContain('run.completed');
    } finally {
      await context.app.close();
    }
  }, 90_000);

  it('审批门禁：未决策前挡住下游，批准后才推进到完成', async () => {
    const context = await createApp();
    try {
      const created = await context.app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { title: '审批门禁', goal: '验证人工门禁', dag: APPROVAL_DAG },
      });
      expect(created.statusCode).toBe(201);
      const runId = (created.json() as { id: string }).id;

      await waitFor(async () => {
        const detail = await context.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
        const view = detail.json() as { nodes: Array<{ id: string; status: string }> };
        return view.nodes.find((node) => node.id === 'gate')?.status === 'waiting_approval'
          ? true
          : undefined;
      });

      // 关键断言：门禁没过，下游一步都不能动
      const blocked = await context.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
      const blockedView = blocked.json() as {
        status: string;
        nodes: Array<{ id: string; status: string }>;
      };
      expect(blockedView.status).toBe('waiting_for_boss');
      expect(blockedView.nodes.find((node) => node.id === 'deliver')?.status).toBe('pending');
      expect(typesOf(context, runId)).toContain('approval.requested');

      const expectedApprovalId=blocked.json().pendingApprovals[0].id;
      const decided = await context.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/nodes/gate/approval`,
        payload: { expectedApprovalId, decision: 'approve', actor: '端到端测试', reason: '产物符合预期' },
      });
      expect(decided.statusCode).toBe(200);

      const completed = await waitFor(async () => {
        const detail = await context.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
        const view = detail.json() as {
          status: string;
          nodes: Array<{ id: string; status: string }>;
        };
        return view.status === 'completed' ? view : undefined;
      }, 60_000);

      expect(completed.nodes.find((node) => node.id === 'deliver')?.status).toBe('completed');

      // 审批三条事实的先后：请求 → 决策 → 运行完成
      const facts = typesOf(context, runId);
      expect(facts.indexOf('approval.requested')).toBeLessThan(facts.indexOf('approval.decided'));
      expect(facts.indexOf('approval.decided')).toBeLessThan(facts.indexOf('run.completed'));
    } finally {
      await context.app.close();
    }
  }, 90_000);

  it('接口契约：运行不存在 404、非审批节点 404、非法决策 400、重复决策 409', async () => {
    const context = await createApp();
    try {
      const missingRun = await context.app.inject({ method: 'GET', url: '/api/runs/run-missing' });
      expect(missingRun.statusCode).toBe(404);
      expect(missingRun.json()).toMatchObject({ error: 'run_not_found' });

      const missingApproval = await context.app.inject({
        method: 'POST',
        url: '/api/runs/run-missing/nodes/gate/approval',
        payload: { decision: 'approve' },
      });
      expect(missingApproval.statusCode).toBe(404);

      const created = await context.app.inject({
        method: 'POST',
        url: '/api/runs',
        payload: { title: '契约检查', goal: '验证审批接口的边界', dag: APPROVAL_DAG },
      });
      const runId = (created.json() as { id: string }).id;

      // 实现节点不是审批节点：不能当审批入口用
      const wrongNode = await context.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/nodes/impl/approval`,
        payload: { decision: 'approve', actor: '端到端测试' },
      });
      expect(wrongNode.statusCode).toBe(404);
      expect(wrongNode.json()).toMatchObject({ error: 'approval_node_not_found' });

      await waitFor(async () => {
        const detail = await context.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
        const view = detail.json() as { nodes: Array<{ id: string; status: string }> };
        return view.nodes.find((node) => node.id === 'gate')?.status === 'waiting_approval'
          ? true
          : undefined;
      });

      const expectedApprovalId=(await context.app.inject(`/api/runs/${runId}`)).json().pendingApprovals[0].id;
      const invalid = await context.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/nodes/gate/approval`,
        payload: { expectedApprovalId, decision: 'maybe', actor: '端到端测试' },
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toMatchObject({ error: 'invalid_body' });

      const approved = await context.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/nodes/gate/approval`,
        payload: { expectedApprovalId, decision: 'approve', actor: '端到端测试' },
      });
      expect(approved.statusCode).toBe(200);

      // 同一条审批只能决策一次：再打一次必须是 409，而不是把状态改两遍
      const repeated = await context.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/nodes/gate/approval`,
        payload: { expectedApprovalId, decision: 'approve', actor: '端到端测试' },
      });
      expect(repeated.statusCode).toBe(409);
      expect(repeated.json()).toMatchObject({ error: 'no_pending_approval' });
    } finally {
      await context.app.close();
    }
  }, 90_000);
});
