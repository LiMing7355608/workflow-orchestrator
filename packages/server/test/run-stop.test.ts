import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { AgentRunner, RunFacts } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import type { RunStore } from '../src/store';

/**
 * 停止 / 继续接口。
 *
 * 走真的 `buildApp` + `app.inject`：这里要验的是状态码与派生出来的
 * 运行状态，只有经过真实路由与 projection 才测得到。
 *
 * 执行层刻意留成空档：节点声明的 agentId 在空目录里查不到，于是 resume
 * 之后的推进会在工作区准备之前就判定「找不到可用的 Agent」——测试因此
 * 不会拉起真实进程，也不会去动仓库里的 worktree。
 */

const RUN_ID = 'run-stop-api';
const AT = '2026-11-16T00:00:00.000Z';

const tempDirs: string[] = [];
const originalArtifactDir = process.env.AGENT_ARTIFACT_DIR;
const originalWorktreeDir = process.env.AGENT_WORKTREE_DIR;

/** 一条已经冻结、可以推进的运行。 */
function buildRun(runId: string): RunFacts {
  return {
    id: runId,
    title: '停止接口测试',
    summary: '',
    goal: '验证强制停止与继续',
    workspaceRoot: '/tmp/target-repo',
    specVersion: 'v1.0',
    stage: 'execute',
    createdAt: AT,
    nodeOrder: ['impl-a', 'approval-a'],
    nodes: {
      'impl-a': {
        id: 'impl-a',
        type: 'implement',
        title: '实现',
        description: '',
        dependsOn: [],
        files: [],
        agentId: 'ghost-agent',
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
}

async function createFixture(options: { seed?: boolean; runner?: AgentRunner } = {}): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'orchestrator-stop-'));
  tempDirs.push(root);
  process.env.AGENT_ARTIFACT_DIR = join(root, 'artifacts');
  // 节点目录落在临时根下：prepare 会先 mkdir 再调 git，失败也会留下空目录
  process.env.AGENT_WORKTREE_DIR = join(root, 'worktrees');

  const { app, store } = await buildApp({
    logPath: join(root, 'events.jsonl'),
    // 空目录：不探测本机装了什么，测试结果与开发者机器无关
    catalog: options.runner ? undefined : [], runner: options.runner,
    logger: false,
  });
  await app.ready();

  if (options.seed !== false) {
    await store.emit({ type: 'run.created', at: AT, runId: RUN_ID, run: buildRun(RUN_ID) });
    await store.emit({ type: 'run.frozen', at: AT, runId: RUN_ID });
  }

  return { app, store, runId: RUN_ID };
}

/** 让 resume 之后那条 fire-and-forget 的推进链路收尾，再关应用。 */
async function settle(ms = 60): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  if (originalArtifactDir === undefined) {
    delete process.env.AGENT_ARTIFACT_DIR;
  } else {
    process.env.AGENT_ARTIFACT_DIR = originalArtifactDir;
  }
  if (originalWorktreeDir === undefined) {
    delete process.env.AGENT_WORKTREE_DIR;
  } else {
    process.env.AGENT_WORKTREE_DIR = originalWorktreeDir;
  }

  vi.unstubAllEnvs();
  await Promise.all(
    tempDirs.splice(0).map((dir) =>
      rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
        () => {},
      ),
    ),
  );
});

