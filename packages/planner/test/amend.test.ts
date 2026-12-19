import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentProfile, AgentRunRequest, AgentRunner, WorkspacePort } from '@orchestrator/core';
import {
  DagGenerationError,
  PLAN_FILENAME,
  PLANNER_AMEND_MARKER,
  amendDag,
  buildAmendmentPrompt,
  generateDag,
  extractCurrentDagFromPrompt,
  parseDag,
  type Dag,
} from '../src/index';

/**
 * 改图链路。
 *
 * 交付只认工作区里的 `PLAN_FILENAME` 文件，所以这里的「假 runner」必须真的
 * 往磁盘上写东西——这正是被测语义之一：没写文件就是没交付，stdout 里说了
 * 什么都不算。工作区因此也用真的临时目录，而不是一个假路径。
 */

function agent(
  partial: Partial<AgentProfile> & Pick<AgentProfile, 'id'>,
): AgentProfile {
  return {
    label: partial.id,
    vendor: 'test',
    logo: `/logos/${partial.id}.svg`,
    launch: { bin: partial.id, args: ['run', '{prompt}'], stdin: false, parser: 'plain' },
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
    ...partial,
  };
}

const catalog: AgentProfile[] = [
  agent({ id: 'claude' }),
  agent({ id: 'codex', availability: 'installed' }),
];

const currentDag: Dag = parseDag({
  title: '消息模块',
  summary: '实现消息模块并审查',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl-chat',
      type: 'implement',
      title: '实现消息模块',
      description: '收发消息',
      dependsOn: [],
      files: ['src/chat/**'],
      agentId: 'claude',
      maxAttempts: 3,
    },
    {
      id: 'review-chat',
      type: 'review',
      title: '审查消息模块',
      description: '核对边界',
      dependsOn: ['impl-chat'],
      files: ['src/chat/**'],
      agentId: 'claude',
      maxAttempts: 3,
    },
  ],
});

/** 把当前图改一个字段，代表「Agent 交回来的新图」。 */
function amended(overrides: Partial<Dag> = {}): string {
  return JSON.stringify({
    title: currentDag.title,
    summary: currentDag.summary,
    specVersion: currentDag.specVersion,
    nodes: currentDag.nodes.map((node) =>
      node.id === 'review-chat' ? { ...node, agentId: 'codex' } : node,
    ),
    ...overrides,
  });
}

const tempDirs: string[] = [];

/** 真实临时目录工作区：交付文件的读写都发生在磁盘上。 */
const workspace: WorkspacePort = {
  prepare: async (runId, nodeId) => {
    const dir = await mkdtemp(join(tmpdir(), `amend-${runId}-${nodeId}-`));
    tempDirs.push(dir);
    return dir;
  },
  release: async () => {},
};

/**
 * 假执行器：第 n 次调用写第 n 条预设内容（`undefined` 表示这次什么都不写）。
 * 同时记录每次收到的 prompt，用于验证「问题被回灌」。
 */
function fakeRunner(outputs: Array<string | undefined>): {
  runner: AgentRunner;
  prompts: string[];
  calls: () => number;
} {
  let index = 0;
  const prompts: string[] = [];
  return {
    prompts,
    runner: {
      run: async (request, onChunk) => {
        const text = outputs[Math.min(index, outputs.length - 1)];
        prompts.push(request.stdin ?? request.argv.join(' '));
        index += 1;
        if (text !== undefined) {
          await writeFile(join(request.cwd, PLAN_FILENAME), text, 'utf8');
        }
        onChunk(text ?? '');
        return { ok: true, exitCode: 0, output: text ?? '' };
      },
    },
    calls: () => index,
  };
}

/** 语义非法：引用了目录里不存在的 Agent，能过 schema 但过不了校验。 */
const invalidPlan = JSON.stringify({
  title: '坏图',
  summary: '',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl-chat',
      type: 'implement',
      title: '实现消息模块',
      description: '',
      dependsOn: [],
      files: [],
      agentId: 'ghost',
      maxAttempts: 3,
    },
  ],
});

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
        () => {},
      ),
    ),
  );
});

