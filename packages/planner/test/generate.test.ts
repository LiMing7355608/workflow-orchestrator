import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_AGENT_PROFILES,
  type AgentProfile,
  type AgentRunRequest,
  type AgentRunner,
  type WorkspacePort,
} from '@orchestrator/core';
import {
  DagGenerationError,
  PLAN_FILENAME,
  PLANNER_PROMPT_MARKER,
  generateDag,
  pickPlannerAgent,
  usablePlannerAgents,
} from '../src/generate';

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
  agent({ id: 'opencode', availability: 'installed' }),
  agent({ id: 'trae', enabled: false }),
  agent({ id: 'gone', availability: 'missing' }),
];

const workspace: WorkspacePort = {
  prepare: async (runId, nodeId) => `/tmp/${runId}/${nodeId}`,
  release: async () => {},
};

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {})));
});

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
        const dir = await mkdtemp(join(tmpdir(), 'planner-disk-'));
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

/** 假 CLI：按轮写交付文件并发出会话事件，记录每次请求。 */
function fileRunner(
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

/** 假执行器：按顺序吐出预设输出，并记录被调用了几次。 */
function fakeRunner(outputs: string[]): {
  runner: AgentRunner;
  calls: () => number;
} {
  let index = 0;
  let count = 0;
  return {
    runner: {
      run: async (_request, onChunk) => {
        count += 1;
        const text = outputs[Math.min(index, outputs.length - 1)] ?? '';
        index += 1;
        onChunk(text);
        return { ok: true, exitCode: 0, output: text };
      },
    },
    calls: () => count,
  };
}

const validPlan = JSON.stringify({
  title: '核心功能',
  summary: '测试用图',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl-core',
      type: 'implement',
      title: '实现核心',
      description: '做点什么',
      dependsOn: [],
      files: ['src/core/**'],
      agentId: 'claude',
      maxAttempts: 3,
    },
    {
      id: 'review-core',
      type: 'review',
      title: '审查核心',
      description: '看看做得对不对',
      dependsOn: ['impl-core'],
      files: ['src/core/**'],
      agentId: 'opencode',
      maxAttempts: 3,
    },
  ],
});

/** 语义非法：引用了目录里不存在的 Agent，能过 schema 但过不了校验。 */
const invalidPlan = JSON.stringify({
  title: '坏图',
  summary: '',
  specVersion: 'v1.0',
  nodes: [
    {
      id: 'impl-core',
      type: 'implement',
      title: '实现',
      description: '',
      dependsOn: [],
      files: [],
      agentId: 'ghost',
      maxAttempts: 3,
    },
  ],
});

describe('规划 Agent 选择', () => {
  it('排除未启用与未安装的，ready 且结构化输出优先', () => {
    const usable = usablePlannerAgents(catalog);
    expect(usable.map((item) => item.id)).toEqual(['claude', 'opencode']);
    expect(pickPlannerAgent(catalog)?.id).toBe('claude');
  });

  it('显式指定时不做二次筛选，让调用方拿到明确结果', () => {
    expect(pickPlannerAgent(catalog, 'gone')?.id).toBe('gone');
    expect(pickPlannerAgent(catalog, 'nope')).toBeUndefined();
  });
});

