import { describe, expect, it, vi } from 'vitest';
import {
  advanceRun,
  DEFAULT_AGENT_PROFILES,
  nodeInFlightKey,
  reduce,
  runNode,
  type AdvanceDeps,
  type NodeFacts,
  type OrchestratorEvent,
  type ProjectState,
  type RunFacts,
} from '../src/index';

/**
 * 单节点运行。
 *
 * 这里要钉住三件事：拒绝的判据是「正在跑」而不是「跑过」；单跑不检查依赖；
 * 以及互斥标记真的能挡住第二个并发派发。用假 runner + 假工作区驱动，
 * 绝不启动真实进程。
 */

const AT = '2026-11-16T00:00:00.000Z';

function node(
  partial: Partial<NodeFacts> & Pick<NodeFacts, 'id' | 'type'>,
): NodeFacts {
  return {
    title: partial.id,
    description: '',
    dependsOn: [],
    files: [],
    attempts: 0,
    maxAttempts: 3,
    ...partial,
  };
}

function buildRun(nodes: NodeFacts[], runId = 'run-single'): RunFacts {
  return {
    id: runId,
    title: '单节点运行测试',
    summary: '',
    goal: '验证单跑语义',
    workspaceRoot: '/tmp/target-repo',
    specVersion: 'v1.0',
    stage: 'execute',
    createdAt: AT,
    frozenAt: AT,
    nodeOrder: nodes.map((item) => item.id),
    nodes: Object.fromEntries(nodes.map((item) => [item.id, item])),
  };
}

interface Harness {
  deps: AdvanceDeps;
  events: OrchestratorEvent[];
  state: () => ProjectState;
}

function harness(
  run: RunFacts,
  options: {
    /** 让 runner 停在半路，用来构造「正在跑」的窗口 */
    gate?: Promise<void>;
    output?: string;
  } = {},
): Harness {
  let state: ProjectState = { runs: { [run.id]: run }, approvals: [] };
  const events: OrchestratorEvent[] = [];

  const deps: AdvanceDeps = {
    getRun: (id) => state.runs[id],
    emit: async (event) => {
      events.push(event);
      state = reduce(state, event);
    },
    runner: {
      run: async (_request, onChunk) => {
        if (options.gate) {
          await options.gate;
        }
        const text = options.output ?? 'done';
        onChunk(text);
        return { ok: true, exitCode: 0, output: text };
      },
    },
    workspaceFor: () => ({
      prepare: async (runId, nodeId) => `/tmp/${runId}/${nodeId}`,
      release: async () => {},
    }),
    resolveAgent: (id) => DEFAULT_AGENT_PROFILES.find((agent) => agent.id === id),
    now: () => AT,
    // 互斥表由宿主持有；这里就是那一份
    nodeInFlight: new Set<string>(),
  };

  return { deps, events, state: () => state };
}