describe('buildAmendmentPrompt', () => {
  it('给出指令原文、当前图摘要、白名单与锁定节点', () => {
    const prompt = buildAmendmentPrompt(
      '做一个消息模块',
      currentDag,
      '审查那个节点换成 codex',
      catalog,
      { lockedNodeIds: ['impl-chat'] },
    );

    expect(prompt).toContain(PLANNER_AMEND_MARKER);
    expect(prompt).toContain('审查那个节点换成 codex');
    // 紧凑摘要要能看清每个节点是谁、依赖谁、占哪些文件
    expect(prompt).toContain('impl-chat | implement');
    expect(prompt).toContain('agent=claude');
    expect(prompt).toContain('deps=impl-chat');
    expect(prompt).toContain('files=src/chat/**');
    // 已锁定节点必须显式标出来，否则 Agent 无从知道哪些不能碰
    expect(prompt).toContain('已锁定');
    // 白名单只列可用 Agent
    expect(prompt).toContain('可用 agentId 白名单：claude, codex');
    // 交付方式仍然是写文件
    expect(prompt).toContain(PLAN_FILENAME);
    // 上一轮的问题按需回灌
    expect(prompt).not.toContain('上一版被拒绝的原因');
  });

  it('能把 prompt 里的当前图读回来，供回放执行器使用', () => {
    const prompt = buildAmendmentPrompt(
      '目标',
      currentDag,
      '换个 agent',
      catalog,
    );
    const round = extractCurrentDagFromPrompt(prompt);
    expect(round?.nodes.map((node) => node.id)).toEqual(['impl-chat', 'review-chat']);
    expect(round?.nodes[0]?.files).toEqual(['src/chat/**']);
  });
});

describe('amendDag', () => {
  it('读到交付文件就返回修改后的图', async () => {
    const fake = fakeRunner([amended()]);
    const plan = await amendDag(
      '做一个消息模块',
      currentDag,
      '审查那个节点换成 codex',
      catalog,
      { runner: fake.runner, workspace },
    );

    expect(plan.attempts).toBe(1);
    expect(plan.agentId).toBe('claude');
    expect(plan.issues).toHaveLength(0);
    expect(plan.dag.nodes.find((node) => node.id === 'review-chat')?.agentId).toBe(
      'codex',
    );
    expect(fake.calls()).toBe(1);
  });

  it('校验不通过时把问题回灌，第二轮通过', async () => {
    const fake = fakeRunner([invalidPlan, amended()]);
    const plan = await amendDag(
      '做一个消息模块',
      currentDag,
      '实现也换成 codex',
      catalog,
      { runner: fake.runner, workspace },
    );

    expect(plan.attempts).toBe(2);
    expect(plan.issues[0]?.kind).toBe('unknown-agent');
    // 第二轮 prompt 里必须带上上一轮的错误，否则 Agent 会重犯同一个错
    expect(fake.prompts[1]).toContain('上一版被拒绝的原因');
    expect(fake.prompts[1]).toContain('ghost');
  });

  it('连续不合格时抛错，并带上累计问题', async () => {
    const fake = fakeRunner([invalidPlan]);
    await expect(
      amendDag('做一个消息模块', currentDag, '随便改改', catalog, {
        runner: fake.runner,
        workspace,
      }),
    ).rejects.toThrow(DagGenerationError);

    try {
      await amendDag('做一个消息模块', currentDag, '随便改改', catalog, {
        runner: fake.runner,
        workspace,
      });
    } catch (error) {
      const failure = error as DagGenerationError;
      expect(failure.attempts).toBe(3);
      expect(failure.issues.length).toBeGreaterThan(0);
    }
  });

  it('只在回复里贴 JSON 而不写文件，不算交付', async () => {
    // 第三个参数是 undefined：这次调用什么都不写盘
    const fake = fakeRunner([undefined]);
    await expect(
      amendDag('做一个消息模块', currentDag, '换个 agent', catalog, {
        runner: fake.runner,
        workspace,
        // stdout 里明明有合法 JSON，也绝不能被当成答案
        // （runner 的 output 与交付文件是两条通道）
      }),
    ).rejects.toThrow(new RegExp(PLAN_FILENAME));
    expect(fake.calls()).toBe(3);
  });

  it('目录里没有可用 Agent 时直接报错', async () => {
    await expect(
      amendDag('做一个消息模块', currentDag, '换个 agent', [], {
        runner: fakeRunner([amended()]).runner,
        workspace,
      }),
    ).rejects.toThrow(/没有可用的 Agent/);
  });
});

