import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunRequest, AgentRunResult, AgentRunner } from '@orchestrator/core';
import { afterEach, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { MockAgentRunner } from '../src/runners.js';

afterEach(() => vi.unstubAllEnvs());

function prompt(request: AgentRunRequest) {
  return request.stdin ?? request.prompt ?? request.argv.find((arg) => arg.startsWith('WORKFLOW_') || arg.includes('PLANNER_OUTPUT_JSON')) ?? '';
}

function planFor(issues: Array<{ id: string; input?: string; kind: string }> = []) {
  return {
    summary: '先冻结静态课表范围。端侧筛选和刷新恢复按离线方式验收。',
    scope: ['星期筛选、课堂样例和离线打开'], exclusions: ['账号与远程存储'],
    userFlows: ['打开首页后选择星期，查看课程和无课状态。'],
    architecture: ['以静态页面读取内置课程数组并更新筛选结果。'],
    rollout: ['按步骤执行离线验收，保存结果后发布静态页面。'],
    tasks: [
      { id: 'T1', title: '定义课程数据', stage: '基础', owner: '产品', objective: '固定离线课程样例',
        steps: ['加入数学和英语样例'], dependsOn: [], artifacts: ['courses.json'],
        acceptance: [{ procedure: '读取数据文件', expected: '包含两门课程及各自星期' }] },
      { id: 'T2', title: '实现并复验星期筛选', stage: '交付', owner: '验收', objective: '断开网络仍可筛选',
        steps: ['按星期读取内置课程', '覆盖空结果与刷新恢复'], dependsOn: ['T1'], artifacts: ['index.html', '离线验收记录'],
        acceptance: [{ procedure: '断网后从本地打开，选择星期一', expected: '显示数学且无网络请求' }],
        issueIds: issues.map(({ id }) => id), state: issues.some((issue) => issue.kind === 'human' && !issue.input) ? 'conditional' : 'ready',
      },
    ],
  };
}

const answer = (value: object): AgentRunResult => ({ ok: true, exitCode: 0, output: JSON.stringify(value) });

it('交接预览与失效确认只读：不初始化目录、不提交空仓库，也不重建已移走的项目', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'git');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-preview-')));
  const project = join(root, 'project');
  const ctx = await buildApp({ logPath: join(root, 'runtime', 'events.jsonl'), logger: false });
  try {
    await mkdir(project);
    const agent = { agentId: 'codex' };
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线课表', agenda: '做一页可以断网查看的课程表。', workspaceRoot: project, mode: 'manual', host: agent,
      roles: ['前端', '验收'].map((name) => ({ ...agent, name, responsibility: name, prompt: '' })),
    } });
    expect(made.statusCode, made.body).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const preview = () => ctx.app.inject(url + '/draft-preview');
    const confirm = (token: string) => ctx.app.inject({ method: 'POST', url: url + '/start-execution', payload: { token } });
    const initial = await preview();
    expect(initial.statusCode).toBe(200);
    await expect(stat(join(project, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });

    const git = (...args: string[]) => execFileSync('git', args, { cwd: project, windowsHide: true, encoding: 'utf8' });
    git('init', '-q');
    const exclude = join(project, '.git', 'info', 'exclude');
    await mkdir(join(project, '.git', 'info'), { recursive: true });
    await writeFile(exclude, 'local-only\n');
    expect((await preview()).statusCode).toBe(200);
    expect((await confirm('stale')).statusCode).toBe(409);
    expect(git('branch', '--list')).toBe('');
    expect(await readFile(exclude, 'utf8')).toBe('local-only\n');

    const moved = join(root, 'moved');
    await rename(project, moved);
    expect((await preview()).statusCode).toBe(400);
    expect((await confirm(initial.json().token)).statusCode).toBe(400);
    await expect(stat(project)).rejects.toMatchObject({ code: 'ENOENT' });
    await rename(moved, project);
    const ready = await preview();
    const created = await confirm(ready.json().token);
    expect(created.statusCode, created.body).toBe(201);
    expect(git('rev-parse', '--verify', 'HEAD').trim()).toBeTruthy();
    expect(await readFile(exclude, 'utf8')).toContain('local-only\n.worktrees/');
    await vi.waitFor(() => expect(ctx.store.snapshot.runs[created.json().id]?.planDraft).toBeDefined(), { timeout: 7000 });
  } finally {
    await ctx.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

it('会议交接校验预览，重启后仍等待人工确认草案，重复请求复用运行', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-early-meeting-')));
  const logPath = join(root, 'runtime', 'events.jsonl');
  const replay = new MockAgentRunner(true);
  const cancelled: string[] = [];
  const planned: AgentRunRequest[] = [];
  const runner: AgentRunner = {
    async cancel({ runId }) { cancelled.push(runId); return 1; },
    async run(request, onChunk) {
      const source = prompt(request);
      if (source.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')) {
        if (JSON.parse(source.split('\n').at(-1)!).role.name === '前端') {
          return answer({ approach: '用内置数据渲染静态课表。', findings: [] });
        }
        const signal = request.signal!;
        if (!signal.aborted) await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
        return { ok: false, exitCode: null, output: '', cancelled: true };
      }
      if (source.includes('PLANNER_OUTPUT_JSON')) planned.push(request);
      return replay.run(request, onChunk);
    },
  };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath, logger: false, runner });
    const agent = { agentId: 'codex', model:'meeting-only-early-fixture' };
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线课表', agenda: '做一页可以断网查看的课程表。', workspaceRoot: root, mode: 'manual', host: agent,
      roles: ['前端', '验收'].map((name) => ({ ...agent, name, responsibility: name, prompt: '' })),
    } });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id;
    const url = '/api/meetings/' + id;
    const post = (action: string, payload?: object) => ctx!.app.inject({ method: 'POST', url: url + '/' + action, payload });
    const get = async () => (await ctx!.app.inject(url)).json();
    await post('discuss');
    await vi.waitFor(async () => expect(await get()).toMatchObject({
      status: 'running',
      focused: { phase: 'independent', reviews: [expect.objectContaining({ author: '前端' })] },
      turns: expect.arrayContaining([expect.objectContaining({ lane: '验收', status: 'running' })]),
    }));
    const preview = async () => (await ctx!.app.inject(url + '/draft-preview')).json();
    const before = await preview();
    expect(before).toMatchObject({ title: '离线课表', workspaceRoot: root, replay: true, token: expect.any(String) });
    expect((await post('note', { text: '先只显示周一课程。' })).statusCode).toBe(200);
    expect((await post('start-execution')).statusCode).toBe(400);
    expect((await post('start-execution', { token: before.token })).statusCode).toBe(409);
    expect((await get()).status).toBe('running');
    expect(cancelled).toHaveLength(0);
    expect(planned).toHaveLength(0);
    const standard = await ctx.app.inject({ method: 'POST', url: '/api/runs', payload: {
      title: '离线课表', goal: '断网查看', workspaceRoot: root, sourceMeetingId: id,
    } });
    expect(standard.statusCode).toBe(409);

    const { token } = await preview();
    const responses = await Promise.all([post('start-execution', { token }), post('start-execution', { token })]);
    const created = responses.find(({ statusCode }) => statusCode === 201);
    expect(responses.map(({ statusCode }) => statusCode).sort(), responses.map(({ body }) => body).join('\n'))
      .toEqual([201, 409]);
    const runId = created!.json().id;
    expect(cancelled).toEqual([id]);
    expect(await get()).toMatchObject({ status: 'paused', linkedRunId: runId, earlyExecutionRunId: runId,
      turns: expect.arrayContaining([expect.objectContaining({ lane: '验收', status: 'interrupted' })]),
    });
    const projectRun = join(root, '.workflow-orchestrator', 'runs', runId);
    const spec = await readFile(join(projectRun, 'spec.md'), 'utf8');
    for (const text of ['做一页可以断网查看的课程表。', '先只显示周一课程。', '用内置数据渲染静态课表。']) expect(spec).toContain(text);
    expect(JSON.parse(await readFile(join(projectRun, 'meeting-handoff.json'), 'utf8'))).toMatchObject({
      mode: 'early', meetings: [{ meetingId: id, review: { phase: 'independent' } }],
    });
    await vi.waitFor(() => expect(ctx!.store.snapshot.runs[runId]?.planDraft).toBeDefined(), { timeout: 7000 });
    const revision = ctx.store.snapshot.runs[runId]!.planDraft!.revision;
    expect(ctx.store.snapshot.runs[runId]?.reviewPlan).toBe(true);
    const dispatched = () => ctx!.store.eventsForRun(runId).filter(e => e.type === 'run.frozen' || e.type === 'node.started');
    expect(dispatched()).toHaveLength(0);
    expect(planned).toHaveLength(1);
    expect(prompt(planned[0]!)).toContain('先只显示周一课程。');
    expect(planned[0]?.model).not.toBe('meeting-only-early-fixture');
    expect(ctx.store.snapshot.runs[runId]?.meetingTeam).toBeUndefined();
    const duplicate = await post('start-execution', { token });
    expect(duplicate.statusCode).toBe(200);
    expect(duplicate.json().id).toBe(runId);
    await ctx.app.close();
    ctx = await buildApp({ logPath, logger: false, runner });
    const recovered = await post('start-execution');
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json().id).toBe(runId);
    expect(ctx.store.snapshot.runs[runId]?.meetingHandoff).toMatchObject({ mode: 'early', hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect((await ctx.app.inject('/api/runs/' + runId + '/meeting-trace')).json()).toMatchObject({
      mode: 'early', unavailable: false, meetings: [{ meetingId: id, tasks: [] }],
    });
    expect((await get()).decisionRunId).toBeUndefined();
    expect(planned).toHaveLength(1);
    const approve = (revision: string) => ctx!.app.inject({ method: 'POST',
      url: '/api/runs/' + runId + '/plan-review/approve', payload: { revision } });
    expect((await approve('72ac6d75-ba03-4ccb-b498-26595fcac89e')).statusCode).toBe(409);
    expect(dispatched()).toHaveLength(0);
    const approved = await approve(revision);
    expect(approved.statusCode, approved.body).toBeLessThan(300);
    await vi.waitFor(() => expect(dispatched().some(e => e.type === 'node.started')).toBe(true), { timeout: 7000 });
    expect(dispatched().filter(e => e.type === 'run.frozen')).toHaveLength(1);
    const stopped = await ctx.app.inject({ method: 'POST', url: '/api/runs/' + runId + '/stop' });
    expect(stopped.statusCode).toBe(200);
    await vi.waitFor(async () => {
      const run = (await ctx!.app.inject('/api/runs/' + runId)).json();
      expect(run.nodes.some((node: { status: string }) => node.status === 'running')).toBe(false);
    }, { timeout: 5000 });
  } finally {
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}, 15_000);

