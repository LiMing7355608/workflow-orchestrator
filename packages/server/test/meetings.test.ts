import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentRunResult, AgentRunner } from '@orchestrator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { MockAgentRunner } from '../src/runners.js';

afterEach(() => vi.unstubAllEnvs());

function prompt(request: AgentRunRequest) {
  return request.stdin ?? request.argv.find((arg) => arg.startsWith('WORKFLOW_')) ?? '';
}

it('达到支持票门槛后仍等待人工处理阻断异议，补充约束后重新复核并交付', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-converge-')));
  const mock = new MockAgentRunner();
  const runner: AgentRunner = {
    async run(request, onChunk) {
      const input = prompt(request);
      if (input.startsWith('WORKFLOW_MEETING_REVIEW_JSON')) {
        const context = JSON.parse(input.split('\n').at(-1)!);
        if (context.role.name === '验收审查' && !context.instructions.length) {
          const output = JSON.stringify({
            proposalId: context.proposal.id, stance: 'object', reasoning: '恢复流程缺少验收标准。',
            evidenceIds: ['agenda'], blockers: ['确认恢复流程的验收标准'], gaps: [], resolvedIds: [],
          });
          return { ok: true, exitCode: 0, output };
        }
      }
      if (input.startsWith('WORKFLOW_MEETING_MODERATE_JSON')) {
        return { ok: true, exitCode: 0, output: JSON.stringify({ action: 'converge', reason: '成员支持提案。' }) };
      }
      return mock.run(request, onChunk);
    },
  };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath: join(directory, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '预约助手研讨', agenda: '定义预约流程和离线恢复验收标准', workspaceRoot: directory,
      mode: 'manual', roundControl: 'host', host: { agentId: 'codex' },
      roles: ['产品', '工程', '验收审查'].map((name) => ({ name, responsibility: name + '的核对', prompt: '', agentId: 'codex' })),
    } });
    expect(created.statusCode).toBe(201);
    const url = '/api/meetings/' + created.json().id;
    const post = (path: string, payload?: object) => app.inject({ method: 'POST', url: url + path, payload });
    const read = async () => (await app.inject(url)).json();
    expect((await post('/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).status).toBe('paused'), { timeout: 6000 });
    const waiting = await read();
    expect(waiting.report).toBeUndefined();
    expect(waiting.reviewRounds[0].decision).toMatchObject({ outcome: 'needs_human', support: 2, required: 2,
      moderation: { action: 'converge' },
      objections: [{ role: '验收审查', text: '确认恢复流程的验收标准' }] });
    expect((await post('/note', { text: '刷新后能恢复到上次确认的预约状态' })).statusCode).toBe(200);
    expect((await post('/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).status).toBe('complete'), { timeout: 6000 });
    const finished = await read();
    expect(finished.reviewRounds[1].proposal.id).not.toBe(waiting.reviewRounds[0].proposal.id);
    expect(finished.reviewRounds[1].decision).toMatchObject({ outcome: 'converged', support: 3, objections: [] });
    expect(finished.reportOutcome).toBe('converged');
    expect(finished.report).toContain('刷新后能恢复到上次确认的预约状态');
    expect(finished.report).toContain('本轮复核记录');
  } finally {
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 18000);

it('主持选择继续时把改进目标带进下一轮，直到不足以完成一次复核和汇总', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-budget-')));
  const mock = new MockAgentRunner();
  const prompts: string[] = [];
  const nextFocus = '补齐表单离线时的状态转换与验收示例。';
  const runner: AgentRunner = {
    async run(request, onChunk) {
      const input = prompt(request);
      prompts.push(input);
      if (input.startsWith('WORKFLOW_MEETING_MODERATE_JSON')) {
        const output = JSON.stringify({ action: 'iterate', reason: '需要补齐离线状态顺序。', nextFocus });
        return { ok: true, exitCode: 0, output };
      }
      return mock.run(request, onChunk);
    },
  };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath: join(directory, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const host = { agentId: 'codex', model: 'meeting-shared-model' };
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线表单评审', agenda: '确定离线表单的交付和验收', workspaceRoot: directory,
      mode: 'manual', rounds: 1, roundControl: 'host', host, budget: { maxCalls: 19, maxMinutes: 3 },
      roles: ['产品', '工程'].map((name) => ({ ...host, name, responsibility: name + '复核', prompt: '' })),
    } });
    expect(created.statusCode).toBe(201);
    const url = '/api/meetings/' + created.json().id;
    const read = async () => (await app.inject(url)).json();
    expect((await app.inject({ method: 'POST', url: url + '/discuss' })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).status).toBe('paused'), { timeout: 9000 });
    const stopped = await read();
    expect(stopped.round).toBe(3);
    expect(stopped.discussionBudget).toMatchObject({ calls: 18, maxCalls: 19, finishedAt: expect.any(String),
      stopReason: expect.stringContaining('剩余调用预算不足') });
    expect(stopped.reviewRounds.map((item: { decision: unknown }) => item.decision)).toEqual([
      expect.objectContaining({ outcome: 'continue', nextFocus }), expect.objectContaining({ outcome: 'continue', nextFocus }),
      expect.objectContaining({ outcome: 'needs_human', nextFocus, moderation: expect.objectContaining({ action: 'iterate' }) }),
    ]);
    const receivedFocus = prompts.filter((input) => input.startsWith('WORKFLOW_MEETING_CONTRIBUTION_JSON') && input.includes(nextFocus));
    expect(receivedFocus).toHaveLength(4);
    const finalModeration = prompts.filter((input) => input.startsWith('WORKFLOW_MEETING_MODERATE_JSON')).at(-1)!;
    expect(JSON.parse(finalModeration.split('\n').at(-1)!).budget)
      .toMatchObject({ callsIncludingThisDecision: 18, remainingCallsAfterDecision: 1, nextRoundCalls: 6, reportCalls: 1 });
    expect(stopped.report).toBeUndefined();
    expect((await app.inject({ method: 'POST', url: url + '/summarize' })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).reportOutcome).toBe('unresolved'), { timeout: 4000 });
    expect((await read()).report).toContain(nextFocus);
  } finally {
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 16_000);

it('到达时间预算时请求终止会议 CLI，并保存中断状态', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-deadline-')));
  const timeout = new AbortController();
  const pending: Array<(result: AgentRunResult) => void> = [];
  const cancel = vi.fn(async () => {
    const count = pending.length;
    for (const resolve of pending.splice(0)) resolve({ ok: false, output: '', exitCode: null, cancelled: true });
    return count;
  });
  const runner: AgentRunner = {
    run: () => new Promise((resolve) => pending.push(resolve)),
    cancel,
  };
  let ctx: AppContext | undefined;
  const deadlineSpy = vi.spyOn(AbortSignal, 'timeout');
  try {
    ctx = await buildApp({ logPath: join(directory, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const host = { agentId: 'codex' };
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '会议到期取消', agenda: '检查本轮预算保护', workspaceRoot: directory, mode: 'manual', roundControl: 'host', host,
      roles: ['产品', '工程'].map((name) => ({ ...host, name, responsibility: name + '复核', prompt: '' })),
    } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const url = '/api/meetings/' + id;
    const read = async () => (await app.inject(url)).json();
    deadlineSpy.mockReturnValueOnce(timeout.signal);
    expect((await app.inject({ method: 'POST', url: url + '/discuss' })).statusCode).toBe(200);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    timeout.abort();
    await vi.waitFor(async () => expect((await read()).status).toBe('paused'));
    expect(cancel).toHaveBeenCalledWith({ runId: id });
    const room = await read();
    expect(room.turns.map((turn: { status: string }) => turn.status)).toEqual(['interrupted', 'interrupted']);
    expect(room.discussionBudget).toMatchObject({ calls: 2, stopReason: expect.stringContaining('时间预算') });
  } finally {
    deadlineSpy.mockRestore();
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('分配和修改角色，保留并行调用与人工发言，重启后可读取方案', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-')));
  const logPath = join(directory, 'runtime', 'events.jsonl');
  const requests: AgentRunRequest[] = [];
  const mock = new MockAgentRunner();
  let releaseFirstRound!: () => void;
  const hold = new Promise<void>((resolve) => { releaseFirstRound = resolve; });
  const runner: AgentRunner = {
    async run(request, onChunk) {
      requests.push(request);
      if (prompt(request).startsWith('WORKFLOW_MEETING_CONTRIBUTION_JSON')) await hold;
      return mock.run(request, onChunk);
    },
  };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath, logger: false, runner });
    const { app } = ctx;
    const settings = {
      title: '教学协作会议', agenda: '决定离线示例的范围', workspaceRoot: directory, mode: 'auto', rounds: 2,
      host: { agentId: 'codex', model: 'test-meeting-model' }, roles: [],
    };
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: settings });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    const url = '/api/meetings/' + id;
    const read = async () => (await app.inject(url)).json();
    const post = (path: string, payload?: object) => app.inject({ method: 'POST', url: url + path, payload });

    expect((await post('/organize')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).roles).toHaveLength(2));
    const organized = await read();
    expect(organized.rosterNeedsReview).toBe(true);
    expect(organized.roles).toEqual(Array(2).fill(expect.objectContaining({ agentId: '', positioning: expect.any(String), prompt: expect.any(String) })));
    expect(organized.roles.every((role: { model?: string }) => role.model === undefined)).toBe(true);
    expect((await post('/discuss')).statusCode).toBe(409);
    const roles = organized.roles.map((role: { name: string }, index: number) => ({ ...role, ...settings.host, prompt: index === 0 ? '核对验收：' + role.name : '' }));
    const updated = { ...settings, roles, revision: organized.revision };
    const configured = await post('/settings', updated);
    expect(configured.statusCode).toBe(200);
    expect(configured.json()).toMatchObject({ mode: 'auto', roles, rosterNeedsReview: false });
    expect((await post('/settings', updated)).statusCode).toBe(409);
    expect((await post('/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => {
      const activity = (await app.inject('/api/agents/activity')).json();
      expect(activity.intervals.filter((turn: { status: string; runId: string }) => turn.runId === id && turn.status === 'running')).toHaveLength(2);
    });
    expect((await post('/note', { text: '增加人工验收用例' })).statusCode).toBe(200);
    releaseFirstRound();
    await vi.waitFor(async () => expect((await read()).status).toBe('complete'), { timeout: 5000 });
    const room = await read();
    expect(room.report).toContain('增加人工验收用例');
    expect(room.messages.filter((message: { kind: string }) => message.kind === 'agent')).toHaveLength(4);
    const contributions = requests.filter((item) => prompt(item).startsWith('WORKFLOW_MEETING_CONTRIBUTION_JSON'));
    expect(contributions.map((item) => item.model)).toEqual(Array(4).fill(settings.host.model));
    expect(new Set(contributions.map((item) => item.cwd)).size).toBe(4);
    expect(new Set(contributions.map((item) => item.nodeId)).size).toBe(4);
    expect(requests.some((item) => prompt(item).includes('"round":2'))).toBe(true);
    expect(Buffer.from((await app.inject(url + '/report')).rawPayload).toString('utf8')).toBe(room.report + '\n');
    expect(await readFile(join(directory, '.workflow-orchestrator', 'meetings', id, 'solution.md'), 'utf8')).toBe(room.report + '\n');
    expect((await post('/note', { text: '第二个验收用例' })).json().reportStale).toBe(true);
    expect((await post('/summarize')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).status).toBe('complete'), { timeout: 3000 });
    expect((await read()).report).toContain('第二个验收用例');
    expect((await read()).round).toBe(2);

    await app.close();
    ctx = await buildApp({ logPath, logger: false, runner });
    const recovered = (await ctx.app.inject(url)).json();
    expect(recovered).toMatchObject({ id, status: 'complete', round: 2, reportStale: false });
    expect(recovered.report).toContain('第二个验收用例');
    expect((await ctx.app.inject({ method: 'DELETE', url })).statusCode).toBe(200);
    expect((await ctx.app.inject(url)).statusCode).toBe(404);
    await expect(stat(join(directory, '.workflow-orchestrator', 'meetings', id))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(directory, 'runtime', 'meetings', id + '.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await ctx.app.close();
    ctx = await buildApp({ logPath, logger: false, runner });
    expect((await ctx.app.inject('/api/meetings')).json()).toEqual([]);
  } finally {
    releaseFirstRound();
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

it('删除讨论中的会议会取消调用并保留同目录的项目文件', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-remove-')));
  const sourceFile = join(directory, 'project.txt');
  let started = false;
  let aborted = false;
  const runner: AgentRunner = {
    async run(request) {
      started = true;
      const signal = request.signal!;
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      aborted = signal.aborted;
      return { ok: false, exitCode: null, output: '', error: 'cancelled' };
    },
  };
  let ctx: AppContext | undefined;
  try {
    await writeFile(sourceFile, '项目文件');
    ctx = await buildApp({ logPath: join(directory, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '待删除的会议', agenda: '核对范围', workspaceRoot: directory, mode: 'manual', rounds: 1,
      host: { agentId: 'codex' },
      roles: [{ name: '产品经理', responsibility: '核对验收条件', prompt: '', agentId: 'codex' }],
    } });
    expect(created.statusCode).toBe(201);
    const url = '/api/meetings/' + created.json().id;
    expect((await app.inject({ method: 'POST', url: url + '/discuss' })).statusCode).toBe(200);
    await vi.waitFor(() => expect(started).toBe(true));
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(200);
    expect(aborted).toBe(true);
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await app.inject('/api/agents/activity')).json().intervals).toEqual([]);
    expect(await readFile(sourceFile, 'utf8')).toBe('项目文件');
  } finally {
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('重新进入页面或重启后可恢复规格，关联会议与其主持决议后交给 PM', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'workflow-interview-resume-')));
  const logPath = join(directory, 'runtime', 'events.jsonl');
  const mock = new MockAgentRunner();
  const prompts: string[] = [];
  const runner: AgentRunner = {
    async run(request, onChunk) {
      const text = prompt(request);
      prompts.push(text);
      if (text.includes('"meetingDecisions":[{')) {
        const output = JSON.stringify({ status: 'ready', spec: '# 会议确认后的设计规格\n\n交付一页离线课程表。使用合成课程数据，用户可按星期筛选，并在刷新后保留筛选条件。' });
        onChunk(output);
        return { ok: true, output, exitCode: 0 };
      }
      return mock.run(request, onChunk);
    },
  };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath, logger: false, runner });
    const appFor = () => ctx!.app;
    const read = async (url: string) => (await appFor().inject(url)).json();
    const post = (url: string, payload?: object) => appFor().inject({ method: 'POST', url, payload });
    const created = await post('/api/specs', { idea: '想要一个简单的学校课程表', agentId: 'codex', workspaceRoot: directory });
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    expect((await read('/api/specs'))[0]).toMatchObject({ id, status: 'thinking' });
    const specUrl = '/api/specs/' + id;
    await vi.waitFor(async () => expect((await read(specUrl)).status).toBe('question'));
    const first = await read(specUrl);

    await appFor().close();
    ctx = await buildApp({ logPath, logger: false, runner });
    expect(await read(specUrl)).toMatchObject({ id, rounds: first.rounds, status: 'question' });
    const host = { agentId: 'codex' };
    const meeting = await post('/api/meetings', {
      title: '课程表范围评审', agenda: '确认离线展示及筛选验收', workspaceRoot: directory, sourceSpecId: id,
      mode: 'manual', host, roundControl: 'host', rounds: 4,
      roles: [{ ...host, name: '验收', responsibility: '核对用户流程', prompt: '' }],
    });
    expect(meeting.statusCode).toBe(201);
    const roomUrl = '/api/meetings/' + meeting.json().id;
    expect((await read('/api/meetings?specId=' + id))[0].id).toBe(meeting.json().id);
    expect((await post(roomUrl + '/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read(roomUrl)).status).toBe('complete'), { timeout: 5000 });
    const room = await read(roomUrl);
    expect(room.round).toBe(1);
    expect(room.reviewRounds.map((round: { decision: { outcome: string } }) => round.decision.outcome))
      .toEqual(['converged']);
    expect(room.discussionBudget).toMatchObject({ calls: 5, maxCalls: 42, finishedAt: expect.any(String) });
    expect(room.messages.map((entry: { kind: string }) => entry.kind)).toEqual(['agent', 'host']);

    expect((await post(specUrl + '/adopt-meeting', { meetingId: room.id, revision: first.revision })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read(specUrl)).status).toBe('ready'));
    const ready = await read(specUrl);
    expect(ready.meetings[0]).toMatchObject({ id: room.id, report: room.report });
    expect(prompts.some((text) => text.includes('"meetingDecisions":[{') && text.includes('课程表范围评审'))).toBe(true);
    const run = await post('/api/runs', { specId: id, title: '课程表', goal: '交接规格', workspaceRoot: directory, reviewPlan: true });
    expect(run.statusCode).toBe(201);
    expect((await read(roomUrl)).linkedRunId).toBe(id);
    expect(await read('/api/specs')).not.toContainEqual(expect.objectContaining({ id }));
  } finally {
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