describe('runNode 单节点运行', () => {
  it('已开始的节点会被拒绝，且不落任何事件', async () => {
    // startedAt 有值、finishedAt 没有 = 这一轮还没结算完
    const run = buildRun([
      node({ id: 'impl-a', type: 'implement', agentId: 'claude', startedAt: AT }),
    ]);
    const h = harness(run);

    const result = await runNode('run-single', 'impl-a', h.deps);

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('正在执行');
    // 拒绝就必须是「什么都没发生」：不能悄悄开始一个进程再报失败
    expect(h.events).toHaveLength(0);
  });

  it('未开始的节点能跑完，并落下 started / completed', async () => {
    const run = buildRun([
      node({ id: 'impl-a', type: 'implement', agentId: 'claude' }),
    ]);
    const h = harness(run);

    const result = await runNode('run-single', 'impl-a', h.deps);

    expect(result.ok).toBe(true);
    // 只看节点生命周期：agent.output 也会顺带入流，那是执行层的话，不是结局
    expect(
      h.events
        .filter((event) => event.type !== 'agent.output')
        .map((event) => event.type),
    ).toEqual(['node.started', 'node.completed']);
    expect(h.state().runs['run-single']?.nodes['impl-a']?.finishedAt).toBe(AT);
  });

  it('不检查依赖：上游还没完成也照样跑', async () => {
    // impl-b 依赖 impl-a，而 impl-a 一次都没跑过（pending）
    const run = buildRun([
      node({ id: 'impl-a', type: 'implement', agentId: 'claude' }),
      node({ id: 'impl-b', type: 'implement', agentId: 'claude', dependsOn: ['impl-a'] }),
    ]);
    const h = harness(run);

    const result = await runNode('run-single', 'impl-b', h.deps);

    expect(result.ok).toBe(true);
    // 只有 impl-b 被派发；依赖检查是调度器的事，单跑是用户的覆盖指令
    const started = h.events.filter(
      (event) => event.type === 'node.started' && event.nodeId === 'impl-b',
    );
    expect(started).toHaveLength(1);
    expect(h.state().runs['run-single']?.nodes['impl-b']?.finishedAt).toBe(AT);
    expect(h.state().runs['run-single']?.nodes['impl-a']?.startedAt).toBeUndefined();
  });

  it('失败过的节点允许重跑（判据是没在跑，不是没跑过）', async () => {
    // node.failed 会同时写 startedAt 与 finishedAt，这类节点必须还能被单跑
    const run = buildRun([
      node({
        id: 'impl-a',
        type: 'implement',
        agentId: 'claude',
        startedAt: AT,
        finishedAt: AT,
        failureReason: '退出码 1',
      }),
    ]);
    const h = harness(run);

    const result = await runNode('run-single', 'impl-a', h.deps);

    expect(result.ok).toBe(true);
    // node.started 会清掉失败原因：这一轮已经重新开始，旧结论不再成立
    expect(h.state().runs['run-single']?.nodes['impl-a']?.failureReason).toBeUndefined();
    expect(h.state().runs['run-single']?.nodes['impl-a']?.finishedAt).toBe(AT);
  });

  it('互斥标记已被占用时拒绝，不派发也不发事件', async () => {
    const run = buildRun([
      node({ id: 'impl-a', type: 'implement', agentId: 'claude' }),
    ]);
    const h = harness(run);
    h.deps.nodeInFlight?.add(nodeInFlightKey('run-single', 'impl-a'));

    const result = await runNode('run-single', 'impl-a', h.deps);

    expect(result.ok).toBe(false);
    expect(h.events).toHaveLength(0);
  });

  it('同一个节点并发两次，只有一次真的跑起来，结束后标记被撤销', async () => {
    const run = buildRun([
      node({ id: 'impl-a', type: 'implement', agentId: 'claude' }),
    ]);

    let release: () => void = () => {};
    const h = harness(run, {
      gate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });

    const first = runNode('run-single', 'impl-a', h.deps);
    // 第一拍就已经登记，第二拍紧接着发：不必等它跑完
    const second = await runNode('run-single', 'impl-a', h.deps);

    expect(second.ok).toBe(false);
    expect(second.reason).toContain('正在执行');

    release();
    await expect(first).resolves.toEqual({ ok: true });

    // 跑完之后标记必须被撤销，否则这个节点从此既跑不了也重置不了
    expect(h.deps.nodeInFlight?.has(nodeInFlightKey('run-single', 'impl-a'))).toBe(
      false,
    );

    // 撤销之后再跑一次是允许的
    const third = await runNode('run-single', 'impl-a', h.deps);
    expect(third.ok).toBe(true);
  });

  it('运行或节点不存在时给出理由，而不是抛异常', async () => {
    const run = buildRun([node({ id: 'impl-a', type: 'implement', agentId: 'claude' })]);
    const h = harness(run);

    const missingNode = await runNode('run-single', 'impl-ghost', h.deps);
    expect(missingNode.ok).toBe(false);
    expect(missingNode.reason).toContain('节点不存在');

    const missingRun = await runNode('run-ghost', 'impl-a', h.deps);
    expect(missingRun.ok).toBe(false);
    expect(missingRun.reason).toContain('运行不存在');
  });
});

it.each([
  ['workbuddy', 'implement', 'idle'], ['opencode', 'implement', 'idle'],
  ['workbuddy', 'review', undefined], ['claude', 'implement', 'idle'], ['codex', 'implement', 'idle'], ['qoder', 'implement', 'idle'], ['zcode', 'implement', 'idle'], ['trae', 'implement', 'idle'], ['dsh-acp','implement','idle'],
] as const)('selects the correct timeout for %s / %s', async (agentId, type, expected) => {
  const run = buildRun([node({id:'n',type,agentId})]);
  const h = harness(run);
  let called = false;
  h.deps.runner = {run: async request => {
    called = true;
    if (expected) request.onProcessStatus?.('cli_quiet');
    expect(request.timeoutMode).toBe(expected);
    return {ok:false, exitCode:null, output:'', timedOut:true, diagnostic:{kind:'timeout',timeoutSource:'overall',limitMs:1_200_000}};
  }};
  await runNode(run.id,'n',h.deps);
  expect(called).toBe(true);
  if (expected) expect(h.events).toContainEqual(expect.objectContaining({type:'agent.output',kind:'status',chunk:expect.stringContaining('持续静默')}));
  expect(h.events).toContainEqual(expect.objectContaining({type:'node.failed',reason:expect.stringContaining('1200')}));
});