it('在当前会议只重试失败的调用，合入结果后继续本轮', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-turn-retry-')));
  const logPath = join(root, 'runtime', 'events.jsonl');
  const calls: AgentRunRequest[] = [];
  let releaseRetry: () => void = () => {};
  const finishRetry = new Promise<void>((resolve) => { releaseRetry = resolve; });
  const runner: AgentRunner = { async run(request) {
    calls.push(request);
    const source = prompt(request);
    if (source.startsWith('WORKFLOW_MEETING_DELIVERY_JSON')) {
      expect(JSON.parse(source.split('\n').at(-1)!).independent).toEqual(expect.arrayContaining([
        expect.objectContaining({ author: '前端', approach: '前端确认使用静态页面。' }),
        expect.objectContaining({ author: '验收', approach: '验收确认离线可用。' }),
      ]));
      return answer(planFor());
    }
    if (request.model === 'test-frontend') {
      if (calls.filter(({ model }) => model === 'test-frontend').length === 1) {
        return { ok: false, exitCode: 1, output: '', error: '连接中断', diagnostic: { kind: 'connection' } };
      }
      await finishRetry;
      return answer({ approach: '前端确认使用静态页面。', findings: [] });
    }
    return answer({ approach: '验收确认离线可用。', findings: [] });
  } };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath, logger: false, runner });
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '课表评审', agenda: '确认离线用例', workspaceRoot: root, mode: 'manual', host: { agentId: 'codex' },
      roles: [
        { agentId: 'codex', model: 'test-frontend', name: '前端', responsibility: '界面', prompt: '' },
        { agentId: 'codex', model: 'test-qa', name: '验收', responsibility: '断网验证', prompt: '' },
      ],
    } });
    expect(made.statusCode, made.body).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const get = async () => (await ctx!.app.inject(url)).json();
    const post = (path: string, payload?: object) => ctx!.app.inject({ method: 'POST', url: url + path, payload });
    expect((await post('/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await get()).toMatchObject({
      status: 'running', round: 1, focused: { phase: 'independent', reviews: [{ author: '验收' }] },
      turns: expect.arrayContaining([expect.objectContaining({ lane: '前端', canRetry: true, status: 'failed', error: '连接中断' })]),
    }));
    const failure = (await get()).turns.find((turn: { lane: string }) => turn.lane === '前端');
    const decision = '/turns/' + failure.id + '/decision';
    expect(calls).toHaveLength(2);
    await ctx.app.close();
    ctx = await buildApp({ logPath, logger: false, runner });
    expect((await get()).status).toBe('paused');
    expect((await post('/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await get()).turns.find((turn: { id: string }) => turn.id === failure.id).canRetry).toBe(true));
    expect(calls).toHaveLength(2);

    const responses = await Promise.all([post(decision, { decision: 'retry' }), post(decision, { decision: 'retry' })]);
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    await vi.waitFor(async () => expect((await get()).turns.find((turn: { id: string }) => turn.id === failure.id)).toMatchObject({
      status: 'running', attempts: 2,
    }));
    releaseRetry();
    await vi.waitFor(async () => expect(await get()).toMatchObject({ status: 'complete', round: 1, canHandoff: true }));
    const room = await get();
    expect(room.turns.find((turn: { id: string }) => turn.id === failure.id)).toMatchObject({
      model: 'test-frontend', status: 'completed', canRetry: false, attempts: 2,
    });
    const retries = calls.filter(({ model }) => model === 'test-frontend');
    expect(retries).toHaveLength(2);
    expect(prompt(retries[0]!)).toBe(prompt(retries[1]!));
    expect(calls.filter(({ model }) => model === 'test-qa')).toHaveLength(1);
    expect((await post(decision, { decision: 'retry' })).statusCode).toBe(409);
  } finally {
    releaseRetry();
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);

it('跳过失败的争议核查后按已有评审继续，并保留失败原因', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-turn-skip-')));
  const concern = { title: '离线验收', question: '断网时能否打开？', impact: 'blocking',
    kind: 'design', criterion: '断网后打开首页', evidenceIds: ['agenda'] };
  const calls: string[] = [];
  const runner: AgentRunner = { async run(request) {
    const source = prompt(request);
    const marker = source.split('\n')[0]!;
    calls.push(marker);
    const input = JSON.parse(source.split('\n').at(-1)!);
    if (marker === 'WORKFLOW_MEETING_INDEPENDENT_JSON') {
      return answer({ approach: '采用离线课表。', findings: input.role.name === '前端' ? [concern] : [] });
    }
    if (marker === 'WORKFLOW_MEETING_TRIAGE_JSON') {
      return answer({ groups: [{ sourceIds: ['R1-1'], title: concern.title, question: concern.question, checker: '验收' }] });
    }
    if (marker === 'WORKFLOW_MEETING_INVESTIGATE_JSON') return { ok: false, exitCode: 1, output: '', error: '客户端超时' };
    return answer(planFor(input.issues));
  } };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath: join(root, 'runtime', 'events.jsonl'), logger: false, runner });
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线课表', agenda: '核对离线使用', workspaceRoot: root, mode: 'manual', host: { agentId: 'codex' },
      roles: ['前端', '验收'].map((name) => ({ agentId: 'codex', name, responsibility: name, prompt: '' })),
    } });
    expect(made.statusCode, made.body).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const get = async () => (await ctx!.app.inject(url)).json();
    await ctx.app.inject({ method: 'POST', url: url + '/discuss' });
    await vi.waitFor(async () => expect(await get()).toMatchObject({
      focused: { phase: 'issues' },
      turns: expect.arrayContaining([expect.objectContaining({ lane: '验收', canRetry: true, error: '客户端超时' })]),
    }), { timeout: 5_000 });
    const failure = (await get()).turns.find((turn: { canRetry: boolean }) => turn.canRetry);
    expect((await ctx.app.inject({ method: 'POST', url: url + '/turns/' + failure.id + '/decision',
      payload: { decision: 'skip' } })).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await get()).toMatchObject({ status: 'complete', reportOutcome: 'unresolved' }));
    const room = await get();
    expect(room.turns.find((turn: { id: string }) => turn.id === failure.id)).toMatchObject({
      skipped: true, canRetry: false, error: '客户端超时',
    });
    expect(calls.filter((marker) => marker === 'WORKFLOW_MEETING_INVESTIGATE_JSON')).toHaveLength(1);
    expect(calls).toContain('WORKFLOW_MEETING_DELIVERY_JSON');
  } finally {
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 10_000);