describe('POST /api/runs/:id/stop', () => {
  it('运行不存在时 404', async () => {
    const { app } = await createFixture({ seed: false });

    const response = await app.inject({
      method: 'POST',
      url: '/api/runs/run-ghost/stop',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'run_not_found' });

    await app.close();
  });

  it('停止后返回实际终止数量与派生状态，运行随即变成 paused', async () => {
    const { app, runId } = await createFixture();

    // 动手之前先确认它确实是 running：否则「变成 paused」毫无信息量
    const before = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((before.json() as { status: string }).status).toBe('running');

    const response = await app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/stop`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      ok: boolean;
      cancelledAgents: number;
      status: string;
    };
    expect(body.ok).toBe(true);
    // 没有进程在跑时数量必须是 0——不能为了好看编一个数出来
    expect(body.cancelledAgents).toBe(0);
    expect(body.status).toBe('paused');

    const after = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((after.json() as { status: string }).status).toBe('paused');

    await app.close();
  });

  it('重复停止是幂等的，不会报错也不会改变结论', async () => {
    const { app, runId } = await createFixture();

    const first = await app.inject({ method: 'POST', url: `/api/runs/${runId}/stop` });
    const second = await app.inject({ method: 'POST', url: `/api/runs/${runId}/stop` });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect((second.json() as { status: string }).status).toBe('paused');

    await app.close();
  });

  it('待人工审批的运行停止后是 paused，而不是继续显示「待你处理」', async () => {
    const { app, store, runId } = await createFixture();

    // 造一条「审批在等人」的运行：这是停止按钮必须同样可用的状态
    await store.emit({
      type: 'approval.requested',
      at: AT,
      runId,
      record: {
        id: 'ap-test-1',
        runId,
        nodeId: 'approval-a',
        status: 'pending',
        requestedAt: AT,
      },
    });

    const waiting = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((waiting.json() as { status: string }).status).toBe('waiting_for_boss');

    const stopped = await app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/stop`,
    });
    expect(stopped.statusCode).toBe(200);
    // 停止是编排器不再推进的事实，它必须压过「在等你审批」的显示
    expect((stopped.json() as { status: string }).status).toBe('paused');

    // 再继续：暂停事实被清掉，审批仍在等，于是回到 waiting_for_boss
    await app.inject({ method: 'POST', url: `/api/runs/${runId}/resume` });
    const resumed = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((resumed.json() as { status: string }).status).toBe('waiting_for_boss');

    await settle();
    await app.close();
  });
});