it('serializes overlapping writers across manual and automatic dispatch while an independent task uses a free slot', async () => {
  const run = buildRun([
    node({ id: 'a', type: 'implement', agentId: 'claude', files: ['Docs/Api.md'] }),
    node({ id: 'b', type: 'implement', agentId: 'claude', files: ['docs\\api.md'] }),
    node({ id: 'c', type: 'implement', agentId: 'claude', files: ['ui/screen.ts'] }),
  ]);
  const h = harness(run);
  let entered!: () => void;
  let finish!: () => void;
  const atPrepare = new Promise<void>((resolve) => { entered = resolve; });
  const prepareGate = new Promise<void>((resolve) => { finish = resolve; });
  const starts: string[] = [];
  h.deps.concurrency = 2;
  h.deps.workspaceFor = () => ({
    prepare: async (_runId, nodeId) => {
      starts.push(nodeId);
      if (nodeId === 'a') {
        entered();
        await prepareGate;
      }
      return '/tmp/' + nodeId;
    },
    release: async () => {},
  });

  const manual = runNode(run.id, 'a', h.deps);
  await atPrepare; // no node.started event yet: the lease must already protect the path
  const auto = advanceRun(run.id, h.deps);
  try {
    expect(await runNode(run.id, 'b', h.deps)).toMatchObject({ ok: false, code: 'write_scope_busy' });
    await vi.waitFor(() => expect(starts).toEqual(['a', 'c']));
    await vi.waitFor(() => expect(h.state().runs[run.id]?.nodes.c?.finishedAt).toBeTruthy());
    expect(h.events.find(event => event.type === 'node.started' && event.nodeId === 'b')).toBeUndefined();
  } finally {
    finish();
    await manual;
    await auto;
  }
  expect(starts).toEqual(['a', 'c', 'b']);
  expect(h.deps.nodeInFlight?.size).toBe(0);
  expect(h.events.findIndex(event => event.type === 'node.completed' && event.nodeId === 'a'))
    .toBeLessThan(h.events.findIndex(event => event.type === 'node.started' && event.nodeId === 'b'));
});

it('can stop an automatic run while its only writable path is held by a manual action', async () => {
  const run = buildRun([
    node({ id: 'a', type: 'implement', agentId: 'claude', files: ['api/'] }),
    node({ id: 'b', type: 'implement', agentId: 'claude', files: ['api/router.ts'] }),
  ]);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const h = harness(run, { gate });
  const manual = runNode(run.id, 'a', h.deps);
  const controller = new AbortController();
  const automatic = advanceRun(run.id, { ...h.deps, signal: controller.signal });
  try {
    controller.abort();
    expect(await automatic).toMatchObject({ stopped: 'cancelled', executed: [] });
    expect(h.events.some(event => event.type === 'node.started' && event.nodeId === 'b')).toBe(false);
  } finally {
    finish();
    await manual;
  }
});

it('does not stop after 50 rounds when a large legacy plan requires serial writes', async () => {
  const run = buildRun(Array.from({ length: 56 }, (_, index) =>
    node({ id: 'writer-' + index, type: 'implement', agentId: 'claude' })));
  const h = harness(run);
  const result = await advanceRun(run.id, h.deps);
  expect(result.executed).toHaveLength(56);
  expect(h.state().runs[run.id]?.completedAt).toBeTruthy();
});

it('does not count a pending human approval as a running worker slot', async () => {
  const run = buildRun([
    node({ id: 'approval', type: 'approval', startedAt: AT }),
    node({ id: 'writer', type: 'implement', agentId: 'claude', files: ['a.txt'] }),
  ]);
  const h = harness(run);
  h.deps.concurrency = 1;
  expect(await advanceRun(run.id, h.deps)).toEqual({ executed: ['writer'], stopped: 'awaiting_human' });
});

const task = (id: string, dependsOn: string[] = [], path = id) =>
  node({ id, dependsOn, type: 'implement', agentId: 'claude', files: [path] });
const ok = { ok: true, exitCode: 0, output: 'ok' };