describe.each(['generate','amend'] as const)('%s 的一次性工作区', mode => {
  it.each(['abort','runner','relay'] as const)('发生 %s 时只释放一次；取消后不再启动', async failure => {
    const controller = new AbortController();
    const prepared: string[] = [];
    const released: string[] = [];
    let calls = 0;
    const execution = {
      workspace: {
        async prepare(runId: string, nodeId: string) {
          prepared.push(runId + '/' + nodeId);
          if (failure === 'abort') controller.abort(new Error(failure));
          return '/fixture';
        },
        async release(runId: string, nodeId: string) {
          released.push(runId + '/' + nodeId);
          throw new Error('清理故障不得掩盖原始原因');
        },
      } satisfies WorkspacePort,
      runner: {
        async run(_request, onChunk) {
          calls++;
          if (failure === 'runner') throw new Error(failure);
          onChunk('demo');
          return {ok:true, exitCode:0, output:'demo'};
        },
      } satisfies AgentRunner,
      onEvents() { throw new Error('relay'); },
    };
    const options = {signal:controller.signal};
    const task = mode === 'generate'
      ? generateDag('新建',catalog,execution,options)
      : amendDag('改图',currentDag,'更新',catalog,execution,options);
    await expect(task).rejects.toThrow(failure);
    expect(calls).toBe(failure === 'abort' ? 0 : 1);
    expect(prepared).toHaveLength(1);
    expect(released).toEqual(prepared);
  });
});

function cliAgent(id: string, resume: boolean): AgentProfile {
  return agent({
    id,
    launch: { bin: id, args: ['run'], stdin: true, parser: 'opencode-json' },
    capabilities: { streaming: true, structured: false, resume, tools: true },
    session: resume
      ? { derive: 'hooked', resumeArgs: ['--session', '{session}'] }
      : { derive: 'none', resumeArgs: [] },
  });
}

function diskWorkspace(): {
  workspace: WorkspacePort;
  prepared: string[];
  released: string[];
} {
  const prepared: string[] = [];
  const released: string[] = [];
  return {
    prepared,
    released,
    workspace: {
      prepare: async (runId, nodeId) => {
        const dir = await mkdtemp(join(tmpdir(), `amend-disk-${runId}-${nodeId}-`));
        tempDirs.push(dir);
        prepared.push(runId + '/' + nodeId);
        return dir;
      },
      release: async (runId, nodeId) => {
        released.push(runId + '/' + nodeId);
      },
    },
  };
}

function amendFileRunner(
  files: Array<string | undefined>,
  sessions: Array<string | undefined>,
): { runner: AgentRunner; requests: AgentRunRequest[] } {
  const requests: AgentRunRequest[] = [];
  return {
    requests,
    runner: {
      run: async (request, onChunk) => {
        const index = requests.length;
        requests.push(request);
        const file = files[Math.min(index, Math.max(files.length - 1, 0))];
        if (file !== undefined) {
          await writeFile(join(request.cwd, PLAN_FILENAME), file, 'utf8');
        }
        const session = sessions[Math.min(index, Math.max(sessions.length - 1, 0))];
        if (session) {
          onChunk(JSON.stringify({ type: 'step_start', sessionID: session }) + '\n');
        }
        return { ok: true, exitCode: 0, output: '' };
      },
    },
  };
}