it('独立评审往返一次，关键争议只复验受影响任务，完整计划保留证据并写入 PM 运行', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-focused-')));
  const mock = new MockAgentRunner(true);
  const prompts: AgentRunRequest[] = [];
  const concern = { title: '离线路径', question: '弱网刷新时星期筛选能否恢复？', impact: 'blocking',
    kind: 'design', criterion: '从断网环境重新打开后选择星期一并验证结果', evidenceIds: ['agenda', 'bad-evidence'] };
  const minor = { ...concern, title: '验收环境记录', question: '验收记录是否写明浏览器版本？', impact: 'minor' };
  let malformed = true;
  const runner: AgentRunner = { async run(request, onChunk) {
    prompts.push(request);
    const source = prompt(request);
    if (!source.startsWith('WORKFLOW_MEETING_')) return mock.run(request, onChunk);
    const input = JSON.parse(source.split('\n').at(-1)!);
    if (source.startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')) {
      expect(input).not.toHaveProperty('independent');
      expect(input).not.toHaveProperty('discussion');
      if (input.role.name === '产品' && malformed) {
        malformed = false;
        return answer({ wrong: true });
      }
      return answer({ approach: input.role.name + '独立给出离线设计。', findings: input.role.name === '验收' ? [concern, minor] : [concern] });
    }
    if (source.startsWith('WORKFLOW_MEETING_TRIAGE_JSON')) return answer({ groups: [{
      sourceIds: ['R1-1', 'R2-1', 'invented'], title: concern.title, question: concern.question, checker: '验收',
    }] });
    if (source.startsWith('WORKFLOW_MEETING_INVESTIGATE_JSON')) return answer({ findings: input.issues.map(({ id }: { id: string }) => ({
      issueId: id, analysis: '课程和筛选状态均可在端侧验证。', revision: '每次刷新从内置数据重建筛选。', evidenceIds: ['agenda'],
    })) });
    if (source.startsWith('WORKFLOW_MEETING_DELIVERY_JSON')) {
      expect(input.independent).toHaveLength(2);
      expect(input.investigations).toEqual(expect.arrayContaining([expect.objectContaining({ analysis: expect.any(String) })]));
      return answer({ ...planFor(input.issues), reader: { goal: '不必连网，学生也知道下一节是什么课。',
        scope: ['查看周一到周五的课程'], journey: ['打开书签选择星期一，看到当天上课安排。'],
        experience: ['无课时显示明确提示。'], milestones: [{ label: '先试课表', outcome: '可以切换日期。', taskIds: ['T2'] }],
        delivery: ['本地课表和试用说明'] } });
    }
    if (source.startsWith('WORKFLOW_MEETING_VERIFY_JSON')) {
      expect(input.revised.map(({ id }: { id: string }) => id)).toEqual(['T2']);
      return answer({ checks: input.issues.map(({ id }: { id: string }) => ({
        issueId: id, verdict: 'addressed', taskIds: ['T2'], explanation: '通过 T2 的断网和刷新复验要求。',
      })) });
    }
    return mock.run(request, onChunk);
  } };
  const agent = { agentId: 'codex' };
  let ctx: AppContext | undefined;
  const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
  try {
    ctx = await buildApp({ logPath: join(root, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const created = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线课表', agenda: '确认离线星期筛选的首期边界。', workspaceRoot: root, mode: 'manual',
      roundControl: 'host', budget: { maxMinutes: 1, maxCalls: 1 }, host: agent,
      roles: ['产品', '验收'].map((name) => ({ ...agent, name, responsibility: name, prompt: '' })),
    } });
    const id = created.json().id;
    const url = '/api/meetings/' + id;
    const get = async () => (await app.inject(url)).json();
    timeoutSpy.mockClear();
    await app.inject({ method: 'POST', url: url + '/discuss' });
    await vi.waitFor(async () => expect((await get()).status).toBe('complete'), { timeout: 5000 });
    const room = await get();
    expect(timeoutSpy).not.toHaveBeenCalled();
    expect(room).toMatchObject({ canHandoff: true, reportOutcome: 'converged', round: 1 });
    expect(room.turns).toHaveLength(6);
    expect(prompts).toHaveLength(7);
    expect(prompts.every(({ timeoutMs, observeTurnActivity }) => timeoutMs === 900_000 && observeTurnActivity)).toBe(true);
    expect(room.turns.find((turn: { lane: string }) => turn.lane === '产品').attempts).toBe(2);
    expect(room.focused.issues[0].sources).toHaveLength(2);
    expect(room.focused.issues[0].sources[0].evidenceIds).toEqual(['agenda']);
    expect(room.focused.openIssueIds).toEqual(['I-R2-2']);
    expect(room.report).toContain('操作：断网后从本地打开，选择星期一 预期：显示数学且无网络请求');
    expect(room.report).toContain('上游完成后可执行。 一般事项随验收核对。');
    expect(room.report).toContain('上游：T1 定义课程数据');
    expect((await app.inject(url + '/report')).body).toBe(room.report + '\n');
    const technical = (await app.inject(url + '/handoff')).json();
    expect(technical.plan.tasks).toHaveLength(2);
    expect(technical.plan).not.toHaveProperty('reader');
    expect(technical).not.toHaveProperty('pendingReaderDraft');
    expect(room).not.toHaveProperty('pendingReaderDraft');
    expect(room.humanBrief).toMatchObject({ meetingId: id, revision: room.revision, round: 1, mode: 'chair' });
    expect(room.humanBrief.reportSha256).toBe(createHash('sha256').update((await app.inject(url + '/report')).rawPayload).digest('hex'));
    expect(room.humanBrief.receipts).toMatchObject({ to:'chair',members:expect.arrayContaining([expect.objectContaining({independent:'returned',verifications:[room.focused.issues[0].id]})]) });
    expect(room.humanBrief.markdown).toContain('学生也知道下一节是什么课');
    expect(room.humanBrief.markdown).toContain('1 项争议有可追溯的复验回执');
    expect(room.humanBrief.markdown).toContain('示例回放');
    expect(room.humanBrief.markdown).not.toContain('courses.json');
    const publishedBrief = join(root, '.workflow-orchestrator', 'meetings', id, 'project-plan-v0-r1.md');
    expect(await readFile(publishedBrief, 'utf8')).toBe(room.humanBrief.markdown);

    const run = await app.inject({ method: 'POST', url: '/api/runs', payload: {
      title: '创建课表项目', goal: '加入人工验收补充', workspaceRoot: root, sourceMeetingId: id,
      plannerAgentId: 'codex', reviewPlan: true,
    } });
    expect(run.statusCode).toBe(201);
    const spec = await readFile(join(root, '.workflow-orchestrator', 'runs', run.json().id, 'spec.md'), 'utf8');
    expect(spec).toContain(room.report);
    expect(spec).toContain('加入人工验收补充');
    expect(spec).not.toContain('学生也知道下一节是什么课');
    expect((await get()).decisionRunId).toBe(run.json().id);
    expect((await app.inject('/api/runs/' + run.json().id + '/meeting-trace')).json()).toMatchObject({
      mode: 'formal', unavailable: false, meetings: [{ meetingId: id, current: 'same', round: 1, tasks: [
        { id: 'T1', artifacts: ['courses.json'], links: [] },
        { id: 'T2', state: 'ready', acceptance: planFor().tasks[1]!.acceptance, links: [] },
      ] }],
    });
    expect(await readFile(join(root, '.workflow-orchestrator', 'runs', run.json().id, 'meeting-handoff.json'), 'utf8')).toContain('courses.json');
    await vi.waitFor(async () => expect((await app.inject('/api/runs/' + run.json().id + '/plan-review')).statusCode).toBe(200),
      { timeout: 8000 });
    expect(prompts.some((request) => request.runId === run.json().id && prompt(request).includes('断网后从本地打开，选择星期一'))).toBe(true);
  } finally {
    timeoutSpy.mockRestore();
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 16_000);

it('先落盘有条件计划，裁决后只追踪受影响争议且保留早期记录', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-conditional-')));
  const called: string[] = [];
  const replay = new MockAgentRunner(true);
  let trialPrompt = '';
  const runner: AgentRunner = { async run(request, onChunk) {
    const source = prompt(request);
    if (!source.startsWith('WORKFLOW_MEETING_')) {
      if (source.includes('PLANNER_OUTPUT_JSON')) trialPrompt = source;
      return replay.run(request, onChunk);
    }
    const marker = source.split('\n')[0]!;
    called.push(marker);
    const input = JSON.parse(source.split('\n').at(-1)!);
    const replies: Record<string, () => object> = {
      WORKFLOW_MEETING_INDEPENDENT_JSON: () => ({ approach: '根据已知材料先交付静态原型。', findings: input.role.name === '产品' ? [{
        title: '课程来源', question: '是否含真实课程身份？', kind: 'human', impact: 'blocking',
        criterion: '由负责人说明首期样例数据边界', evidenceIds: ['agenda'],
      }] : [] }),
      WORKFLOW_MEETING_TRIAGE_JSON: () => ({ groups: [{ sourceIds: ['R1-1'], title: '课程来源', question: '首版是否使用模拟课程？',
        recommendation: '使用模拟课程，并且不接入帐号系统。' }] }),
      WORKFLOW_MEETING_INVESTIGATE_JSON: () => ({ findings: input.issues.map(({ id }: { id: string }) =>
        ({ issueId: id, analysis: '采纳已经提交的模拟数据约束。', revision: '验收使用模拟课程。', evidenceIds: ['agenda'] })) }),
      // A malformed optional reader must not cost another model call, reject the valid plan, or bypass adjudication.
      WORKFLOW_MEETING_DELIVERY_JSON: () => ({...planFor(input.issues), reader:{ goal:'不完整的阅读稿' }}),
      WORKFLOW_MEETING_VERIFY_JSON: () => ({ checks: input.issues.map(({ id }: { id: string }) =>
        ({ issueId: id, taskIds: ['T2'], verdict: 'addressed', explanation: '按裁决仅使用本地测试数据。' })) }),
    };
    const result = replies[marker]?.();
    return answer(result ?? {});
  } };
  const agent = { agentId: 'codex' };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath: join(root, 'runtime', 'events.jsonl'), logger: false, runner });
    const { app } = ctx;
    const made = await app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '课表待裁决', agenda: '决定数据与离线验收', workspaceRoot: root, mode: 'manual', host: agent,
      roles: ['产品', '验收'].map((name) => ({ ...agent, name, responsibility: name, prompt: '' })),
    } });
    expect(made.statusCode).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const read = async () => (await app.inject(url)).json();
    const post = (path: string, payload?: object) => app.inject({ method: 'POST', url: url + path, payload });
    await post('/discuss');
    await vi.waitFor(async () => expect((await read()).status).toBe('complete'), { timeout: 5000 });
    const waiting = await read();
    expect(waiting).toMatchObject({ needsAdjudication: true, canHandoff: false, reportOutcome: 'unresolved', runHandoff: 'trial' });
    expect(waiting.report).toContain('有条件交付');
    expect(waiting.humanBrief).toMatchObject({ mode: 'derived', round: 1 });
    expect(waiting.humanBrief.markdown).toContain('首版是否使用模拟课程？');
    expect(waiting.humanBrief.markdown).not.toContain('已确认的选择');
    expect(waiting.report).toContain('模拟课程');
    expect(called).toHaveLength(4);
    const experiment = join(root, 'experiment');
    const createTrial = (payload: object) => app.inject({ method: 'POST', url: '/api/runs', payload: {
      title: '用会议规格做离线实验', goal: '只跑离线筛选实验', workspaceRoot: experiment,
      sourceMeetingId: waiting.id, sourceMeetingRound: waiting.round, plannerAgentId: 'codex', ...payload,
    } });
    expect((await createTrial({})).statusCode).toBe(409);
    expect((await createTrial({ sourceMeetingTrial: true, sourceMeetingRound: waiting.round + 1 })).statusCode).toBe(409);
    const trialRun = await createTrial({ sourceMeetingTrial: true, reviewPlan: false });
    expect(trialRun.statusCode, trialRun.body).toBe(201);
    const trialId = trialRun.json().id;
    await vi.waitFor(async () => expect((await app.inject('/api/runs/' + trialId + '/plan-review')).statusCode).toBe(200),
      { timeout: 7000 });
    expect(ctx.store.snapshot.runs[trialId]).toMatchObject({ reviewPlan: true, sourceMeetingId: waiting.id });
    expect(ctx.store.snapshot.runs[trialId]?.frozenAt).toBeUndefined();
    expect(trialPrompt).toContain('本次试运行范围');
    expect(trialPrompt).toContain(experiment);
    expect(trialPrompt).toContain('只跑离线筛选实验');
    expect(trialPrompt).toContain(waiting.report);
    const provenance = join(experiment, '.workflow-orchestrator', 'runs', trialId, 'meeting-handoff.json');
    expect(JSON.parse(await readFile(provenance, 'utf8'))).toMatchObject({ mode: 'trial', meetings: [{ meetingId: waiting.id }] });
    const trace = async () => (await app.inject('/api/runs/' + trialId + '/meeting-trace')).json();
    expect(await trace()).toMatchObject({ mode: 'trial', unavailable: false, meetings: [{ meetingId: waiting.id, current: 'same' }] });
    expect((await read()).decisionRunId).toBeUndefined();
    expect((await post('/discuss')).statusCode).toBe(409);
    await post('/note', { text: '正在查材料，稍后答复。' });
    expect((await post('/discuss')).statusCode).toBe(409);
    const { id: batchId, questions } = waiting.adjudications[0];
    const answers = [{ questionId: questions[0].id, text: '只用模拟课程。' }];
    expect((await post('/adjudicate', { batchId, answers })).statusCode).toBe(200);
    expect((await post('/adjudicate', { batchId, answers })).statusCode).toBe(409);
    await post('/discuss');
    await vi.waitFor(async () => expect((await read()).canHandoff).toBe(true));
    const completed = await read();
    expect(called.filter((name) => name === 'WORKFLOW_MEETING_INDEPENDENT_JSON')).toHaveLength(2);
    expect(called.filter((name) => name === 'WORKFLOW_MEETING_VERIFY_JSON')).toHaveLength(1);
    expect(completed.focusedHistory[0].outcome).toBe('unresolved');
    expect(completed.report).toContain('只用模拟课程');
    expect(completed.humanBrief).toMatchObject({ round: 2, revision: completed.revision });
    expect(completed.humanBrief.markdown).toContain('你已确认的选择');
    expect(completed.humanBrief.markdown).toContain('只用模拟课程');
    const sealed = join(root,'.workflow-orchestrator','meetings',waiting.id);
    expect(await readFile(join(sealed,'project-plan-v0-r1.md'),'utf8')).toBe(waiting.humanBrief.markdown);
    expect(await readFile(join(sealed,'project-plan-v0-r2.md'),'utf8')).toBe(completed.humanBrief.markdown);
    expect(await trace()).toMatchObject({ mode: 'trial', meetings: [{ current: 'changed', round: waiting.round,
      tasks: [{ id: 'T1' }, { id: 'T2', state: 'conditional' }],
    }] });
  } finally {
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);