it('refills a released slot from a completed dependency while retaining the slow writer and control boundary', async () => {
  const run = buildRun([
    task('slow', [], 'src/api/**'), task('fast'), task('conflict', [], 'src/api/file'),
    task('next', ['fast']), node({id:'approve', type:'approval', dependsOn:['fast']}),
  ]);
  run.concurrency = 2;
  const h = harness(run);
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  h.deps.runner.run = async ({nodeId}) => {
    seen.push(nodeId);
    if (nodeId === 'slow') await slow;
    return ok;
  };
  const result = advanceRun(run.id, h.deps);
  try {
    await vi.waitFor(() => expect(seen).toEqual(['slow','fast','next']));
    expect(h.events.some(e => e.type === 'approval.requested')).toBe(false);
    expect(h.state().runs[run.id]?.nodes.slow?.finishedAt).toBeUndefined();
  } finally {
    release();
    await result;
  }
  expect(seen).toEqual(['slow','fast','next','conflict']);
  expect((await result).stopped).toBe('awaiting_human');
  expect(h.deps.nodeInFlight?.size).toBe(0);
});

it('waits for amendments and re-reads the graph before refilling, including without a host lease set', async () => {
  const run = buildRun([task('a'), task('b'), task('c')]);
  const h = harness(run);
  h.deps.concurrency = 2;
  delete h.deps.nodeInFlight;
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  let apply!: () => void;
  const amendment = new Promise<void>(resolve => { apply = resolve; });
  let editing = false;
  const seen: string[] = [];
  h.deps.waitBeforeDispatch = () => editing ? amendment : undefined;
  h.deps.runner.run = async ({nodeId}) => {
    seen.push(nodeId);
    if (nodeId === 'a') await slow;
    if (nodeId === 'b') editing = true;
    return ok;
  };
  const done = advanceRun(run.id, h.deps);
  try {
    await vi.waitFor(() => expect(h.state().runs[run.id]?.nodes.b?.finishedAt).toBeTruthy());
    expect(seen).toEqual(['a','b']);
    await h.deps.emit({ type:'run.paused', runId:run.id, at:AT });
  } finally {
    editing = false;
    apply();
    release();
  }
  expect(await done).toEqual({executed:['a','b'],stopped:'paused'});
  expect(seen).toEqual(['a','b']);
});

it.each(['cancel','error'] as const)('drains outstanding workers without refilling after %s', async mode => {
  const run = buildRun([task('a'), task('b'), task('c')]);
  const h = harness(run);
  h.deps.concurrency = 2;
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  h.deps.runner.run = async ({nodeId}) => {
    if (nodeId === 'a') { await slow; return ok; }
    if (mode === 'error') throw new Error('worker stopped');
    return { ok:false, exitCode:null, output:'', cancelled:true };
  };
  let settled = false;
  const done = advanceRun(run.id, h.deps).finally(() => { settled = true; });
  try {
    await vi.waitFor(() => expect(h.deps.nodeInFlight?.size).toBe(1));
    expect(settled).toBe(false);
  } finally { release(); }
  if (mode === 'error') await expect(done).rejects.toThrow('worker stopped');
  else expect((await done).stopped).toBe('cancelled');
  expect(h.deps.nodeInFlight?.size).toBe(0);
  expect(h.state().runs[run.id]?.nodes.c?.startedAt).toBeUndefined();
});

it('模型参数无效时不伪造执行中或模型调用，修正配置后可以直接重试', async () => {
  const run = buildRun([node({id:'ui',type:'implement',agentId:'gemini'})]);
  run.implementAgentId = 'gemini';
  run.roleModels = {implement:'invalid model'};
  const h = harness(run);
  const runner = vi.spyOn(h.deps.runner,'run');
  const release = vi.fn(async () => {});
  h.deps.workspaceFor = () => ({prepare:async () => '/fixture', release});
  await runNode(run.id,'ui',h.deps);
  expect(h.events).toEqual([expect.objectContaining({type:'node.failed',beforeDispatch:true,reason:expect.stringContaining('模型')})]);
  expect(runner).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
  expect(h.deps.nodeInFlight?.size).toBe(0);
  h.state().runs[run.id]!.roleModels = {implement:'valid'};
  await runNode(run.id,'ui',h.deps);
  expect(runner).toHaveBeenCalledTimes(1);
  expect(h.state().runs[run.id]!.nodes.ui?.failureReason).toBeUndefined();
});