const deliveryDag: Dag = parseDag({
  title: '离线保存',
  summary: '实现离线保存并审查',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl-save',
      type: 'implement',
      title: '实现离线保存',
      description: '保存到本地',
      dependsOn: [],
      files: ['src/save/**'],
      deliverables: [{ path: 'src/save/index.ts' }],
      acceptance: ['保存后重新打开仍能读到'],
      agentId: 'claude',
      maxAttempts: 3,
    },
    {
      id: 'review-save',
      type: 'review',
      title: '审查离线保存',
      description: '核对边界',
      dependsOn: ['impl-save'],
      files: ['src/save/**'],
      acceptance: ['保存失败时不会丢数据'],
      agentId: 'codex',
      maxAttempts: 3,
    },
    {
      id: 'approve-save',
      type: 'approval',
      title: '人工验收',
      description: '',
      dependsOn: ['review-save'],
      files: [],
      executor: 'YG',
      maxAttempts: 3,
    },
    {
      id: 'merge-save',
      type: 'route',
      title: '合并交付',
      description: '',
      dependsOn: ['approve-save'],
      files: [],
      action: 'merge',
      maxAttempts: 3,
    },
  ],
});

const wiredDelivery = JSON.stringify({
  title: deliveryDag.title,
  summary: deliveryDag.summary,
  specVersion: deliveryDag.specVersion,
  nodes: [
    ...deliveryDag.nodes.map((node) => node.id === 'approve-save'
      ? { ...node, dependsOn: ['review-save', 'review-export'] }
      : node),
    {
      id: 'impl-export',
      type: 'implement',
      title: '实现导出',
      description: '导出离线数据',
      dependsOn: [],
      files: ['src/export/**'],
      deliverables: [{ path: 'src/export/index.ts' }],
      acceptance: ['导出文件可以重新导入'],
      agentId: 'claude',
      maxAttempts: 3,
    },
    {
      id: 'review-export',
      type: 'review',
      title: '审查导出',
      description: '核对导出边界',
      dependsOn: ['impl-export'],
      files: ['src/export/**'],
      acceptance: ['导出失败时保留原数据'],
      agentId: 'codex',
      maxAttempts: 3,
    },
  ],
});