it('暂停并重启后从未完成的阶段继续，保留已完成的独立评审', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-meeting-resume-')));
  const logPath = join(root, 'runtime', 'events.jsonl');
  const calls: string[] = [];
  let waitForPause = true;
  const runner: AgentRunner = { async run(request) {
    const marker = prompt(request).split('\n')[0]!;
    calls.push(marker);
    if (marker === 'WORKFLOW_MEETING_INDEPENDENT_JSON') return answer({ approach: '离线完成课表首期验收。', findings: [] });
    if (waitForPause) {
      waitForPause = false;
      const signal = request.signal!;
      if (!signal.aborted) await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
      return { ok: false, exitCode: null, output: '', cancelled: true };
    }
    return answer(planFor());
  } };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath, logger: false, runner });
    const agent = { agentId: 'codex' };
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '课表研判恢复', agenda: '确认离线星期筛选', workspaceRoot: root, mode: 'manual', host: agent,
      roles: ['产品', '验收'].map((name) => ({ ...agent, name, responsibility: name, prompt: '' })),
    } });
    expect(made.statusCode).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const post = (action: string) => ctx!.app.inject({ method: 'POST', url: url + '/' + action });
    expect((await post('discuss')).statusCode).toBe(200);
    await vi.waitFor(() => expect(waitForPause).toBe(false));
    expect((await post('pause')).json()).toMatchObject({ status: 'paused', focused: { phase: 'revision' } });
    await ctx.app.close();
    ctx = await buildApp({ logPath, logger: false, runner });
    expect((await post('discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await ctx!.app.inject(url)).json()).toMatchObject({
      status: 'complete', round: 1, canHandoff: true,
    }));
    expect(calls).toEqual([
      'WORKFLOW_MEETING_INDEPENDENT_JSON', 'WORKFLOW_MEETING_INDEPENDENT_JSON',
      'WORKFLOW_MEETING_DELIVERY_JSON', 'WORKFLOW_MEETING_DELIVERY_JSON',
    ]);
  } finally {
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 12_000);