describe('用 Agent 生成 DAG', () => {
  it('一次就通过时返回图与来源', async () => {
    const fake = fakeRunner([validPlan]);
    const plan = await generateDag('做一个核心功能', catalog, {
      runner: fake.runner,
      workspace,
    });

    expect(plan.dag.nodes).toHaveLength(2);
    expect(plan.attempts).toBe(1);
    expect(plan.agentId).toBe('claude');
    expect(plan.issues).toHaveLength(0);
    expect(fake.calls()).toBe(1);
  });

  it('首次不合法会把问题回灌后重试，第二次通过', async () => {
    const fake = fakeRunner([invalidPlan, validPlan]);
    const plan = await generateDag('做一个核心功能', catalog, {
      runner: fake.runner,
      workspace,
    });

    expect(plan.attempts).toBe(2);
    expect(fake.calls()).toBe(2);
    // 成功也要留下踩过的坑，作为排障线索
    expect(plan.issues.length).toBeGreaterThan(0);
    expect(plan.issues[0]?.kind).toBe('unknown-agent');
  });

  it('连续不合格时抛错并带上 issues', async () => {
    const fake = fakeRunner([invalidPlan]);
    await expect(
      generateDag('做一个核心功能', catalog, { runner: fake.runner, workspace }, { maxAttempts: 2 }),
    ).rejects.toThrow(DagGenerationError);

    try {
      await generateDag('做一个核心功能', catalog, { runner: fake.runner, workspace }, { maxAttempts: 2 });
    } catch (error) {
      const failure = error as DagGenerationError;
      expect(failure.issues.length).toBeGreaterThan(0);
      expect(failure.attempts).toBe(2);
    }
  });

  it('输出不是 JSON 时同样重试', async () => {
    const fake = fakeRunner(['我不太确定该怎么拆，先聊聊需求吧。', validPlan]);
    const plan = await generateDag('做一个核心功能', catalog, {
      runner: fake.runner,
      workspace,
    });
    expect(plan.attempts).toBe(2);
  });

  it('能容忍 JSON 被代码块包裹与前后废话', async () => {
    const noisy = `好的，这是计划：\n\`\`\`json\n${validPlan}\n\`\`\`\n以上。`;
    const fake = fakeRunner([noisy]);
    const plan = await generateDag('做一个核心功能', catalog, {
      runner: fake.runner,
      workspace,
    });
    expect(plan.dag.title).toBe('核心功能');
  });

  it('Agent 执行失败时抛错而不是当成空图', async () => {
    const runner: AgentRunner = {
      run: async () => ({ ok: false, exitCode: 2, output: '', error: 'boom' }),
    };
    await expect(
      generateDag('做一个核心功能', catalog, { runner, workspace }, { maxAttempts: 1 }),
    ).rejects.toThrow(/boom/);
  });

  it('目录里没有可调度的 Agent 时明确报错', async () => {
    await expect(
      generateDag('随便什么', [agent({ id: 'x', availability: 'missing' })], {
        runner: fakeRunner([validPlan]).runner,
        workspace,
      }),
    ).rejects.toThrow(/没有可用的 Agent/);
  });

  it('每次规划用独立的临时工作区，不会读到上一轮的交付文件', async () => {
    const prepared: Array<{ runId: string; nodeId: string }> = [];
    const tracking: WorkspacePort = {
      prepare: async (runId, nodeId) => {
        prepared.push({ runId, nodeId });
        return `/tmp/${runId}/${nodeId}`;
      },
      release: async () => {},
    };

    const fake = fakeRunner([validPlan, validPlan]);
    await generateDag('写一个计算器', catalog, {
      runner: fake.runner,
      workspace: tracking,
    });
    await generateDag('写一份 README', catalog, {
      runner: fake.runner,
      workspace: tracking,
    });

    expect(prepared).toHaveLength(2);
    // 目录复用会让上一轮的 .orchestrator-plan.json 被当成这一轮的结果
    expect(prepared[0]?.runId).not.toBe(prepared[1]?.runId);
  });

  it('prompt 里带自查标记与可用白名单', async () => {
    let captured = '';
    const runner: AgentRunner = {
      run: async (request, onChunk) => {
        captured = request.stdin ?? request.argv.join(' ');
        onChunk(validPlan);
        return { ok: true, exitCode: 0, output: validPlan };
      },
    };

    await generateDag('做一个核心功能', catalog, { runner, workspace });
    expect(captured).toContain(PLANNER_PROMPT_MARKER);
    expect(captured).toContain('claude');
    // 未启用的不该出现在白名单里
    expect(captured).not.toContain('trae');
  });
});

