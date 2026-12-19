import { tmpdir } from 'node:os';
import type { AgentRunRequest } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveExecutable } from '../src/probe.js';
import { SpawnAgentRunner } from '../src/runners.js';
import { AcpRunner } from '../src/runners/acp.js';
import { CodexAppServerRunner } from '../src/runners/codex.js';
import { DshSdkRunner } from '../src/runners/dsh-sdk.js';
import { PiRpcRunner } from '../src/runners/pi.js';
import { isPidAlive } from '../src/process-tree.js';

vi.mock('../src/probe.js', () => ({ resolveExecutable: vi.fn() }));

const resolvedNode = (): { command: string; prefixArgs: string[]; path: string } => ({
  command: process.execPath, prefixArgs: [], path: process.execPath,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function baseRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    runId: 'run-abort-window',
    nodeId: 'node-1',
    agentId: 'codex',
    bin: 'codex',
    argv: ['codex', '--version'],
    stdin: '完成任务',
    cwd: tmpdir(),
    timeoutMs: 10_000,
    policy: 'default',
    ...overrides,
  };
}

afterEach(() => {
  vi.mocked(resolveExecutable).mockReset();
});

describe('SpawnAgentRunner 订阅 AbortSignal', () => {
  it('只 abort signal（不调用 cancel）也会终止正在运行的子进程并返回 cancelled:true', async () => {
    vi.mocked(resolveExecutable).mockResolvedValue(resolvedNode());
    const registered: number[] = [];
    const registry = {
      register: async (record: { pid: number }) => { registered.push(record.pid); return record.pid; },
      unregister: async () => {},
      reap: async () => ({ terminated: [] }),
    } as never;
    const runner = new SpawnAgentRunner(registry);
    const controller = new AbortController();
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const resultPromise = runner.run(
      baseRequest({
        agentId: 'opencode',
        bin: 'opencode',
        argv: ['opencode', '-e', 'setInterval(() => {}, 1000)'],
        signal: controller.signal,
        onProcessStatus: (phase) => { if (phase === 'cli_started') started(); },
      }),
      () => {},
    );
    await running;
    expect(registered).toHaveLength(1);
    const pid = registered[0]!;
    expect(isPidAlive(pid)).toBe(true);

    controller.abort();
    const result = await resultPromise;
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(result.timedOut).toBeFalsy();
    await vi.waitFor(() => expect(isPidAlive(pid)).toBe(false), { timeout: 5_000 });
    // 进程已退出并结算：不会再有可取消的条目
    expect(await runner.cancel({ runId: 'run-abort-window' })).toBe(0);
  }, 20_000);
});

describe('runner 启动窗口被 abort', () => {
  it('ACP：解析可执行文件期间 abort 返回 cancelled 且不 spawn', async () => {
    const gate = deferred<ReturnType<typeof resolvedNode> | undefined>();
    vi.mocked(resolveExecutable).mockReturnValue(gate.promise);
    const controller = new AbortController();
    const pending = new AcpRunner().run(
      baseRequest({ signal: controller.signal, argv: ['codex', '--acp'], stdin: '任务' }),
      () => {},
    );
    controller.abort();
    // 如果实现没有在 await 之后复核 signal，这里会真的 spawn 这个必然失败的进程，
    // 返回就是普通错误而不是 cancelled。
    gate.resolve({ command: process.execPath, prefixArgs: ['-e', 'process.exit(9)'], path: process.execPath });
    const result = await pending;
    expect(result).toMatchObject({ ok: false, cancelled: true });
  });

  it('Codex：解析可执行文件期间 abort 返回 cancelled 且不 spawn', async () => {
    const gate = deferred<ReturnType<typeof resolvedNode> | undefined>();
    vi.mocked(resolveExecutable).mockReturnValue(gate.promise);
    const controller = new AbortController();
    const pending = new CodexAppServerRunner().run(
      baseRequest({ signal: controller.signal, argv: ['codex', 'exec', '任务'] }),
      () => {},
    );
    controller.abort();
    gate.resolve({ command: process.execPath, prefixArgs: ['-e', 'process.exit(9)'], path: process.execPath });
    expect(await pending).toMatchObject({ ok: false, cancelled: true });
  });

  it('DSH：加载 SDK / 解析可执行文件期间 abort 返回 cancelled 且不创建 harness', async () => {
    let harnesses = 0;
    const runner = new DshSdkRunner();
    (runner as unknown as { sdkModule: Promise<unknown> }).sdkModule = Promise.resolve({
      DeepSeekHarness: class {
        constructor() {
          harnesses += 1;
          throw new Error('取消后不应创建 harness');
        }
      },
    });
    const gate = deferred<ReturnType<typeof resolvedNode> | undefined>();
    vi.mocked(resolveExecutable).mockReturnValue(gate.promise);
    const controller = new AbortController();
    const pending = runner.run(baseRequest({ signal: controller.signal, stdin: '任务' }), () => {});
    controller.abort();
    gate.resolve(resolvedNode());
    const result = await pending;
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(harnesses).toBe(0);
  });

  it('DSH：SDK 仍在加载时 abort，加载完成后也返回 cancelled 且不创建 harness', async () => {
    let harnesses = 0;
    const sdk = deferred<unknown>();
    const runner = new DshSdkRunner();
    (runner as unknown as { sdkModule: Promise<unknown> }).sdkModule = sdk.promise;
    vi.mocked(resolveExecutable).mockResolvedValue(resolvedNode());
    const controller = new AbortController();
    const pending = runner.run(baseRequest({ signal: controller.signal, stdin: '任务' }), () => {});
    controller.abort();
    sdk.resolve({
      DeepSeekHarness: class {
        constructor() {
          harnesses += 1;
          throw new Error('取消后不应创建 harness');
        }
      },
    });
    const result = await pending;
    expect(result).toMatchObject({ ok: false, cancelled: true });
    expect(harnesses).toBe(0);
  });

  it('Pi：解析可执行文件期间 abort 返回 cancelled 且不 spawn', async () => {
    const gate = deferred<ReturnType<typeof resolvedNode> | undefined>();
    vi.mocked(resolveExecutable).mockReturnValue(gate.promise);
    const controller = new AbortController();
    const pending = new PiRpcRunner().run(
      baseRequest({ agentId: 'pi', bin: 'pi', signal: controller.signal, stdin: '任务' }),
      () => {},
    );
    controller.abort();
    gate.resolve(resolvedNode());
    expect(await pending).toMatchObject({ ok: false, cancelled: true });
  });
});