describe('改图校验失败重试复用工作区与会话', () => {
  it('续跑同一会话、保持文件改动并发送精简修复提示', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = amendFileRunner([invalidPlan, amended()], ['sess-a', 'sess-a']);
    const plan = await amendDag('做一个消息模块', currentDag, '审查那个节点换成 codex', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id });

    expect(plan.attempts).toBe(2);
    expect(disk.prepared).toHaveLength(1);
    expect(disk.released).toEqual(disk.prepared);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]!.cwd).toBe(fake.requests[1]!.cwd);
    expect(fake.requests[0]!.sessionId).toBeUndefined();
    expect(fake.requests[1]!.sessionId).toBe('sess-a');
    expect(fake.requests[1]!.argv).toEqual(expect.arrayContaining(['--session', 'sess-a']));
    expect(fake.requests[1]!.prompt).toContain('续跑修复');
    expect(fake.requests[1]!.prompt).toContain('ghost');
    expect(fake.requests[1]!.prompt).toContain(PLAN_FILENAME);
    expect(fake.requests[1]!.prompt).toContain(PLANNER_AMEND_MARKER);
    expect(fake.requests[1]!.prompt).not.toContain('## 允许的改动');
  });

  it('不支持 resume 时保持全量改图提示与新会话', async () => {
    const plainAgent = cliAgent('plain-cli', false);
    const disk = diskWorkspace();
    const fake = amendFileRunner([invalidPlan, amended()], ['sess-a', 'sess-a']);
    const plan = await amendDag('做一个消息模块', currentDag, '审查那个节点换成 codex', [...catalog, plainAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: plainAgent.id });

    expect(plan.attempts).toBe(2);
    expect(fake.requests[1]!.sessionId).toBeUndefined();
    expect(fake.requests[1]!.argv).not.toContain('--session');
    expect(fake.requests[1]!.prompt).toContain('## 允许的改动');
    expect(fake.requests[1]!.prompt).toContain('上一版被拒绝的原因');
    expect(fake.requests[1]!.prompt).toContain('ghost');
  });

  it('复用工作区时上一轮留下的交付文件不当作本轮提交', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = amendFileRunner([invalidPlan, undefined], ['sess-a', 'sess-a']);
    await expect(amendDag('做一个消息模块', currentDag, '审查那个节点换成 codex', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id, maxAttempts: 2 })).rejects.toMatchObject({
      name: 'DagGenerationError',
      attempts: 2,
      message: expect.stringContaining(PLAN_FILENAME),
    });
    expect(disk.prepared).toHaveLength(1);
    expect(disk.released).toEqual(disk.prepared);
  });

  it('续跑会话不一致时作废本轮并用全量提示重试', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const repaired = amended({ title: '续跑修复后的图' });
    const fake = amendFileRunner([invalidPlan, amended(), repaired],
      ['sess-a', 'sess-other', 'sess-b']);
    const plan = await amendDag('做一个消息模块', currentDag, '审查那个节点换成 codex', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id, maxAttempts: 2 });

    expect(plan.attempts).toBe(3);
    expect(plan.dag.title).toBe('续跑修复后的图');
    expect(fake.requests[2]!.sessionId).toBeUndefined();
    expect(fake.requests[2]!.argv).not.toContain('--session');
    expect(fake.requests[2]!.prompt).toContain('## 允许的改动');
    expect(fake.requests[2]!.prompt).toContain('续跑未回到原会话');
    expect(plan.issues.map((issue) => issue.kind)).toContain('session-mismatch');
  });

  it('新增实现通过修改未开始审批节点依赖接入交付链并通过校验', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = amendFileRunner([wiredDelivery], ['sess-a']);
    const plan = await amendDag('离线保存需要导出', deliveryDag, '增加导出能力并接入交付', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, {
      agentId: resumeAgent.id,
      requireDeliverables: true,
      lockedNodeIds: ['impl-save', 'review-save'],
    });

    expect(plan.attempts).toBe(1);
    expect(plan.dag.nodes.find((node) => node.id === 'approve-save')?.dependsOn)
      .toEqual(['review-save', 'review-export']);
    expect(plan.dag.nodes.find((node) => node.id === 'review-export')?.dependsOn)
      .toEqual(['impl-export']);
    expect(plan.issues).toEqual([]);
  });

  it('改已锁定节点的 dependsOn 被校验拒绝并把原因回灌', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const lockedChange = JSON.stringify({
      ...JSON.parse(amended()),
      nodes: deliveryDag.nodes.map((node) => node.id === 'review-save'
        ? { ...node, dependsOn: [] }
        : node),
    });
    const fake = amendFileRunner([lockedChange, wiredDelivery], ['sess-a', 'sess-a']);
    const plan = await amendDag('离线保存需要导出', deliveryDag, '增加导出能力并接入交付', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, {
      agentId: resumeAgent.id,
      requireDeliverables: true,
      lockedNodeIds: ['impl-save', 'review-save'],
    });

    expect(plan.attempts).toBe(2);
    expect(plan.issues).toContainEqual(expect.objectContaining({
      kind: 'locked-dependency',
      message: expect.stringContaining('dependsOn'),
    }));
    expect(fake.requests[1]!.prompt).toContain('已开始或已完成');
    expect(fake.requests[1]!.prompt).toContain('dependsOn');
  });

  it('改图提示说明如何用未开始节点的 dependsOn 接入交付链', () => {
    const prompt = buildAmendmentPrompt('离线保存', deliveryDag, '新增导出', [...catalog, cliAgent('resume-cli', true)], {
      lockedNodeIds: ['impl-save'],
    });
    expect(prompt).toContain('运行中新增实现如何接入交付链');
    expect(prompt).toContain('dependsOn');
    expect(prompt).toContain('已锁定节点');
    expect(prompt).toContain('不得修改任何已有节点的 type');
  });
});