it('ACP 规划可从正文提交任务图，校验拒绝时记录重试原因', async () => {
  const prompts: string[] = [];
  const retries: Array<[number, string]> = [];
  const planner = agent({ id: 'dsh-acp', transport: 'acp',
    launch: { bin: 'dsh', args: ['--profile', 'acp'], stdin: true, parser: 'plain' } });
  const runner: AgentRunner = {
    async run(request, onChunk) {
      prompts.push(request.stdin ?? '');
      expect(request.policy).toBe('default');
      const output = prompts.length === 1 ? invalidPlan : validPlan;
      onChunk(output);
      return { ok: true, exitCode: 0, output };
    },
  };

  const result = await generateDag('做一个核心功能', [...catalog, planner], {
    runner, workspace,
    workspaceFiles: async () => ['src/core/index.ts'],
    onRetry: (attempt, reason) => { retries.push([attempt, reason]); },
  }, { agentId: planner.id });
  expect(result.dag.nodes.map((node) => node.id)).toEqual(['impl-core', 'review-core']);
  expect(result.attempts).toBe(2);
  expect(prompts[0]).toContain('只在最终回复提交完整任务图 JSON');
  expect(prompts[0]).toContain('src/core/index.ts');
  expect(prompts[1]).toContain('ghost');
  expect(retries).toHaveLength(1);
  expect(retries[0]).toEqual([1, expect.stringContaining('ghost')]);
});

it('第三轮带最近候选图与待修问题，不再要求修复已解决的错误', async () => {
  const prompts: string[] = [];
  const missing = JSON.stringify({ title: '第二轮基准', nodes: [{ id: 'review', title: '复核', type: 'review', agentId: 'claude', dependsOn:['gone-input'] }] });
  const outputs = [invalidPlan, missing, validPlan];
  const runner: AgentRunner = { async run(request, onChunk) {
    const output = outputs[prompts.length]!;
    prompts.push(request.prompt ?? '');
    onChunk(output);
    return { ok:true, exitCode:0, output };
  } };
  const result = await generateDag('生成计划', catalog, { runner, workspace });
  expect(result.attempts).toBe(3);
  expect(prompts[1]).toContain('ghost');
  expect(prompts[2]).not.toContain('ghost');
  expect(prompts[2]).toContain('gone-input');
  expect(prompts[2]).toContain('第二轮基准');
  expect(result.issues.map(issue => issue.kind)).toEqual(['unknown-agent','missing-dependency']);
});

it('sends a single full specification and an explicit bounded budget to CodeBuddy PM', async () => {
  const marker = 'end-of-specification-retained-in-full';
  const goal = '很长的规格。'.repeat(2500) + marker;
  const workbuddy = { ...DEFAULT_AGENT_PROFILES.find(profile => profile.id === 'workbuddy')!, enabled: true, availability: 'ready' as const };
  const records: string[] = [];
  const plan = await generateDag(goal,[...catalog,workbuddy], {
    workspace,
    runner: { async run(request,onChunk) {
      const prompt = request.prompt!;
      expect(prompt).toContain(goal);
      expect(prompt.split(marker)).toHaveLength(2);
      expect(prompt.split('\n').find(line => line.startsWith('GOAL:'))!.length).toBeLessThanOrEqual(246);
      expect(prompt).toContain('使用 Write 一次写完任务图');
      expect(prompt).toContain('B 和 C 分别依赖 A');
      expect(prompt).toContain('不要为了卡片排列或编号添加依赖');
      expect(request).toMatchObject({timeoutMs:840_000,progressGraceMs:60_000,observeTurnActivity:true});
      onChunk(validPlan);
      return {ok:false,exitCode:null,output:validPlan,timedOut:true,
        diagnostic:{kind:'timeout',timeoutSource:'overall',limitMs:900_000}};
    } },
    onRecoverOutput(reason) { records.push(reason); },
  }, {agentId:'workbuddy'});
  expect(plan.attempts).toBe(1);
  expect(records).toEqual([expect.stringContaining('900 秒')]);
});

