import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentProfile, AgentRunner } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
          nodes: Array<{ id: string; status: string; failureReason?: string }>;
        };
        // A real terminal failure is never a timeout; retain its diagnostic for CI.
        if(view.status==='failed')throw new Error('运行失败：'+ JSON.stringify(view.nodes.map(({id,status,failureReason})=>({id,status,failureReason}))));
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

  it('巡点：向 PM 反馈并修订草案、重启后确认、按同一提交验收并导出交付证明', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orchestrator-e2e-review-'));
    tempDirs.push(root);
    const repo = join(root, 'project');
    const logPath = join(root, 'events.jsonl');
    const git = (...args: string[]) => execFileSync('git', args, { windowsHide: true });
    git('init', '-q', repo);
    await writeFile(join(repo, 'README.md'), '巡点离线巡检');
    git('-C', repo, 'add', 'README.md');
    git('-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed');

    const dag = {
      title: '离线巡检回执',
      nodes: [
        { id: 'sync', type: 'implement', title: '导出回执', agentId: 'codex', files: ['sync.json'],
          deliverables: [{ path: 'sync.json' }], acceptance: ['补传后两条记录均已确认'] },
        { id: 'verify', type: 'review', title: '核对回执', agentId: 'codex', dependsOn: ['sync'],
          acceptance: ['核对两条独立的回执'] },
        { id: 'gate', type: 'approval', title: '人工验收', dependsOn: ['verify'], executor: 'owner' },
        { id: 'deliver', type: 'route', action: 'merge', title: '交付', dependsOn: ['gate'] },
      ],
    };
    const calls: string[] = [];
    // 只替换外部模型。任务图来自 PM 输出；工作树、提交、审批与归档均由服务产生。
    const runner: AgentRunner = {
      async run(req, onChunk) {
        const prompt = req.prompt ?? req.stdin ?? req.argv.join(' ');
        let answer: string;
        if (prompt.includes('PLANNER_OUTPUT_JSON')) {
          calls.push('plan');
          // Selected PM, not a human editing the graph or a file dropped in its cwd.
          const received = prompt.includes('关于草案节点「sync」') && prompt.includes('请将任务改名为导出两条已确认回执');
          answer = JSON.stringify(received ? { ...dag, nodes: dag.nodes.map(n => n.id === 'sync' ? { ...n, title: '导出两条已确认回执' } : n) } : dag);
        } else if (prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) {
          calls.push('check');
          answer = JSON.stringify({ summary: '已核对', findings: [] });
        } else if (req.nodeId === 'supervisor:read-only') {
          answer = JSON.stringify({ message: '继续按已批准的计划执行。' });
        } else if (req.nodeId === 'sync') {
          calls.push(req.nodeId);
          await writeFile(join(req.cwd, 'sync.json'), JSON.stringify({ receipts: ['A', 'B'], note: 'draft' }));
          answer = '已导出回执';
        } else if (req.nodeId === 'verify') {
          calls.push(req.nodeId);
          const data = JSON.parse(await readFile(join(req.cwd, 'sync.json'), 'utf8'));
          answer = data.receipts.join(',') === 'A,B' ? 'VERDICT: APPROVED' : 'VERDICT: CHANGES_REQUESTED';
        } else throw new Error('意外派发：' + req.nodeId);
        const output = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: answer } });
        onChunk(output + '\n');
        return { ok: true, exitCode: 0, output };
      },
    };

    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'git');
    vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
    vi.stubEnv('AGENT_DATA_DIR', root);
    const boot = () => buildApp({ logPath, runner, logger: false });
    let ctx: AppContext | undefined;
    try {
      ctx = await boot();
      const post = (url: string, payload: object) => ctx!.app.inject({ method: 'POST', url, payload });
      const created = await post('/api/runs', {
        title: dag.title, goal: '导出两份离线巡检回执', workspaceRoot: repo,
        plannerAgentId: 'codex', implementAgentId: 'codex', reviewAgentId: 'codex',
        acceptanceCases: [
          { scenario: '补传数量', path: 'sync.json', check: 'count', field: '/receipts', equals: 2, blocking: true },
          { scenario: '可选备注', path: 'sync.json', field: 'note', equals: 'final', blocking: false },
        ],
      });
      expect(created.statusCode, created.body).toBe(201);
      const runId = created.json().id;
      const url = '/api/runs/' + runId;
      const detail = async () => (await ctx!.app.inject(url)).json();
      const draftUrl = url + '/plan-review';
      const draft = await waitFor<{ revision: string; verification: { status: string; agentId: string } }>(async () => {
        const response = await ctx!.app.inject(draftUrl);
        return response.statusCode === 200 ? response.json() : undefined;
      });
      expect(draft.verification).toMatchObject({ status: 'checked', agentId: 'codex' });
      const denied = await post(draftUrl + '/edit', { revision: draft.revision, nodes: [{ id: 'sync', title: '不允许直接写节点' }] });
      expect(denied.statusCode).toBe(409);
      const feedback = await post(url + '/messages', { text: '请将任务改名为导出两条已确认回执', nodeId: 'sync', draftRevision: draft.revision });
      expect(feedback.statusCode, feedback.body).toBe(200);
      const edited = await waitFor<{ revision: string; dag: { nodes: Array<{ id: string; title: string }> } }>(async () => {
        const res = await ctx!.app.inject(draftUrl);
        return res.statusCode === 200 && res.json().revision !== draft.revision ? res.json() : undefined;
      });
      expect(edited.dag.nodes).toContainEqual(expect.objectContaining({ id: 'sync', title: '导出两条已确认回执' }));
      const revision = edited.revision;
      expect(revision).not.toBe(draft.revision);
      await ctx.app.close();
      ctx = await boot();
      expect((await ctx.app.inject(draftUrl)).json()).toMatchObject({ revision, verification: { status: 'checked' } });
      const approve = (revision: string) => post(draftUrl + '/approve', { revision });
      expect((await approve(draft.revision)).statusCode).toBe(409);
      expect((await detail()).nodes).toEqual([]);
      expect(calls).toEqual(['plan', 'check', 'plan', 'check']);
      const approvals = await Promise.all([approve(revision), approve(revision)]);
      expect(approvals.map(r => r.statusCode).sort()).toEqual([200, 409]);

      const awaiting = await waitFor(async () => {
        const view = await detail();
        return view.pendingApprovals.length ? view : undefined;
      });
      const producer = awaiting.nodes.find((node: { id: string }) => node.id === 'sync');
      expect(producer.publishedCommit).toMatch(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
      expect(producer).toMatchObject({ title: '导出两条已确认回执', status: 'completed',
        verification: { status: 'passed', commit: producer.publishedCommit, revision: producer.delivery.revision } });
      const pending = awaiting.pendingApprovals[0];
      expect(pending).toMatchObject({ nodeId: 'gate', verifiedInputs: [{ nodeId: 'sync', commit: producer.publishedCommit }] });
      await ctx.app.close();
      ctx = await boot();
      // On restart a supervised run remains paused. Neither re-opening nor an approval alone may resume billing.
      expect((await detail()).status).toBe('paused');
      expect((await detail()).pendingApprovals).toEqual([pending]);
      const premature = await post(url + '/nodes/gate/approval', { expectedApprovalId: pending.id, decision:'approve', actor:'owner' });
      expect(premature.statusCode).toBe(409);
      const resumed = await post(url + '/resume', {});
      expect(resumed.statusCode, resumed.body).toBe(200);
      expect((await detail()).pendingApprovals).toEqual([pending]);
      // 已冻结的草案下载仍须对应编辑后的版本，不能退回 PM 的第一份输出。
      const savedDraft = await ctx.app.inject(url + '/plan-files/plan-draft.json');
      const frozen = await ctx.app.inject(url + '/plan-files/plan.json');
      expect(savedDraft.statusCode, savedDraft.body).toBe(200);
      expect(frozen.statusCode, frozen.body).toBe(200);
      expect(savedDraft.json()).toMatchObject({ revision, dag: edited.dag });
      expect(frozen.json()).toEqual(edited.dag);
      const decision = await post(url + '/nodes/gate/approval', {
        expectedApprovalId: pending.id, decision: 'approve', actor: 'owner',
      });
      expect(decision.statusCode, decision.body).toBe(200);
      const acceptance = await waitFor(async () => {
        const state = (await ctx!.app.inject(url + '/supervisor')).json();
        return state.awaitingConfirmation ? state : undefined;
      });
      expect((await detail()).status).not.toBe('completed');
      const finalConfirm = await post(url + '/supervisor/commands', { requestId: 'accept-e2e', expectedGraphVersion: acceptance.graphVersion,
        command: {kind:'confirm',deliveryVersion:acceptance.deliveryVersion} });
      expect(finalConfirm.statusCode, finalConfirm.body).toBe(200);
      const finished = await waitFor(async () => {
        const view = await detail();
        return view.status === 'completed' ? view : undefined;
      });
      expect(calls).toEqual(['plan', 'check', 'plan', 'check', 'sync', 'verify']);
      const facts = typesOf(ctx, runId);
      for (const type of ['run.frozen', 'approval.requested', 'approval.decided', 'supervisor.delivery.ready']) {
        expect(facts.filter(name => name === type), type).toHaveLength(1);
      }
      // A supervised delivery is completed by the durable human confirmation itself, never by the legacy auto-complete event.
      expect(facts).not.toContain('run.completed');
      const confirmedReceipts = ctx.store.eventsForRun(runId).filter(e => e.type === 'supervisor.command' && e.receipt.kind === 'confirm');
      expect(confirmedReceipts).toEqual([expect.objectContaining({ receipt: expect.objectContaining({actor:'user',requestId:'accept-e2e'}) })]);
      const delivery = finished.nodes.find((node: { id: string }) => node.id === 'deliver').delivery;
      const query = '?revision=' + encodeURIComponent(delivery.revision);
      const contract = (await ctx.app.inject(url + '/release-contract' + query)).json();
      expect(contract).toMatchObject({ status: 'passed', commit: delivery.archive.commit,
        digest: delivery.archive.digest, evidence: { required: 1, counts: { passed: 1, failed: 1 } },
        checks: [{ check: 'count', status: 'passed', actual: 2 }, { blocking: false, status: 'failed' }] });
      const handoff = (await ctx.app.inject(url + '/delivery-handoff' + query)).json();
      expect(handoff.version).toMatchObject({ integrationCommit: contract.commit, recordedArchiveSha256: contract.digest });
      expect(handoff.nodes).toContainEqual(expect.objectContaining({
        kind: 'implement', commit: producer.publishedCommit, artifactCheck: 'passed',
      }));
    } finally {
      await ctx?.app.close();
      vi.unstubAllEnvs();
    }
  }, 120_000);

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
        nodes: Array<{ id: string; status: string; failureReason?: string }>;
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
          nodes: Array<{ id: string; status: string; failureReason?: string }>;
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