it('执行器异常先结算输出和失败事实，释放租约后可显式重试', async () => {
  const run = buildRun([task('a'), task('b', ['a'])]);
  const h = harness(run);
  const failure = new Error('internal transport exception');
  const release = vi.fn(async () => {});
  h.deps.workspaceFor = () => ({prepare:async () => '/fixture', release});
  h.deps.runner.run = async (_request, onChunk) => {
    onChunk('{"type":"assistant","message":{"content":[{"type":"text","text":"工作记录"}]}}');
    throw failure;
  };

  await expect(advanceRun(run.id, h.deps)).rejects.toBe(failure);
  expect(h.events.map(e => e.type)).toEqual(['node.started','agent.output','node.failed']);
  expect(JSON.stringify(h.events)).not.toContain(failure.message);
  const latest = h.state().runs[run.id]!;
  expect(latest.nodes.a).toMatchObject({finishedAt:AT,failureReason:expect.stringContaining('执行器')});
  expect(latest.nodes.b?.startedAt).toBeUndefined();
  expect(h.deps.nodeInFlight?.size).toBe(0);
  expect(release).toHaveBeenCalledTimes(1);
  h.deps.runner.run = async () => ok;
  expect(await runNode(run.id, 'a', h.deps)).toEqual({ok:true});
});

it('单跑收到停止后，等待同一租约的调度器不会在本轮重新派发', async () => {
  const run = buildRun([task('a'),task('b',['a'])]);
  const h = harness(run);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const call = vi.fn(async () => { await gate; return ok; });
  h.deps.runner.run = call;
  const manual = runNode(run.id,'a',h.deps);
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  const automatic = advanceRun(run.id,h.deps);
  await h.deps.emit({ type:'node.interrupted', at:AT, runId:run.id, nodeId:'a', reason:'用户停止' });
  release();
  await manual;
  expect(await automatic).toEqual({executed:[],stopped:'cancelled'});
  expect(call).toHaveBeenCalledTimes(1);
  expect(h.deps.nodeInFlight?.size).toBe(0);
  const resumed = await advanceRun(run.id,h.deps);
  expect(resumed).toEqual({executed:['a','b'],stopped:'idle'});
});

it.each([true,false])('停止时先保留未确认文件，再按工作区种类释放临时资源（持久工作树：%s）', async persistent => {
  const run = buildRun([task('a')]);
  const h = harness(run);
  const order: string[] = [];
  h.deps.runner.run = async () => {
    await h.deps.emit({type:'node.interrupted',at:AT,runId:run.id,nodeId:'a',reason:'用户停止'});
    return ok;
  };
  h.deps.workspaceFor = () => ({
    prepare: async () => '/fixture',
    ...(persistent ? {publish:async () => { order.push('publish'); return 'a'.repeat(40); }} : {}),
    release: async () => { order.push('release'); },
  });
  h.deps.saveRecoveryFiles = async () => { order.push('recovery'); return undefined; };
  expect((await advanceRun(run.id, h.deps)).stopped).toBe('cancelled');
  expect(order).toEqual(persistent ? ['recovery'] : ['recovery','release']);
});

describe('所有 CLI 的独立浏览器验证约束', () => {
  it.each([
    ['claude', 'implement'], ['opencode', 'review'], ['codex', 'implement'],
    ['opencode', 'implement'], ['claude', 'review'], ['codex', 'review'],
  ] as const)('%s/%s 从真实节点派发入口收到相同的预检并不改变权限', async (agentId, type) => {
    const run = buildRun([node({id:'case',type,agentId,title:'复核本机应用'})]);
    const h = harness(run, {output:type==='review'?'VERDICT: APPROVED':'ok'});
    let prompt = ''; let policy = '';
    const old = h.deps.runner.run;
    h.deps.runner.run = async (req, onChunk) => {
      prompt = req.prompt ?? req.stdin ?? '';
      policy = req.policy ?? '';
      return old(req, onChunk);
    };
    await runNode(run.id, 'case', h.deps);
    for(const literal of ['os.tmpdir()', 'fs.mkdtempSync', 'Join-Path','读回','--user-data-dir=','shell:false','DevToolsActivePort','不提权','不借用个人浏览器配置','启动失败不算验收通过']) {
      expect(prompt).toContain(literal);
    }
    if(type==='review')expect(prompt).toContain('不得编辑项目文件、创建测试脚本');
    expect(prompt).not.toMatch(/C:\\Users\\/i);
    expect(policy).toBe(type==='review'?'default':'accept-edits');
  });
});