it.each(['', '{"nodes":[]}', invalidPlan])('never silently redispatches a timed-out planner after checking its evidence', async (output) => {
  let calls = 0;
  const runner: AgentRunner = { async run(_request, emit) {
    calls++; if (output) emit(output);
    return { ok:false, exitCode:null, timedOut:true, output };
  } };
  await expect(generateDag('验证超时', catalog, {runner, workspace})).rejects.toThrow('没有自动重新调用');
  expect(calls).toBe(1);
});

it.each([408, 504])('does not redispatch after upstream HTTP %s without calling it a local timeout', async (status) => {
  const pm = agent({id:'fixture-api',transport:'http-model',timeoutMs:35_000});
  let calls = 0;
  await expect(generateDag('验证服务超时', [...catalog,pm], { workspace, runner: { async run(request) {
    calls++;
    expect(request.timeoutMs).toBe(35_000);
    return {ok:false, exitCode:null, output:'', timedOut:false, error:'上游 HTTP ' + status,
      diagnostic:{kind:'http', timeoutSource:'provider', status}};
  } } }, {agentId:pm.id})).rejects.toThrow('上游 HTTP ' + status + '；未发现完整任务图，没有自动重新调用');
  expect(calls).toBe(1);
});

it('按本机实施能力给出示例，不能把未安装的 Agent 作为成功分工', async () => {
  const planner = agent({ id: 'pm', transport: 'http-model' });
  planner.capabilities.tools = false;
  const prompts: string[] = [];
  const out = (agentId: string) => JSON.stringify({ title:'离线保存', nodes:[
    { id:'save', type:'implement', title:'保存', agentId },
  ] });
  const runner: AgentRunner = { async run(request, onChunk) {
    prompts.push(request.prompt!);
    const output = out(prompts.length === 1 ? 'gone' : 'opencode');
    onChunk(output);
    return { ok:true, exitCode:0, output };
  } };
  const plan = await generateDag('支持离线保存', [planner, ...catalog.filter(agent => agent.id !== 'claude')],
    { runner, workspace }, { agentId: 'pm' });
  expect(prompts[0]).toContain('"agentId": "opencode"');
  expect(prompts[0]).not.toContain('"agentId": "claude"');
  expect(prompts[1]).toContain('未安装');
  expect(plan).toMatchObject({ attempts:2, issues:[{kind:'agent-not-installed'}], dag:{nodes:[{agentId:'opencode'}]} });
});

it('仅有文本模型时，严格交付不空耗调用，独立规格审查仍可规划', async () => {
  const text = agent({ id:'pm', transport:'http-model' });
  text.capabilities.tools = false;
  const prompts: string[] = [];
  const runner: AgentRunner = { async run(request, onChunk) {
    prompts.push(request.prompt!);
    const output = JSON.stringify({ title:'审查规格', nodes:[{id:'check', type:'review', title:'检查', agentId:'pm'}] });
    onChunk(output);
    return { ok:true, exitCode:0, output };
  } };
  const available = [text, ...catalog.filter(item => !item.enabled || item.availability === 'missing')];
  await expect(generateDag('交付巡检单', available, { runner,workspace }, { requireDeliverables:true }))
    .rejects.toMatchObject({ attempts:0, issues:[{ kind:'agent-tools-required' }] });
  expect(prompts).toHaveLength(0);
  const review = await generateDag('评审巡检单规格', available, { runner,workspace });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('"type": "review"');
  expect(review.dag.nodes[0]?.agentId).toBe('pm');
});