describe('POST /api/runs/:id/resume', () => {
  it('停止之后再继续，状态回到 running', async () => {
    const { app, runId } = await createFixture();

    await app.inject({ method: 'POST', url: `/api/runs/${runId}/stop` });

    const paused = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((paused.json() as { status: string }).status).toBe('paused');

    const resumed = await app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/resume`,
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toEqual({ ok: true });

    const after = await app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect((after.json() as { status: string }).status).toBe('running');

    await settle();
    await app.close();
  });

  it('运行不存在时 404', async () => {
    const { app } = await createFixture({ seed: false });

    const response = await app.inject({
      method: 'POST',
      url: '/api/runs/run-ghost/resume',
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'run_not_found' });

    await app.close();
  });
});

describe('角色与总控调用的独立生命周期', () => {
  it('节点按绑定显示留言、对话和仅当前回复可停止；不会把原生 ID 交给前端', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    let activeSignal: AbortSignal | undefined;
    const { app, store, runId } = await createFixture({ seed: false, runner: {
      async run({ signal }) {
        activeSignal = signal;
        entered();
        await gate;
        return { ok: true, output: 'late', exitCode: 0 };
      },
    } });
    const run = buildRun(runId);
    run.nodes['impl-a']!.agentId = 'codex';
    const prefix = '/api/runs/' + runId + '/nodes/';
    const url = prefix + 'impl-a/messages';
    try {
      await store.emit({ type: 'run.created', at: AT, runId, run });
      const approval = (await app.inject(prefix + 'approval-a/messages/status')).json().capabilities;
      expect(approval).toMatchObject({ mode: 'notes-only', nextExecutionNote: false, canStop: false, executionStream: false });
      await store.emit({ type: 'agent.session', at: AT, runId, nodeId: 'impl-a', agentId: 'foreign-agent', sessionId: 'private-other-session' });
      const unbound = (await app.inject(url + '/status')).json();
      expect(unbound.capabilities).toMatchObject({ mode: 'dialogue', executionResume: 'none', canStop: false, nextExecutionNote: true });
      const turn = app.inject({ method: 'POST', url, payload: { text: '核对结果', expectedAgentId: 'codex' } }).then(result => result);
      await started;
      const status = await app.inject(url + '/status');
      const caps = status.json().capabilities;
      expect(caps).toMatchObject({ canStop: true, canSteer: false });
      expect(status.body).not.toContain('private-other-session');
      const payload = { expectedAgentId: 'codex', turnId: caps.stopTurnId };
      expect((await app.inject({ method: 'POST', url: url + '/stop', payload })).json().requested).toBe(true);
      expect(activeSignal?.aborted).toBe(true);
      expect((await app.inject({ method: 'POST', url: url + '/stop', payload })).json().requested).toBe(false);
      finish();
      expect((await turn).statusCode).toBe(200);
      expect((await app.inject(url + '/status')).json()).toMatchObject({ pending: false, capabilities: { canStop: false, stopping: false } });
      expect(store.eventsForRun(runId).some(event => event.type === 'node.message' && event.text === 'late')).toBe(false);
    } finally {
      finish();
      await app.close();
    }
  }, 12000);
  it('断开浏览器不取消角色；停止指定角色后等实际退出再删除，不写入迟到的回复', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let activeSignal: AbortSignal | undefined;
    const { app, store, runId } = await createFixture({ seed: false, runner: {
      async run({ signal }) {
        activeSignal = signal;
        started();
        await gate;
        return { ok: true, output: 'late', exitCode: 0 };
      },
    } });
    const url = '/api/runs/' + runId;
    const controller = new AbortController();
    try {
      await store.emit({ type: 'run.created', at: AT, runId, run: { ...buildRun(runId), plannerAgentId: 'codex' } });
      const host = await app.listen({ port: 0, host: '127.0.0.1' });
      const call = fetch(host + url + '/roles/product/messages', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '检查进度' }),
        signal: controller.signal }).catch(() => null);
      await entered;
      controller.abort();
      await call;
      expect(activeSignal?.aborted).toBe(false);
      expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(409);
      expect((await app.inject({ method: 'POST', url: url + '/roles/review/stop' })).json().requested).toBe(false);
      expect((await app.inject({ method: 'POST', url: url + '/messages/stop' })).json().requested).toBe(false);
      expect(activeSignal?.aborted).toBe(false);
      const caps = (await app.inject(url + '/roles/product/messages')).json().capabilities;
      expect(caps).toMatchObject({ mode: 'dialogue', replyDelivery: 'stream', canStop: true, canSteer: false, executionResume: 'none' });
      const stopUrl = url + '/roles/product/stop';
      expect((await app.inject({ method: 'POST', url: stopUrl, payload: { turnId: 'stale-turn' } })).json().requested).toBe(false);
      expect(activeSignal?.aborted).toBe(false);
      const payload = { expectedAgentId: 'codex', turnId: caps.stopTurnId };
      expect((await app.inject({ method: 'POST', url: stopUrl, payload })).json().requested).toBe(true);
      expect(activeSignal?.aborted).toBe(true);
      expect((await app.inject({ method: 'POST', url: stopUrl, payload })).json().requested).toBe(false);
      expect((await app.inject(url + '/roles/product/messages')).json().capabilities).toMatchObject({ canStop: false, stopping: true });
      await app.inject({ method: 'POST', url: url + '/stop' });
      const deleting = app.inject({ method: 'DELETE', url }).then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(store.snapshot.runs[runId]).toBeDefined();
      finish();
      const deleted = await deleting;
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect((await app.inject(url)).statusCode).toBe(404);
    } finally {
      finish();
      controller.abort();
      await app.close();
    }
  }, 12000);

  it('取消已冻结任务图的改图调用而不停止运行、不应用迟到的结果', async () => {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    let entered!: () => void;
    const running = new Promise<void>((resolve) => { entered = resolve; });
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let activeSignal: AbortSignal | undefined;
    const { app, store, runId } = await createFixture({ seed: false, runner: {
      async run({ signal }) {
        activeSignal = signal;
        entered();
        await gate;
        return { ok: false, cancelled: true, output: '', exitCode: null };
      },
    } });
    const url = '/api/runs/' + runId + '/messages';
    try {
      await store.emit({ type: 'run.created', at: AT, runId, run: { ...buildRun(runId), plannerAgentId: 'codex' } });
      await store.emit({ type: 'run.frozen', at: AT, runId });
      const turn = app.inject({ method: 'POST', url, payload: { text: '调整任务描述' } }).then((response) => response);
      await running;
      expect((await app.inject(url + '/status')).json().pending).toBe(true);
      expect((await app.inject({ method: 'POST', url: url + '/stop' })).json().requested).toBe(true);
      expect(activeSignal?.aborted).toBe(true);
      finish();
      expect((await turn).json()).toMatchObject({ interrupted: true, applied: [] });
      expect((await app.inject(url + '/status')).json().pending).toBe(false);
      expect(store.eventsForRun(runId).some((event) => event.type === 'dag.amended' || event.type === 'run.paused')).toBe(false);
    } finally {
      finish();
      await app.close();
    }
  }, 12000);
});
describe('定点重试与回退保护', () => {
  it('仅执行选定失败节点，保留失败历史，不调度无关就绪节点', async () => {
    const { app, store, runId } = await createFixture({ seed: false });
    try {
      const run = buildRun(runId);
      run.nodes['other'] = { ...run.nodes['impl-a']!, id: 'other', title: '无关就绪分支' };
      run.nodeOrder.push('other');
      await store.emit({ type: 'run.created', at: AT, runId, run });
      await store.emit({ type: 'run.frozen', at: AT, runId });
      await store.emit({ type: 'node.failed', at: AT, runId, nodeId: 'impl-a', reason: '首次失败记录' });
      const response = await app.inject({ method: 'POST', url: '/api/runs/' + runId + '/retry-failed', payload: { nodeId: 'impl-a' } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().resetNodes).toBe(1);
      expect(store.snapshot.runs[runId]?.nodes.other?.startedAt).toBeUndefined();
      const history = store.eventsForRun(runId);
      expect(history.filter((event) => event.type === 'node.failed' && event.nodeId === 'impl-a')).toHaveLength(2);
      expect(history.some((event) => event.type === 'node.reset' && event.nodeId === 'impl-a')).toBe(true);
    } finally { await app.close(); }
  });
  it('下游有真实执行事实时拒绝清空该路径，不写入 reset 事件', async () => {
    const { app, store, runId } = await createFixture({ seed: false });
    try {
      const run = buildRun(runId);
      run.nodes['child'] = { ...run.nodes['impl-a']!, id: 'child', dependsOn: ['impl-a'], startedAt: AT };
      run.nodeOrder.push('child');
      await store.emit({ type: 'run.created', at: AT, runId, run });
      const r = await app.inject({ method: 'POST', url: '/api/runs/' + runId + '/nodes/impl-a/reset', payload: {} });
      expect(r.statusCode).toBe(409);
      expect(store.eventsForRun(runId).some((e) => e.type === 'node.reset')).toBe(false);
    } finally { await app.close(); }
  });
});
describe('SSE 活动增量', () => {
  it('同一条事件在 SSE 和历史的 ID 相同，断线补齐，不对外广播旧 thinking', async () => {
    const { app, store, runId } = await createFixture({ seed: false });
    const stream = new AbortController();
    const retry = new AbortController();
    const old = new AbortController();
    try {
      await store.emit({ type: 'run.created', at: AT, runId, run: buildRun(runId) });
      const host = await app.listen({ port: 0, host: '127.0.0.1' });
      async function open(signal: AbortSignal, cursor?: string) {
        const response = await fetch(host + '/events', {
          headers: cursor ? { 'Last-Event-ID': cursor } : {}, signal,
        });
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        return async () => {
          while (!buffer.includes('\n\n')) {
            const { value, done } = await reader.read();
            if (done) throw new Error('SSE unexpectedly closed');
            buffer += decoder.decode(value, { stream: true });
          }
          const boundary = buffer.indexOf('\n\n');
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          return {
            cursor: frame.match(/^id: (.+)$/m)?.[1],
            data: JSON.parse(frame.match(/^data: (.+)$/m)![1]!),
          };
        };
      }
      const next = await open(stream.signal);
      expect((await next()).data.checkpoint).toBe(true);
      const emit = (kind: 'text' | 'thinking' | 'summary', chunk: string) =>
        store.emit({ type: 'agent.output', at: AT, runId, agentId: 'codex', kind, chunk });
      await emit('text', 'one ');
      const first = await next();
      expect(first.data.event.message).toBe('one ');
      stream.abort();
      await emit('thinking', 'never stream');
      await emit('text', '{"type":"reasoning","text":"private legacy"}');
      await emit('text', '{"type":"thinking","text":"truncated private');
      await emit('summary', 'public summary');
      await emit('text', '\n two');
      await store.emit({ type: 'agent.output', at: AT, runId, nodeId:'impl-a', agentId: 'codex', kind: 'tool', chunk: 'PRIVATE_ARGS',
        toolName: '终端', toolPhase: 'tool_completed', toolCallId: 'same-call', callId: 'host-call',
        toolEvidence: {source:'codex',operation:'shell',command:'git status',exitCode:0,durationMs:28,
          ...{private:'PRIVATE_ARGS'}} });
      const session = { runId, at: AT, nodeId:'impl-a', agentId:'codex', sessionId:'PRIVATE_SESSION' };
      await store.emit({ ...session, type:'agent.session' });
      await store.emit({ ...session, type:'node.resumed_session' });
      const resumed = await open(retry.signal, first.cursor);
      const summary = await resumed();
      const second = await resumed();
      expect(summary.data.event.kind).toBe('summary');
      expect(second.data.event.message).toBe('\n two');
      const tool = await resumed();
      expect(tool.data.event).toMatchObject({ kind:'tool', toolName:'终端', toolPhase:'tool_completed', toolCallId:'same-call' });
      expect(tool.data.raw).toMatchObject({ type:'agent.output', nodeId:'impl-a', agentId:'codex', toolPhase:'tool_completed', toolCallId:'same-call' });
      const expectedEvidence = {source:'codex',operation:'shell',command:'git status',exitCode:0,durationMs:28};
      expect(tool.data.raw.toolEvidence).toEqual(expectedEvidence);
      expect(tool.data.event.toolEvidence).toEqual(expectedEvidence);
      expect.soft(JSON.stringify(tool.data)).not.toContain('PRIVATE_ARGS');
      for (const type of ['agent.session', 'node.resumed_session']) {
        const notice = (await resumed()).data;
        expect(notice.raw).toEqual({ type, runId, nodeId:'impl-a', agentId:'codex', at:AT });
        expect(notice.event.message).toContain('会话');
        expect(JSON.stringify(notice)).not.toContain('PRIVATE_SESSION');
      }
      expect(store.snapshot.runs[runId]?.nodes['impl-a']?.nativeSessionId).toBe('PRIVATE_SESSION');
      expect((await resumed()).data.checkpoint).toBe(true);
      const history = (await app.inject('/api/runs/' + runId + '/events')).json();
      expect(history.find((event: { message: string }) => event.message === 'one ').id).toBe(first.data.event.id);
      expect(history.find((event: { message: string }) => event.message === '\n two').id).toBe(second.data.event.id);
      await store.emit({type:'node.started', runId, at:AT, nodeId:'impl-a'});
      const output = {type:'agent.output', runId, at:AT, nodeId:'impl-a', agentId:'codex'} as const;
      await store.emit({...output, kind:'thinking', chunk:'private detail'});
      await store.emit({...output, kind:'text', chunk:'{"type":"thinking","text":"private legacy"}'});
      await store.emit({...output, kind:'tool', toolName:'pwsh --token PRIVATE_CMD', chunk:'PRIVATE_ARGS'});
      await store.emit({...output, kind:'text', chunk:'visible response'});
      for (const suffix of ['', '/events', '/nodes/impl-a/events']) {
        const response = await app.inject('/api/runs/' + runId + suffix);
        expect(response.statusCode).toBe(200);
        expect.soft(response.body, suffix).not.toMatch(/never stream|private legacy|private detail|truncated private|PRIVATE_ARGS|PRIVATE_CMD|PRIVATE_SESSION/);
        expect(response.body).toContain('visible response');
        const rows = suffix ? response.json() : response.json().events;
        const replayed = rows.find((row: {toolCallId?:string}) => row.toolCallId==='same-call');
        expect(replayed.id).toBe(tool.data.event.id);
        expect(replayed.toolEvidence).toEqual(expectedEvidence);
      }
      // Display cleanup is not a rewrite of the local journal.
      expect(store.eventsForRun(runId).some(e=>e.type==='agent.output' && e.chunk==='PRIVATE_ARGS')).toBe(true);
      const invalid = await open(old.signal, 'expired-epoch:1');
      expect((await invalid()).data).toMatchObject({ reset: true, reconnected: true });
    } finally {
      stream.abort();
      retry.abort();
      old.abort();
      await app.close();
    }
  }, 10000);
});