it('跳过未通过格式校验的计划书后，可以只重新生成计划书', async () => {
  vi.stubEnv('AGENT_RUNNER', 'mock');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-plan-retry-')));
  const calls: string[] = [];
  let makingPlan = false;
  const runner: AgentRunner = { async run(request) {
    const marker = prompt(request).split('\n')[0]!;
    calls.push(marker);
    if (marker === 'WORKFLOW_MEETING_INDEPENDENT_JSON') return answer({ approach: '离线验收采用虚构课程。', findings: [] });
    return answer(makingPlan ? planFor() : { summary: '遗漏了具体的计划任务。' });
  } };
  let ctx: AppContext | undefined;
  try {
    ctx = await buildApp({ logPath: join(root, 'runtime', 'events.jsonl'), logger: false, runner });
    const agent = { agentId: 'codex' };
    const made = await ctx.app.inject({ method: 'POST', url: '/api/meetings', payload: {
      title: '离线课表', agenda: '确定本地筛选与验收', workspaceRoot: root, mode: 'manual', host: agent,
      roles: [{ ...agent, name: '验收角色', responsibility: '定义操作与预期', prompt: '' }],
    } });
    expect(made.statusCode).toBe(201);
    const url = '/api/meetings/' + made.json().id;
    const start = () => ctx!.app.inject({ method: 'POST', url: url + '/discuss' });
    const read = async () => (await ctx!.app.inject(url)).json();
    expect((await start()).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read()).turns).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: '修订完整开发计划', canRetry: true, diagnostic: { kind: 'format' } }),
    ])));
    const failed = (await read()).turns.find((turn: { canRetry: boolean }) => turn.canRetry);
    expect((await ctx.app.inject({ method: 'POST', url: url + '/turns/' + failed.id + '/decision',
      payload: { decision: 'skip' } })).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await read()).toMatchObject({ status: 'complete', reportOutcome: 'unresolved', canHandoff: false }));
    makingPlan = true;
    expect((await start()).statusCode).toBe(200);
    await vi.waitFor(async () => expect(await read()).toMatchObject({ status: 'complete', canHandoff: true, round: 2 }));
    expect(calls).toEqual([
      'WORKFLOW_MEETING_INDEPENDENT_JSON', 'WORKFLOW_MEETING_DELIVERY_JSON',
      'WORKFLOW_MEETING_DELIVERY_JSON', 'WORKFLOW_MEETING_DELIVERY_JSON',
    ]);
  } finally {
    await ctx?.app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 10_000);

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
      if (prompt(request).startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON')) await hold;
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
    expect(room.reportStale).toBe(true);
    expect(room.messages.filter((message: { kind: string }) => message.kind === 'agent')).toHaveLength(2);
    const contributions = requests.filter((item) => prompt(item).startsWith('WORKFLOW_MEETING_INDEPENDENT_JSON'));
    expect(contributions.map((item) => item.model)).toEqual(Array(2).fill(settings.host.model));
    expect(new Set(contributions.map((item) => item.cwd)).size).toBe(2);
    expect(new Set(contributions.map((item) => item.nodeId)).size).toBe(2);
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
      roles: [{ ...host, name: '验收', responsibility: '核对用户流程', prompt: '只给验收执行者的私有风格' }],
    });
    expect(meeting.statusCode).toBe(201);
    const roomUrl = '/api/meetings/' + meeting.json().id;
    expect((await read('/api/meetings?specId=' + id))[0].id).toBe(meeting.json().id);
    expect((await post(roomUrl + '/discuss')).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read(roomUrl)).status).toBe('complete'), { timeout: 5000 });
    const room = await read(roomUrl);
    expect(room.round).toBe(1);
    expect(room.focused).toMatchObject({ outcome: 'converged', phase: 'delivered' });
    expect(room.discussionBudget).toBeUndefined();
    expect(room.turns).toHaveLength(2);
    expect(room.messages.map((entry: { kind: string }) => entry.kind)).toEqual(['agent', 'host']);

    expect((await post(specUrl + '/adopt-meeting', { meetingId: room.id, revision: first.revision })).statusCode).toBe(200);
    await vi.waitFor(async () => expect((await read(specUrl)).status).toBe('ready'));
    const ready = await read(specUrl);
    expect(ready.meetings[0]).toMatchObject({ id: room.id, report: room.report });
    expect((await post(specUrl + '/adopt-meeting', { meetingId: room.id, revision: ready.revision })).statusCode).toBe(409);
    // Simulate a newer, confirmed review whose summary and roster are unchanged.
    // The persisted evidence still needs to replace the old adoption snapshot.
    await appFor().close();
    const meetingFile = join(directory, '.workflow-orchestrator', 'meetings', room.id, 'meeting.json');
    const updated = JSON.parse(await readFile(meetingFile, 'utf8'));
    expect(updated.focused.evidence.length).toBeGreaterThan(0);
    updated.focused.evidence[0].label = 'Updated confirmed evidence';
    await writeFile(meetingFile, JSON.stringify(updated));
    ctx = await buildApp({ logPath, logger: false, runner });
    const adopted = await post(specUrl + '/adopt-meeting', { meetingId: room.id, revision: ready.revision });
    expect(adopted.statusCode, adopted.body).toBe(200);
    await vi.waitFor(async () => expect((await read(specUrl)).status).toBe('ready'));
    const refreshed = await read(specUrl);
    expect(refreshed.meetings).toHaveLength(1);
    expect(refreshed.meetings[0].review.evidence[0].label).toBe('Updated confirmed evidence');
    expect(ready.meetings[0].roles).toEqual([{ name: '验收', responsibility: '核对用户流程' }]);
    expect(prompts.some((text) => text.includes('"meetingDecisions":[{') && text.includes('课程表范围评审'))).toBe(true);
    const run = await post('/api/runs', { specId: id, title: '课程表', goal: '交接规格', workspaceRoot: directory, reviewPlan: true });
    expect(run.statusCode).toBe(201);
    expect(run.json().meetingTeam).toBeUndefined();
    expect(ctx.store.snapshot.runs[id]?.meetingTeam).toBeUndefined();
    expect(await read(roomUrl)).toMatchObject({ linkedRunId: id, decisionRunId: id });
    expect(await read('/api/runs/' + id + '/meeting-trace')).toMatchObject({
      mode: 'interview', unavailable: false, meetings: [{ meetingId: room.id, current: 'same' }],
    });
    const handedOff = JSON.parse(await readFile(join(directory, '.workflow-orchestrator', 'runs', id, 'meeting-handoff.json'), 'utf8'));
    expect(handedOff.meetings[0]).toMatchObject({ meetingId: room.id, review: { plan: room.focused.plan, evidence: updated.focused.evidence } });
    expect(await read('/api/specs')).not.toContainEqual(expect.objectContaining({ id }));
  } finally {
    await ctx?.app.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

it.each(['design','human','fact','wrong-task','blocking'] as const)('chair settles only covered, delegated choices: %s', async scenario => {
  const {runFocusedMeeting}=await import('../src/meeting-convergence.js');
  const kind=scenario==='human'||scenario==='fact'?scenario:'design';
  const review:import('../src/meeting-delivery.js').FocusedReview={
    revision:1,number:1,phase:'revision',evidence:[],reviewers:['产品'],
    reviews:[{author:'产品',approach:'离线优先',findings:[]}],
    issues:[{id:'I-1',kind,title:'课程读取',question:'如何读取？',impact:scenario==='blocking'?'blocking':'material',sources:[]}],
    investigated:[],investigations:[],verified:[],checks:[],warnings:[],
  };
  let calls=0;
  const result=await runFocusedMeeting({
    roles:[],agenda:'课表',known:new Map(),evidence:[],signal:new AbortController().signal,
    get:()=>review,save:async update=>update(review),
    call:async (_who,_title,_desc,_prompt,schema)=>{
      calls++;
      return schema.parse({...planFor(review.issues),rulings:[{issueId:'I-1',
        taskIds:[scenario==='wrong-task'?'T1':'T2'],decision:'采用内置数据，断网后打开首页筛选。'}]});
    }
  });
  expect(calls).toBe(1);
  expect(result.outcome).toBe(scenario==='design'?'converged':'unresolved');
  expect(review.checks.map(c=>c.by)).toEqual(scenario==='design'?['主持人']:[]);
});