describe('校验失败重试复用工作区与会话', () => {
  it('同一轮 generateDag 只准备一次工作区，续跑同一会话并发送精简修复提示', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = fileRunner([invalidPlan, validPlan], ['sess-1', 'sess-1']);
    const plan = await generateDag('做一个核心功能', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id });

    expect(plan.attempts).toBe(2);
    expect(disk.prepared).toHaveLength(1);
    expect(disk.released).toEqual(disk.prepared);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]!.cwd).toBe(fake.requests[1]!.cwd);
    expect(fake.requests[0]!.sessionId).toBeUndefined();
    expect(fake.requests[0]!.argv).not.toContain('--session');
    expect(fake.requests[1]!.sessionId).toBe('sess-1');
    expect(fake.requests[1]!.argv).toEqual(expect.arrayContaining(['--session', 'sess-1']));
    expect(fake.requests[1]!.prompt).toContain('续跑修复');
    expect(fake.requests[1]!.prompt).toContain('ghost');
    expect(fake.requests[1]!.prompt).toContain(PLAN_FILENAME);
    expect(fake.requests[1]!.prompt).toContain(PLANNER_PROMPT_MARKER);
    expect(fake.requests[1]!.prompt).not.toContain('## 分解方法');
  });

  it('不支持 resume 时退回全量提示与新会话', async () => {
    const plainAgent = cliAgent('plain-cli', false);
    const disk = diskWorkspace();
    const fake = fileRunner([invalidPlan, validPlan], ['sess-1', 'sess-1']);
    const plan = await generateDag('做一个核心功能', [...catalog, plainAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: plainAgent.id });

    expect(plan.attempts).toBe(2);
    expect(disk.prepared).toHaveLength(1);
    expect(fake.requests[1]!.sessionId).toBeUndefined();
    expect(fake.requests[1]!.argv).not.toContain('--session');
    expect(fake.requests[1]!.prompt).toContain('## 分解方法');
    expect(fake.requests[1]!.prompt).toContain('ghost');
  });

  it('支持 resume 但上一轮没拿到 session id 时仍走全量提示', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = fileRunner([invalidPlan, validPlan], [undefined, undefined]);
    const plan = await generateDag('做一个核心功能', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id });

    expect(plan.attempts).toBe(2);
    expect(fake.requests[1]!.sessionId).toBeUndefined();
    expect(fake.requests[1]!.argv).not.toContain('--session');
    expect(fake.requests[1]!.prompt).toContain('## 分解方法');
  });

  it('复用工作区时上一轮留下的交付文件不当作本轮提交', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const fake = fileRunner([invalidPlan, undefined], ['sess-1', 'sess-1']);
    await expect(generateDag('做一个核心功能', [...catalog, resumeAgent], {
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

  it('续跑返回不同会话时作废本轮并用全量提示重试，最多只多一次', async () => {
    const resumeAgent = cliAgent('resume-cli', true);
    const disk = diskWorkspace();
    const repaired = JSON.stringify({ ...JSON.parse(validPlan), title: '续跑修复后的图' });
    const fake = fileRunner([invalidPlan, validPlan, repaired],
      ['sess-1', 'sess-other', 'sess-new']);
    const plan = await generateDag('做一个核心功能', [...catalog, resumeAgent], {
      runner: fake.runner,
      workspace: disk.workspace,
    }, { agentId: resumeAgent.id, maxAttempts: 2 });

    expect(plan.attempts).toBe(3);
    expect(plan.dag.title).toBe('续跑修复后的图');
    expect(fake.requests).toHaveLength(3);
    expect(fake.requests[1]!.sessionId).toBe('sess-1');
    expect(fake.requests[1]!.argv).toEqual(expect.arrayContaining(['--session', 'sess-1']));
    expect(fake.requests[2]!.sessionId).toBeUndefined();
    expect(fake.requests[2]!.argv).not.toContain('--session');
    expect(fake.requests[2]!.prompt).toContain('## 分解方法');
    expect(fake.requests[2]!.prompt).toContain('续跑未回到原会话');
    expect(disk.prepared).toHaveLength(1);
    expect(disk.released).toEqual(disk.prepared);
    expect(plan.issues.map((issue) => issue.kind)).toContain('session-mismatch');
  });
});
