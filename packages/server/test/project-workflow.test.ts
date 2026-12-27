import { shortIdentity, releaseLabel } from '../src/delivery-identity.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';
import { RunStore } from '../src/store.js';
import { projectOutputPath, projectRunPath } from '../src/project-files.js';
import { publishedBlobs } from '../src/published-snapshot.js';
import { saveTaskDelivery, saveIntegratedDelivery } from '../src/deliveries.js';

const apps: AppContext[] = [];
const dirs: string[] = [];

async function temp() {
  const directory = await mkdtemp(join(tmpdir(), 'workflow-v2-'));
  dirs.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map(({ app }) => app.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

function git(root: string, ...args: string[]) {
  return execFileSync('git', ['-C', root, '-c', 'user.name=Workflow Test', '-c', 'user.email=test@example.invalid', ...args], {
    encoding: 'utf8', windowsHide: true,
  }).trim();
}

const specText = '# 社团公告工具\n\n## 范围\n只做离线公告创建。\n\n## 验收\n填标题和正文后，列表出现一条记录，刷新后仍可查看。';
const dag = {
  title: '社团公告工具',
  nodes: [
    { id: 'implement', type: 'implement', title: '实现公告页面', files: ['index.html'], deliverables: [{ path: 'index.html', description: '可离线打开的公告页' }], acceptance: ['填写并保存公告后可以查看'], agentId: 'codex' },
    { id: 'review', type: 'review', title: '审查公告验收', dependsOn: ['implement'], acceptance: ['打开页面验证公告流程'], agentId: 'codex' },
    { id: 'accept', type: 'approval', title: '人工验收', dependsOn: ['review'], executor: '学生' },
    { id: 'integrate', type: 'route', title: '集成交付', dependsOn: ['accept'], action: 'merge' },
  ],
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('项目级运行与规格访谈', () => {
  it('离线项目只读复查，重启后载入，不重派、不重建目录、不恢复已删除项', async () => {
    // Nothing in this archive check runs a model. Do not probe installed native
    // CLIs on each of its two app boots, particularly on slow Windows runners.
    vi.stubEnv('AGENT_RUNNER','mock');
    const parent = await realpath(await temp());
    const root = join(parent, 'private-volume');
    const away = join(parent, 'disconnected');
    const logPath = join(await temp(), 'events.jsonl');
    const at = '2026-12-11T00:00:00.000Z';
    const source = await RunStore.open(logPath);
    for (const runId of ['online-later', 'deleted']) {
      await source.registerProjectRun(runId, root);
      await source.emit({ type: 'run.created', at, runId, run: {
        id: runId, title: '私有项目', summary: '', goal: '', workspaceRoot: root,
        specVersion: 'v1', stage: 'execute', createdAt: at, nodeOrder: [], nodes: {},
      } });
      await source.emit({ type: 'run.completed', at, runId });
    }
    await source.removeRun('deleted', at);
    await rename(root, away);
    const ctx = await buildApp({ logPath, logger: false });
    apps.push(ctx);
    const { app, store } = ctx;
    const endpoint = '/api/unavailable-runs';
    const check = endpoint + '/online-later/check';
    expect((await app.inject(endpoint)).json()).toEqual(['online-later']);
    expect((await app.inject('/api/runs')).json()).toEqual([]);
    expect((await app.inject(check)).json()).toEqual({ readable: false });
    expect((await app.inject(endpoint + '/deleted/check')).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/runs/online-later/plan-review/retry' })).statusCode).toBe(409);
    await expect(store.emit({ type: 'run.completed', runId: 'online-later', at })).rejects.toThrow();
    expect(await readdir(parent)).toEqual(['disconnected']);
    await rename(away, root);
    expect((await app.inject(check)).json()).toEqual({ readable: true });
    expect(store.history).toEqual([]);
    await app.close();
    apps.pop();
    const restarted = await buildApp({ logPath, logger: false });
    apps.push(restarted);
    expect((await restarted.app.inject(endpoint)).json()).toEqual([]);
    expect(Object.keys(restarted.store.snapshot.runs)).toEqual(['online-later']);
    expect(restarted.store.history.map(e => e.type)).toEqual(['run.created', 'run.completed']);
  });

  it.each(['archive', 'orphaned-worktree', 'unreadable-repository'] as const)(
    '正确处理没有可用 Git 仓库的运行删除：%s',
    async (scenario) => {
      vi.stubEnv('AGENT_RUNNER', 'real');
      vi.stubEnv('AGENT_WORKSPACE', 'git');
      vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
      const root = await realpath(await temp());
      const data = await temp();
      const logPath = join(data, 'events.jsonl');
      const runId = 'run-archive-fixture';
      const url = '/api/runs/' + runId;
      const at = '2026-12-11T00:00:00.000Z';
      // Build a historical project snapshot directly, as imported archives have
      // event files and outputs but need not include their original worktree.
      const source = await RunStore.open(logPath);
      await source.registerProjectRun(runId, root);
      await source.emit({ type: 'run.created', at, runId, run: {
        id: runId, title: '已归档项目', summary: '', goal: '', workspaceRoot: root,
        specVersion: 'v1', stage: 'execute', createdAt: at, nodeOrder: [], nodes: {},
      } });
      const sessionId = 'b3ba5715-bf84-45b8-a792-f9b2c2c84fae';
      const dsh = await realpath(await temp());
      vi.stubEnv('DSH_HOME', dsh);
      const nativeSession = join(dsh, 'sessions', '--original-source--', sessionId);
      await mkdir(nativeSession, { recursive: true });
      await writeFile(join(nativeSession, 'session.v1.jsonl'), '保留原项目会话');
      await source.emit({ type: 'agent.session', at, runId, nodeId: 'previous-node', agentId: 'dsh-acp', sessionId });
      await source.emit({ type: 'run.completed', at, runId });
      const output = await projectOutputPath(root, runId);
      await mkdir(output, { recursive: true });
      await writeFile(join(output, 'result.txt'), '归档交付');
      const original = join(root, 'events.original.jsonl');
      await writeFile(original, '归档原件');
      const worktree = join(root, '.workflow-orchestrator', 'worktrees', runId, 'node');
      if (scenario === 'orphaned-worktree') {
        await mkdir(worktree, { recursive: true });
        await writeFile(join(worktree, 'pending.txt'), '仍需保护的工作区');
      } else if (scenario === 'unreadable-repository') {
        await writeFile(join(root, '.git'), 'gitdir: no-such-repository');
      }

      const ctx = await buildApp({ logPath, logger: false });
      apps.push(ctx);
      expect((await ctx.app.inject(url)).statusCode).toBe(200);
      const deleted = await ctx.app.inject({ method: 'DELETE', url });
      expect(await readFile(original, 'utf8')).toBe('归档原件');
      expect(await readFile(join(nativeSession, 'session.v1.jsonl'), 'utf8')).toBe('保留原项目会话');
      if (scenario === 'archive') {
        expect(deleted.statusCode, deleted.body).toBe(200);
        expect(deleted.json().cleanup).toEqual({ deleted: 0, archived: 0, unmanaged: 1 });
        expect((await ctx.app.inject(url)).statusCode).toBe(404);
        expect((await RunStore.open(logPath)).snapshot.runs[runId]).toBeUndefined();
        await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(deleted.statusCode, deleted.body).toBe(409);
        expect(deleted.json().message).toContain('记录未删除');
        expect((await ctx.app.inject(url)).statusCode).toBe(200);
        expect(await readFile(join(output, 'result.txt'), 'utf8')).toBe('归档交付');
        if (scenario === 'orphaned-worktree') {
          expect(await readFile(join(worktree, 'pending.txt'), 'utf8')).toBe('仍需保护的工作区');
        }
      }
    },
  );

  it.each(['default', 'confirmed', 'stale', 'imported'] as const)(
    '运行会话清理需要预览后主动确认：%s', async (scenario) => {
      vi.stubEnv('AGENT_RUNNER', 'real');
      vi.stubEnv('AGENT_WORKSPACE', 'git');
      vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
      const root = await realpath(await temp());
      git(root, 'init');
      await writeFile(join(root, 'project.txt'), '项目源文件');
      git(root, 'add', 'project.txt');
      git(root, 'commit', '-m', 'fixture');
      const dsh = await realpath(await temp());
      vi.stubEnv('DSH_HOME', dsh);
      const logPath = join(await temp(), 'events.jsonl');
      const store = await RunStore.open(logPath);
      const selected = 'run-cleanup-confirm';
      const other = 'run-cleanup-other';
      const ids = ['79879944-16e1-43ef-98a6-fc36af4537e9', 'b3ba5715-bf84-45b8-a792-f9b2c2c84fae'];
      const files = await Promise.all(ids.map(async (id) => {
        const dir = join(dsh, 'sessions', '--fake-project--', id);
        await mkdir(dir, { recursive: true });
        const file = join(dir, 'session.v1.jsonl');
        await writeFile(file, '测试会话');
        return file;
      }));
      const at = new Date().toISOString();
      for (const runId of [selected, other]) {
        await store.registerProjectRun(runId, root, scenario !== 'imported');
        await store.emit({ type: 'run.created', at, runId, run: { id: runId, title: runId,
          summary: '', goal: '', workspaceRoot: root, specVersion: 'v1', stage: 'execute', createdAt: at, nodeOrder: [], nodes: {} } });
        for (const sessionId of runId === selected ? ids : [ids[1]!]) {
          await store.emit({ type: 'agent.session', at, runId, agentId: 'dsh-acp', sessionId });
        }
        await store.emit({ type: 'run.completed', at, runId });
      }
      const ctx = await buildApp({ logPath, logger: false });
      apps.push(ctx);
      const url = '/api/runs/' + selected;
      const read = await ctx.app.inject(url + '/delete-preview');
      expect(read.statusCode, read.body).toBe(200);
      const preview = read.json();
      expect(preview.eligible).toBe(scenario === 'imported' ? 0 : 1);
      expect(preview.retained).toBe(scenario === 'imported' ? 2 : 1);
      expect(read.body).not.toContain(ids[0]);
      expect(await readFile(files[0]!, 'utf8')).toBe('测试会话');
      const suffix = scenario === 'confirmed' ? '?sessionCleanup=' + preview.token : scenario === 'stale' ? '?sessionCleanup=stale' : '';
      const result = await ctx.app.inject({ method: 'DELETE', url: url + suffix });
      expect(result.statusCode, result.body).toBe(scenario === 'stale' ? 409 : 200);
      expect((await ctx.app.inject(url)).statusCode).toBe(scenario === 'stale' ? 200 : 404);
      if (scenario === 'confirmed') {
        expect(result.json().cleanup).toEqual({ deleted: 1, archived: 0, unmanaged: 1 });
        await expect(readFile(files[0]!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      } else {
        expect(await readFile(files[0]!, 'utf8')).toBe('测试会话');
      }
      expect(await readFile(files[1]!, 'utf8')).toBe('测试会话');
      expect(await readFile(join(root, 'project.txt'), 'utf8')).toBe('项目源文件');
    },
  );

  it('删除正在处理的访谈会取消当前轮，等待退出后移除聊天', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    const workspaceRoot = await temp();
    const data = await temp();
    let running = false;
    let stopped = false;
    const runner: AgentRunner = {
      async run({ signal }) {
        running = true;
        if (!signal?.aborted) await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
        stopped = true;
        return { ok: false, exitCode: null, output: '', cancelled: true };
      },
    };
    const ctx = await buildApp({ logPath: join(data, 'events.jsonl'), logger: false, runner });
    apps.push(ctx);
    const created = await ctx.app.inject({ method: 'POST', url: '/api/specs',
      payload: { workspaceRoot, agentId: 'codex', idea: '即将删掉的聊天' } });
    expect(created.statusCode).toBe(201);
    const { id, workspaceRoot: root } = created.json();
    await vi.waitFor(() => expect(running).toBe(true));
    const url = '/api/specs/' + id;
    expect((await ctx.app.inject({ method: 'DELETE', url })).statusCode).toBe(200);
    expect(stopped).toBe(true);
    expect((await ctx.app.inject(url + '?workspaceRoot=' + encodeURIComponent(root))).statusCode).toBe(404);
    await expect(readFile(join(root, '.workflow-orchestrator', 'runs', id, 'spec-interview.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([false, true])('旧版计划文件恢复：核对暂停重启后只核对已保存任务图，不合格检查点重拆 (%s)', async (tamper) => {
    // Archived draft workflows may recover a valid plan file after timeout.
    // Modern PM requests accept only a completed, public text proposal.
    vi.stubEnv('PLANNER_AGENT_ID','codex');
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'git');
    vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
    const workspaceRoot = await temp();
    const data = await temp();
    git(workspaceRoot, 'init', '-q');
    await writeFile(join(workspaceRoot, 'baseline.txt'), 'fixture');
    git(workspaceRoot, 'add', 'baseline.txt');
    git(workspaceRoot, 'commit', '-qm', 'baseline');
    const logPath = join(data, 'events.jsonl');
    let planCalls = 0;
    let checkCalls = 0;
    const runner: AgentRunner = {
      async run(request, onChunk) {
        const prompt = request.stdin ?? request.argv.join(' ');
        let output: string;
        if (prompt.includes('PLANNER_OUTPUT_JSON')) {
          planCalls++;
          await writeFile(join(request.cwd, '.orchestrator-plan.json'), JSON.stringify(dag));
          return { ok: false, exitCode: 1, output: '', timedOut: true };
        } else if (prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) {
          checkCalls++;
          if (checkCalls === 1) {
            if (!request.signal?.aborted) await new Promise<void>((resolve) => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
            return { ok: false, exitCode: null, output: '', cancelled: true };
          }
          output = JSON.stringify({ summary: '使用同一任务图完成核对。', findings: [] });
        } else {
          throw new Error('没有人工确认前不得执行节点');
        }
        const response = JSON.stringify({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: output } });
        onChunk(response + '\n');
        return { ok: true, exitCode: 0, output: response };
      },
    };
    const options = { logPath, logger: false as const, runner };
    const first = await buildApp(options);
    apps.push(first);
    const created = await first.app.inject({ method: 'POST', url: '/api/runs', payload: {
      title: '可恢复的试运行', goal: specText, workspaceRoot, reviewPlan: true,
      implementAgentId: 'codex', reviewAgentId: 'codex',
    } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    const url = '/api/runs/' + id;
    await vi.waitFor(() => expect(checkCalls).toBe(1), { timeout: 10_000 });
    expect(planCalls).toBe(1);
    expect(first.store.eventsForRun(id)).toContainEqual(expect.objectContaining({
      type: 'agent.output', kind: 'status', chunk: expect.stringContaining('已保留并校验其提交的任务图'),
    }));
    expect((await first.app.inject({ method: 'POST', url: url + '/stop' })).json()).toMatchObject({ status: 'paused' });
    expect((await first.app.inject(url)).json()).toMatchObject({ status: 'paused', planReviewRecoverable: true });
    expect((await first.app.inject(url + '/plan-review')).statusCode).toBe(404);
    if (!tamper) {
      // Simulate a process exit after recording resume but before the checker dispatch.
      await first.store.emit({ type: 'run.resumed', at: new Date().toISOString(), runId: id });
    }
    await first.app.close();
    apps.splice(apps.indexOf(first), 1);
    if (tamper) {
      const checkpoint = join(workspaceRoot, '.workflow-orchestrator', 'runs', id, 'plan-checkpoint.json');
      const raw = await readFile(checkpoint, 'utf8');
      await writeFile(checkpoint, raw.replace('实现公告页面', '外部改写'));
    }
    const restarted = await buildApp(options);
    apps.push(restarted);
    const paused = (await restarted.app.inject(url)).json();
    expect(paused.status).toBe('paused');
    expect(planCalls).toBe(1);
    expect(checkCalls).toBe(1);
    await Promise.all(Array.from({ length: 4 }, async () => {
      expect((await restarted.app.inject({ method: 'POST', url: url + '/resume' })).statusCode).toBe(200);
    }));
    await vi.waitFor(() => expect(restarted.store.snapshot.runs[id]?.planDraft).toBeDefined(), { timeout: 10_000 });
    expect(planCalls).toBe(tamper ? 2 : 1);
    expect(checkCalls).toBe(2);
    const draft = (await restarted.app.inject(url + '/plan-review')).json();
    expect(draft.verification.status).toBe('checked');
    expect(draft.dag.nodes[0].title).toBe('实现公告页面');
    expect(restarted.store.eventsForRun(id).filter((event) => event.type === 'run.paused')).toHaveLength(tamper ? 1 : 2);
    expect(restarted.store.eventsForRun(id).filter((event) => event.type === 'run.resumed')).toHaveLength(tamper ? 1 : 2);
    expect(restarted.store.snapshot.runs[id]?.frozenAt).toBeUndefined();
  }, 15_000);


  it('retries the saved review with the selected model once, without planning or dispatching', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'git');
    vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
    const workspaceRoot = await temp();
    const data = await temp();
    git(workspaceRoot, 'init', '-q');
    await writeFile(join(workspaceRoot, 'baseline.txt'), 'fixture');
    git(workspaceRoot, 'add', 'baseline.txt');
    git(workspaceRoot, 'commit', '-qm', 'baseline');
    let planCalls = 0;
    let checkCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const runner: AgentRunner = {
      async run(request) {
        const prompt = request.stdin ?? request.argv.join(' ');
        if (prompt.includes('PLANNER_OUTPUT_JSON')) {
          planCalls++;
          return { ok: true, exitCode: 0, output: JSON.stringify(dag) };
        }
        if (!prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) throw new Error('Unexpected Agent dispatch');
        checkCalls++;
        if (checkCalls === 1)
          return { ok: false, exitCode: null, output: '', timedOut: true };
        expect(request.model).toBe('fixture-review');
        await gate;
        return { ok: true, exitCode: 0, output: JSON.stringify({ summary: '复用同一草案完成核对。', findings: [] }) };
      },
    };
    const options = { logPath: join(data, 'events.jsonl'), logger: false as const, runner };
    const ctx = await buildApp(options);
    apps.push(ctx);
    const created = await ctx.app.inject({ method: 'POST', url: '/api/runs', payload: {
      goal: specText, title: '重试核对', workspaceRoot, reviewPlan: true,
      plannerAgentId: 'codex', implementAgentId: 'codex', reviewAgentId: 'codex',roleModels:{review:'fixture-review'},
    } });
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    const url = '/api/runs/' + id + '/plan-review';
    await vi.waitFor(() => expect(ctx.store.snapshot.runs[id]?.planDraft).toBeDefined(), { timeout: 10_000 });
    const previous = (await ctx.app.inject(url)).json();
    expect(previous.verification.status).toBe('unavailable');
    const payload = { revision: previous.revision, agentId: 'codex', model: 'fixture-review' };
    expect((await ctx.app.inject({method:'POST',url:url+'/retry',payload:{...payload,model:'different'}})).statusCode).toBe(422);
    expect((await ctx.app.inject({method:'POST',url:url+'/retry',payload:{...payload,agentId:'opencode'}})).statusCode).toBe(422);
    expect(checkCalls).toBe(1);
    const retry = ctx.app.inject({ method: 'POST', url: url + '/retry', payload }).then(r => r);
    try {
      await vi.waitFor(() => expect(checkCalls).toBe(2), { timeout: 10_000 });
      expect((await ctx.app.inject(url)).json()).toMatchObject({ retrying: true, revision: previous.revision });
      expect((await ctx.app.inject({ method: 'POST', url: url + '/retry', payload })).statusCode).toBe(409);
      expect((await ctx.app.inject({ method: 'POST', url: url + '/approve', payload: { revision: previous.revision } })).statusCode).toBe(409);
    } finally { release(); }
    const response = await retry;
    expect(response.statusCode).toBe(200);
    const current = response.json();
    expect(current.verification).toMatchObject({ status: 'checked', agentId: 'codex', model: 'fixture-review' });
    expect(current.dag).toEqual(previous.dag);
    expect(current.revision).not.toBe(previous.revision);
    expect((await ctx.app.inject({ method: 'POST', url: url + '/retry', payload })).statusCode).toBe(409);
    expect(planCalls).toBe(1);
    expect(checkCalls).toBe(2);
    expect(ctx.store.snapshot.runs[id]?.frozenAt).toBeUndefined();
    expect(ctx.store.eventsForRun(id).some(event => event.type === 'node.started')).toBe(false);
    await ctx.app.close();
    apps.splice(apps.indexOf(ctx), 1);
    const next = await buildApp(options);
    apps.push(next);
    expect((await next.app.inject(url)).json()).toMatchObject({ revision: current.revision, retrying: false, verification: current.verification });
    const file = await next.app.inject('/api/runs/' + id + '/plan-files/plan-draft.json');
    expect(file.json()).toMatchObject({ revision: current.revision });
    expect(checkCalls).toBe(2);
  }, 20_000);

  it('跟踪访谈和真实执行区间、确认后才分解，并按项目存储和删除产物', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'git');
    vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
    const directory = await temp();
    const data = await temp();
    git(directory, 'init', '-q');
    await writeFile(join(directory, 'original.txt'), '属于用户的原文件');
    git(directory, 'add', 'original.txt');
    git(directory, 'commit', '-qm', 'baseline');
    let planCalls = 0;
    let checkCalls = 0;
    let implementationCalls = 0;
    const interviewModels: Array<string | undefined> = [];
    const executionModels = new Map<string, string | undefined>();
    let reviewPrompt = '';
    let plannerPrompt = '';
    let reviewDone = false;
    const runner: AgentRunner = {
      async run(request, onChunk) {
        const prompt = request.stdin ?? request.argv.join(' ');
        executionModels.set(request.nodeId, request.model);
        let output: string;
        if (request.nodeId.startsWith('spec-')) {
          interviewModels.push(request.model);
          await sleep(100);
          if (prompt.includes('刷新后仍可查看')) {
            output = JSON.stringify({ status: 'ready', spec: specText });
          } else {
            const second = prompt.includes('只做离线公告创建');
            output = JSON.stringify({ status: 'question', questions: [{
              title: second ? '验收' : '范围',
              question: second ? '刷新后还要保留记录吗？' : '先做离线创建吗？',
              recommendation: second ? '保留' : '只做离线创建',
            }] });
          }
        } else if (prompt.includes('PLANNER_OUTPUT_JSON')) {
          planCalls++;
          plannerPrompt = prompt;
          await sleep(120);
          output = JSON.stringify(prompt.includes('请将目标节点标题调整成实现并保存公告')
            ? {...dag,nodes:dag.nodes.map(n=>n.id==='implement'?{...n,title:'实现并保存公告'}:n)}
            : dag);
        } else if (prompt.includes('WORKFLOW_PLAN_CHECK_JSON')) {
          checkCalls++;
          output = JSON.stringify({ summary: '规格和验收已核对。', findings: [] });
        } else if (request.nodeId === 'supervisor:read-only') {
          output = JSON.stringify({message:'保留现有授权和人工确认。'});
        } else if (request.nodeId.startsWith('role-')) {
          expect(prompt).toContain('WORKFLOW_ROLE_DIALOGUE');
          expect(prompt).toContain('核对公告边界');
          expect(request.policy).toBe('default');
          expect(request.model).toBe('planner-model');
          output = '## 产品建议\n先确认离线范围。';
        } else if (request.nodeId === 'implement') {
          implementationCalls++;
          await writeFile(join(request.cwd, 'index.html'), '<html lang="zh"><title>公告</title></html>');
          output = 'PRIVATE_IMPLEMENTER_CONTEXT\nBLACKBOARD: 实现节点已交付，审查请核对离线刷新。';
        } else {
          reviewPrompt = prompt;
          output = 'BLACKBOARD: 我已检查上游内容。\nVERDICT: APPROVED';
          reviewDone = true;
        }
        const response = JSON.stringify({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: output } });
        onChunk(response + '\n');
        return { ok: true, exitCode: 0, output: response };
      },
    };
    const logPath = join(data, 'events.jsonl');
    const ctx = await buildApp({ logPath, logger: false, runner });
    apps.push(ctx);
    const { app, store } = ctx;
    const preferences = '/api/new-run/agents';
    const choose = (agentId: string, model?: string) => app.inject({
      method: 'POST', url: preferences, payload: { role: 'plan', agentId, model },
    });
    expect((await choose('codex', 'planner-model')).statusCode).toBe(200);
    expect((await choose('dsh-acp')).statusCode).toBe(200);
    expect((await choose('codex')).statusCode).toBe(200);
    expect((await app.inject(preferences)).json().plan).toEqual({ agentId: 'codex', models: { codex: 'planner-model' } });
    const create = await app.inject({ method: 'POST', url: '/api/specs', payload: {
      workspaceRoot: directory, agentId: 'codex', model: 'test-model', idea: '做个社团公告工具',
    } });
    expect(create.statusCode).toBe(201);
    let session = create.json();
    const runId: string = session.id;
    const root: string = session.workspaceRoot;
    const url = '/api/specs/' + runId;
    const poll = async (status: string) => {
      await vi.waitFor(async () => {
        session = (await app.inject(url + '?workspaceRoot=' + encodeURIComponent(root))).json();
        expect(session.status).toBe(status);
      }, { timeout: 10_000, interval: 40 });
    };
    const activity = (await app.inject('/api/agents/activity')).json();
    expect(activity.intervals).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'spec', agentId: 'codex', runId }),
    ]));
    await poll('question');
    const payload = { workspaceRoot: root, specId: runId, reviewPlan: true,
      plannerAgentId: 'codex', implementAgentId: 'codex', reviewAgentId: 'codex',
      roleModels: { plan: 'planner-model', implement: 'implement-model', review: 'review-model' },
      goal: '这段原始描述不应传给 PM', title: '公告工具' };
    const submit = () => app.inject({ method: 'POST', url: '/api/runs', payload });
    expect((await submit()).statusCode).toBe(409);
    expect(planCalls).toBe(0);
    const answer = (message: string) => app.inject({ method: 'POST', url: url + '/answer', payload: {
      workspaceRoot: root, revision: session.revision, answer: message,
    } });
    expect((await answer('同意，只做离线公告创建。')).statusCode).toBe(200);
    await poll('question');
    expect(session.rounds).toHaveLength(2);
    expect((await answer('同意，刷新后仍可查看。')).statusCode).toBe(200);
    await poll('ready');
    expect(interviewModels).toEqual(['test-model', 'test-model', 'test-model']);
    expect(planCalls).toBe(0);

    expect((await submit()).statusCode).toBe(201);
    expect((await app.inject({ method: 'DELETE', url: '/api/runs/' + runId })).statusCode).toBe(409);
    const runUrl = '/api/runs/' + runId;
    const draftUrl = runUrl + '/plan-review';
    await vi.waitFor(() => expect(store.snapshot.runs[runId]?.planDraft).toBeDefined(), { timeout: 12_000 });
    const draft = (await app.inject(draftUrl)).json();
    expect(draft.verification).toMatchObject({ status: 'checked', agentId: 'codex' });
    expect(checkCalls).toBe(1);
    expect(implementationCalls).toBe(0);
    expect((await app.inject(runUrl)).json()).toMatchObject({ status: 'waiting_for_boss', nodes: [] });
    expect(executionModels.get('attempt-1')).toBe('planner-model');
    expect((await app.inject('/api/specs?includeLinked=true')).json()).toContainEqual(expect.objectContaining({ id: runId, linked: true }));
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(200);
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await app.inject(draftUrl)).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: runUrl + '/messages', payload: { text: '额外要求：标题栏中文。' } })).statusCode).toBe(200);
    await vi.waitFor(() => {
      const revision = store.snapshot.runs[runId]?.planDraft?.revision;
      expect(revision).toBeTruthy();
      expect(revision).not.toBe(draft.revision);
    }, { timeout: 12_000 });
    const approveDraft = (revision: string) => app.inject({ method: 'POST', url: draftUrl + '/approve', payload: { revision } });
    expect((await approveDraft(draft.revision)).statusCode).toBe(409);
    expect(implementationCalls).toBe(0);
    const revision = store.snapshot.runs[runId]!.planDraft!.revision;
    const projectRun = join(root, '.workflow-orchestrator', 'runs', runId);
    const draftDownload = runUrl + '/plan-files/plan-draft.json';
    const originalFile = join(projectRun, 'plan-draft.' + revision + '.json');
    const original = await readFile(originalFile, 'utf8');
    expect((await app.inject(draftDownload)).json()).toMatchObject({ revision });
    await writeFile(originalFile, original.replace('实现公告页面', '尚未预览的修改'));
    try {
      expect((await app.inject(draftUrl)).statusCode).toBe(404);
      expect((await app.inject(draftDownload)).statusCode).toBe(404);
      expect((await approveDraft(revision)).statusCode).toBe(409);
      expect(implementationCalls).toBe(0);
    } finally {
      await writeFile(originalFile, original);
    }
    // Modern flows expose only the central PM; existing role-chat behavior
    // remains exercised by its own route/transport/restart suites.
    const roleUrl = runUrl + '/roles/product/messages';
    const assigned = 'codex';
    const bindings = (await app.inject(runUrl+'/members/'+encodeURIComponent(assigned)+'/channels')).json();
    expect(bindings.channels).not.toContainEqual(expect.objectContaining({kind:'role',available:true}));
    expect(JSON.stringify(bindings)).not.toContain('"messages"');
    expect((await app.inject(runUrl+'/members/not-assigned/channels')).json().channels).toEqual([]);
    const mismatch = await app.inject({method:'POST',url:roleUrl,payload:{text:'不能错发',expectedAgentId:'not-assigned'}});
    expect(mismatch.statusCode).toBe(409);
    const ask = await app.inject({ method: 'POST', url: roleUrl, payload: { text: '核对公告边界', expectedAgentId:assigned } });
    expect(ask.statusCode, ask.body).toBe(409);
    for (const other of ['engineering','review']) expect((await app.inject({method:'POST',url:runUrl+'/roles/'+other+'/messages',payload:{text:'测试'}})).statusCode).toBe(409);
    expect(store.eventsForRun(runId).some(e=>e.type==='role.message')).toBe(false);
    expect(store.snapshot.runs[runId]?.planDraft?.revision).toBe(revision);
    expect((await app.inject({ method: 'POST', url: runUrl + '/nodes/implement/messages', payload: { text: '旧接口' } })).statusCode).toBe(404);

    const edit = (nodes: unknown[]) => app.inject({ method: 'POST', url: draftUrl + '/edit', payload: { revision, nodes } });
    const manual=await edit([{ id:'implement',title:'未能登记的编辑' }]);
    expect(manual.statusCode,manual.body).toBe(409);
    expect(manual.json()).toMatchObject({error:'pm_dialogue_only'});
    expect(store.snapshot.runs[runId]?.planDraft?.revision).toBe(revision);
    expect((await app.inject(draftDownload)).body).toEqual(original);
    const originalEmit = store.emit.bind(store);
    const change=await app.inject({method:'POST',url:runUrl+'/messages',
      payload:{nodeId:'implement',text:'请将目标节点标题调整成实现并保存公告，保留验收。'}});
    expect(change.statusCode,change.body).toBe(200);
    await vi.waitFor(()=>{
      const current=store.snapshot.runs[runId]?.planDraft?.revision;
      expect(current).toBeDefined();expect(current).not.toBe(revision);
    },{timeout:12_000});
    const edited=await app.inject(draftUrl);
    expect(edited.statusCode,edited.body).toBe(200);
    expect(edited.json().verification.status).toBe('checked');
    expect(edited.json().dag.nodes[0].title).toBe('实现并保存公告');
    expect((await approveDraft(revision)).statusCode).toBe(409);
    expect(implementationCalls).toBe(0);
    const freezeFault = vi.spyOn(store, 'emit').mockImplementation(event =>
      event.type === 'run.frozen' ? Promise.reject(new Error('fixture freeze failure')) : originalEmit(event));
    try {
      expect((await approveDraft(edited.json().revision)).statusCode).toBe(500);
      expect((await readFile(join(projectRun, 'plan.json'), 'utf8'))).toContain('实现并保存公告');
      expect((await app.inject(runUrl + '/plan-files/plan.json')).statusCode).toBe(404);
      expect(implementationCalls).toBe(0);
    } finally {
      freezeFault.mockRestore();
    }
    expect((await approveDraft(edited.json().revision)).statusCode).toBe(200);
    expect((await app.inject(runUrl + '/plan-files/plan.json')).statusCode).toBe(200);
    expect(store.snapshot.runs[runId]?.nodes.implement?.title).toBe('实现并保存公告');
    expect((await edit([{ id: 'implement', title: '不应覆盖确认后的任务' }])).statusCode).toBe(409);
    expect(plannerPrompt).toContain('标题栏中文');
    await vi.waitFor(() => {
      expect(store.snapshot.approvals.some((approval) => approval.runId === runId && approval.status === 'pending')).toBe(true);
    }, { timeout: 15_000, interval: 50 });
    expect(reviewDone).toBe(true);
    expect(executionModels.get('implement')).toBe('implement-model');
    expect(executionModels.get('review')).toBe('review-model');
    expect(plannerPrompt).toContain(specText);
    expect(plannerPrompt).not.toContain(payload.goal);
    expect(reviewPrompt).toContain('审查请核对离线刷新');
    expect(reviewPrompt).not.toContain('PRIVATE_IMPLEMENTER_CONTEXT');
    expect((await app.inject(draftDownload)).json()).toMatchObject({ revision: edited.json().revision });
    expect(await readFile(join(projectRun, 'spec.md'), 'utf8')).toBe(specText + '\n');
    expect(await readdir(projectRun)).toEqual(expect.arrayContaining([
      'plan.json', 'plan-draft.' + edited.json().revision + '.json', 'events.jsonl', 'artifacts', 'memory',
    ]));
    expect(await readFile(join(projectRun, 'memory', 'agents', 'codex', 'implement.json'), 'utf8')).toContain('PRIVATE_IMPLEMENTER_CONTEXT');
    expect((await app.inject('/api/runs/' + runId + '/blackboard')).json().entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'agent', nodeId: 'implement' }),
      expect.objectContaining({ source: 'agent', nodeId: 'review' }),
    ]));
    const blockedResult = await projectOutputPath(root, runId, 'result');
    await writeFile(blockedResult, '暂时挡住最终交付目录');
    expect((await app.inject({ method: 'POST', url: '/api/runs/' + runId + '/nodes/accept/approval', payload: {
      expectedApprovalId:(await app.inject(runUrl)).json().pendingApprovals[0].id, decision: 'approve', actor: '学生',
    } })).statusCode).toBe(200);
    await vi.waitFor(() => expect(store.snapshot.runs[runId]?.nodes.integrate?.failureReason)
      .toContain('合并已完成，交付文件落盘失败'), { timeout: 15_000 });
    const integrationBranch = 'run/' + runId;
    const mergedCommit = git(root, 'rev-parse', integrationBranch);
    expect(git(root, 'show', integrationBranch + ':index.html')).toContain('<title>公告</title>');
    expect((await app.inject(runUrl + '/output')).statusCode).toBe(404);
    await rm(blockedResult);
    expect((await app.inject({ method: 'POST', url: runUrl + '/retry-failed' })).statusCode).toBe(200);
    await vi.waitFor(()=>expect(store.snapshot.runs[runId]?.supervisor?.awaitingConfirmation).toBe(true),{timeout:15_000});
    const supervised=store.snapshot.runs[runId]!.supervisor!;
    expect(store.snapshot.runs[runId]?.completedAt).toBeUndefined();
    const finish=await app.inject({method:'POST',url:runUrl+'/supervisor/commands',payload:{requestId:'human-final',
      expectedGraphVersion:supervised.graphVersion,command:{kind:'confirm',deliveryVersion:String(supervised.deliveryVersion)}}});
    expect(finish.statusCode,finish.body).toBe(200);
    await vi.waitFor(() => expect(store.snapshot.runs[runId]?.completedAt).toBeTruthy(), { timeout: 15_000, interval: 60 });
    expect(git(root, 'rev-parse', integrationBranch)).toBe(mergedCommit);
    expect(store.eventsForRun(runId).filter(({ type }) => type === 'node.merged')).toEqual([
      expect.objectContaining({ commit: mergedCommit }),
    ]);
    const implementation = store.snapshot.runs[runId]!.nodes.implement!.delivery!;
    expect(implementation.files[0]).toEqual(expect.objectContaining({ path: 'index.html' }));
    const entry = '/api/runs/' + runId + '/nodes/implement/file?revision=' + implementation.revision;
    expect((await app.inject(entry + '&path=index.html')).body).toContain('<title>公告</title>');
    expect((await app.inject(entry + '&path=..%2Foriginal.txt')).statusCode).toBe(404);
    expect((await app.inject(entry.replace(implementation.revision, 'stale') + '&path=index.html')).statusCode).toBe(404);
    const integrated = store.snapshot.runs[runId]!.nodes.integrate!.delivery!;
    const visible = await projectOutputPath(root, runId);
    expect(visible).toBe(join(root,'workflow-output','project-'+shortIdentity(runId)));
    const taskDir = await projectRunPath(root, runId, 'evidence', 'tasks', 'implement', implementation.revision);
    expect(implementation.storage).toBe('evidence');
    expect((await app.inject(runUrl + '/blackboard')).json().nodeDirectories.implement.task).toBe(taskDir);
    expect(await readFile(join(taskDir, 'index.html'), 'utf8')).toContain('<title>公告</title>');
    const result = await projectOutputPath(root, runId, 'result', integrated.revision);
    expect(await readFile(join(result, 'index.html'), 'utf8')).toContain('<title>公告</title>');
    expect(result).toBe(join(visible,'releases',releaseLabel(integrated.revision)));
    expect(integrated.artifact?.filename).toBe('project-'+releaseLabel(integrated.revision)+'.zip');
    expect((await app.inject(runUrl + '/blackboard')).json()).toMatchObject({ deliveryDirectory: visible, resultDirectory: result });
    expect((await app.inject(runUrl+'/local-delivery?revision='+integrated.revision)).json()).toEqual({path:result,revision:integrated.revision});
    expect((await app.inject(runUrl+'/local-delivery?revision=old')).statusCode).toBe(409);
    expect((await readdir(visible)).some(p=>p.endsWith('.zip'))).toBe(false);
    expect((await app.inject('/api/runs/' + runId + '/plan-files/plan.json')).json().nodes[0].deliverables[0].path).toBe('index.html');
    const delivery = await app.inject('/api/runs/' + runId + '/output');
    expect(delivery.statusCode).toBe(200);
    expect(delivery.headers['content-disposition']).toContain(integrated.artifact!.filename);
    expect(delivery.rawPayload.subarray(0, 2).toString()).toBe('PK');
    const zip = await projectRunPath(root, runId, 'output', integrated.revision + '.zip');
    const changed = Buffer.from(delivery.rawPayload);
    changed[0] = changed[0]! ^ 1;
    await writeFile(zip, changed);
    const integrity = runUrl + '/output-integrity?revision=' + integrated.revision;
    expect((await app.inject(integrity)).json().status).toBe('mismatch');
    const blocked = await app.inject(runUrl + '/output');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('archive_integrity_mismatch');
    expect(blocked.headers['content-disposition']).toBeUndefined();
    expect(await readFile(zip)).toEqual(changed);
    await writeFile(zip, delivery.rawPayload);
    expect((await app.inject(runUrl + '/output?revision=old')).statusCode).toBe(409);
    const restored = await app.inject(runUrl + '/output?revision=' + integrated.revision);
    expect(restored.statusCode).toBe(200);
    expect(restored.rawPayload).toEqual(delivery.rawPayload);
    expect(git(root, 'status', '--porcelain')).toBe('');

    const reloaded = await RunStore.open(logPath);
    expect(reloaded.snapshot.runs[runId]?.workspaceRoot).toBe(root);
    expect(reloaded.snapshot.runs[runId]?.nodes.integrate?.delivery?.artifact).toEqual(integrated.artifact);
    const movedRoot = root + '-moved';
    await rename(root, movedRoot);
    try {
      const reopened = await buildApp({ logPath, logger: false });
      apps.push(reopened);
      const response = await reopened.app.inject(runUrl);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'run_workspace_unavailable', workspaceRoot: root });
      expect(await readdir(join(movedRoot, '.workflow-orchestrator', 'runs', runId))).toContain('events.jsonl');
      await reopened.app.close();
      apps.pop();
    } finally {
      await rename(movedRoot, root);
    }
    expect((await RunStore.open(logPath)).snapshot.runs[runId]?.workspaceRoot).toBe(root);
    // Do not race DELETE (Git/worktree cleanup may still be running on Windows).
    // Await each complete response; retry only the documented transient busy state.
    const removeRun = () => app.inject({ method: 'DELETE', url: '/api/runs/' + runId });
    const busyDeadline = Date.now() + 5_000;
    let deleted = await removeRun();
    while (deleted.statusCode === 409 && deleted.json().error === 'run_busy' && Date.now() < busyDeadline) {
      await sleep(35);
      deleted = await removeRun();
    }
    expect(deleted.statusCode, deleted.body).toBe(200);
    expect(await readFile(join(root, 'original.txt'), 'utf8')).toBe('属于用户的原文件');
    expect(await readdir(projectRun).catch(() => null)).toBeNull();
    expect(await readdir(visible).catch(() => null)).toBeNull();
    expect(git(root, 'branch', '--list', 'run/' + runId)).toBe('');
    expect((await RunStore.open(logPath)).snapshot.runs[runId]).toBeUndefined();
    expect((await app.inject('/api/runs/' + runId)).statusCode).toBe(404);
  }, 45_000);

  it('CLI 写文件后异常退出：只读核验声明产物，现场变化拒绝旧确认，不自动派发', async () => {
    vi.stubEnv('AGENT_RUNNER','mock');
    vi.stubEnv('AGENT_WORKSPACE','git');
    vi.stubEnv('AGENT_WORKTREE_DIR',undefined);
    const root=await temp(), data=await temp();
    let calls=0, cwd='';
    const runner:AgentRunner={async run(request){
      calls++;
      cwd=request.cwd;
      const child=spawnSync(process.execPath,['-e',
        "const fs=require('node:fs');fs.writeFileSync('index.html','draft-one');fs.writeFileSync('other.txt','private');process.exit(23)"],
        {cwd,windowsHide:true,encoding:'utf8'});
      return {ok:false,exitCode:child.status,output:child.stdout};
    }};
    const ctx=await buildApp({logPath:join(data,'events.jsonl'),logger:false,runner});
    apps.push(ctx);
    const {app}=ctx;
    const start=await app.inject({method:'POST',url:'/api/runs',payload:{
      title:'中断核验',goal:'核验声明产物',workspaceRoot:root,dag:{title:'中断核验',nodes:[{...dag.nodes[0],files:['index.html','other.txt','.gitignore','saved.html']}]},
    }});
    expect(start.statusCode,start.body).toBe(201);
    const url='/api/runs/'+start.json().id;
    const preview=async()=> (await app.inject(url+'/nodes/implement/retry-preview')).json();
    await vi.waitFor(async()=>expect((await preview()).allowed).toBe(true),{timeout:10000});
    const first=await preview();
    expect(first.interruptedArtifacts).toEqual({status:'changes',count:2});
    expect(JSON.stringify(first)).not.toMatch(/draft-one|other\.txt|index\.html/);
    expect((await preview()).token).toBe(first.token);
    // Ignored build outputs are still real files. Narrow the query to declared
    // paths, including when a broader ignore rule also hides unrelated files.
    await writeFile(join(cwd,'unexpected.txt'),'unowned');
    expect(await preview()).toMatchObject({allowed:false,interruptedArtifacts:{status:'conflict'}});
    await rm(join(cwd,'unexpected.txt'));
    await writeFile(join(cwd,'.gitignore'),'index.html\nother.txt\n');
    const ignored=await preview();
    expect(ignored.interruptedArtifacts).toEqual({status:'changes',count:1});
    expect(JSON.stringify(ignored)).not.toMatch(/draft-one|other\.txt|index\.html/);
    expect(ignored.token).not.toBe(first.token);
    expect(git(cwd,'ls-files','--stage','--','index.html')).toBe('');
    await truncate(join(cwd,'index.html'),32*1024*1024+1);
    const oversized=await preview();
    expect(oversized).toMatchObject({allowed:false,interruptedArtifacts:{status:'unavailable'}});
    const blocked=await app.inject({method:'POST',url:url+'/retry-failed',payload:{nodeId:'implement',previewToken:oversized.token}});
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('retry_blocked');
    await writeFile(join(cwd,'index.html'),'draft-two');
    const retry=await app.inject({method:'POST',url:url+'/retry-failed',payload:{nodeId:'implement',previewToken:ignored.token}});
    expect(retry.statusCode,retry.body).toBe(409);
    expect(retry.json().error).toBe('retry_preview_stale');
    await rename(join(cwd,'index.html'),join(cwd,'saved.html'));
    expect((await preview()).interruptedArtifacts).toEqual({status:'changes',count:2});
    await rm(join(cwd,'saved.html'));
    await rm(join(cwd,'.gitignore'));
    await rm(join(cwd,'other.txt'));
    expect((await preview()).interruptedArtifacts).toEqual({status:'clean',count:0});
    await writeFile(join(cwd,'saved.html'),'draft-two');
    git(cwd,'switch','-q','-c','manual');
    expect(await preview()).toMatchObject({allowed:false,interruptedArtifacts:{status:'conflict'}});
    expect(await readFile(join(cwd,'saved.html'),'utf8')).toBe('draft-two');
    expect(calls).toBe(1);
  },25000);

  it('恢复失败节点已写出的文件，续跑从原工作区补齐剩余交付', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'git');
    vi.stubEnv('AGENT_WORKTREE_DIR', undefined);
    const root = await temp();
    const data = await temp();
    let attempts = 0;
    const runner: AgentRunner = { async run(request) {
      expect(request.timeoutMode).toBe('idle');
      const page = join(request.cwd, 'index.html');
      if (++attempts === 1) {
        await writeFile(page, '离线公告原型');
        await writeFile(join(request.cwd, 'local.db'), '临时数据');
        return { ok: false, exitCode: null, output: '', timedOut: true };
      }
      expect(await readFile(page, 'utf8')).toBe('离线公告原型');
      expect(await readFile(join(request.cwd, 'local.db'), 'utf8')).toBe('临时数据');
      await rm(join(request.cwd, 'local.db'));
      await writeFile(join(request.cwd, 'TEST.md'), '检查离线打开');
      return { ok: true, exitCode: 0, output: '已完成' };
    } };
    const ctx = await buildApp({ logPath: join(data, 'events.jsonl'), logger: false, runner });
    apps.push(ctx);
    const { app } = ctx;
    const started = await app.inject({ method: 'POST', url: '/api/runs', payload: {
      title: '公告恢复验证', goal: '核对节点产物', workspaceRoot: root, dag: {
        title: '公告恢复验证', nodes: [{
          id: 'implement', type: 'implement', title: '离线公告', agentId: 'opencode', files: ['index.html', 'TEST.md','local.db'],
          deliverables: [{ path: 'index.html' }, { path: 'TEST.md' }], acceptance: ['核对离线打开'],
        }],
      },
    } });
    expect(started.statusCode, started.body).toBe(201);
    const url = '/api/runs/' + started.json().id;
    const read = async () => (await app.inject(url)).json().nodes[0];
    await vi.waitFor(async () => expect(await read()).toMatchObject({ status: 'failed', failureReason: 'Agent 连续 300 秒未输出执行进度',
      recovery: { storage: 'evidence', fileCount: 1 } }), { timeout: 7000 });
    const source = await read();
    const saved = await projectRunPath(root, started.json().id, 'evidence', 'recovery', 'implement', source.recovery.revision);
    const reportedRecovery = (await app.inject(url + '/blackboard')).json().nodeDirectories.implement.recovery as string;
    // Windows CI may supply a DOS short form for TEMP while the API returns its canonical path.
    expect(await realpath(reportedRecovery)).toBe(await realpath(saved));
    expect(await readdir(saved)).toEqual(['index.html']);
    expect(await readFile(join(saved, 'index.html'), 'utf8')).toBe('离线公告原型');
    await vi.waitFor(async () => expect((await app.inject({ method: 'POST', url: url + '/retry-failed' })).statusCode).toBe(200));
    await vi.waitFor(async () => { const actual=await read(); expect(actual, actual.failureReason).toMatchObject({ status: 'completed', delivery: { storage: 'evidence', fileCount: 2 } }); },
      { timeout: 7000 });
    const done = await read();
    const files = await projectRunPath(root, started.json().id, 'evidence', 'tasks', 'implement', done.delivery.revision);
    expect((await readdir(files)).sort()).toEqual(['TEST.md', 'index.html']);
    expect(await readFile(join(files, 'TEST.md'), 'utf8')).toBe('检查离线打开');
  }, 20_000);

  it('嵌套项目按工作树根读取交付文件，预览和集成不混入同名文件或其他项目', async () => {
    const repo = await realpath(await temp());
    const root = join(repo, '子项目 A');
    await mkdir(join(root, 'plan'), { recursive: true });
    git(repo, 'init', '-q');
    await writeFile(join(root, 'plan', 'scope-decision.md'), 'wrong');
    await writeFile(join(repo, 'sibling.txt'), 'unrelated');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'base');
    git(repo, 'update-ref', 'refs/orchestrator/run-base/run-local', 'HEAD');
    await mkdir(join(repo, 'plan'));
    await writeFile(join(repo, 'plan', 'scope-decision.md'), 'correct');
    git(repo, 'add', 'plan');
    git(repo, 'commit', '-qm', 'delivery');
    const commit = git(repo, 'rev-parse', 'HEAD');
    const path = 'plan/scope-decision.md';
    const deliverables = [{ path }];
    git(repo, 'update-ref', 'refs/orchestrator/published/run-local/task/commit', commit);
    await expect(publishedBlobs(root, 'run-local', 'task', commit, [path])).rejects.toThrow();
    const saved = await saveTaskDelivery({ root, runId: 'run-local', nodeId: 'task', cwd: repo, commit, deliverables });
    expect(saved?.files).toEqual([{ path, bytes: 7 }]);
    expect((await publishedBlobs(root, 'run-local', 'task', commit, [path])).get(path)?.size).toBe(7);
    const result = await saveIntegratedDelivery(root, 'run-local', commit, deliverables);
    expect(result.files).toEqual([{ path, bytes: 7 }]);
    expect(result.archive).toBeDefined();
  }, 15_000);

  it('ZIP 目录暂不可写时仍保留可直接打开的成品', async () => {
    const root = await temp();
    git(root, 'init', '-q');
    await writeFile(join(root, 'index.html'), '<title>本地交付</title>');
    git(root, 'add', 'index.html');
    git(root, 'commit', '-qm', 'deliver');
    const pending = join(root, '.workflow-orchestrator', 'runs', 'run-local');
    await mkdir(pending, { recursive: true });
    await writeFile(join(pending, 'output'), '模拟 ZIP 目录不可用');
    const report = vi.fn();
    const delivery = await saveIntegratedDelivery(root, 'run-local', git(root, 'rev-parse', 'HEAD'), [{ path: 'index.html' }], report);
    expect(report).toHaveBeenCalledTimes(1);
    expect(await readFile(join(root, 'workflow-output', 'run-local', 'result', delivery.revision, 'index.html'), 'utf8'))
      .toBe('<title>本地交付</title>');
  });
});
