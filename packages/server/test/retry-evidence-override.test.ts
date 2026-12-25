import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import type { AgentProfile, AgentRunner, NodeFacts, RunFacts } from '@orchestrator/core';
import { newSupervisorFacts } from '@orchestrator/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';

const dirs: string[] = [];
const apps: AppContext[] = [];
const AT = '2026-11-16T00:00:00.000Z';
const MiB = 1024 * 1024;

async function temp(prefix = 'retry-evidence-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(directory);
  return directory;
}

function git(root: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-C', root, '-c', 'user.name=Workflow Test', '-c', 'user.email=test@example.invalid', ...args],
    { encoding: 'utf8', windowsHide: true },
  ).trim();
}

async function initRepo(root: string): Promise<void> {
  await writeFile(join(root, 'README.md'), 'init\n');
  git(root, 'init', '-q');
  git(root, 'add', 'README.md');
  git(root, 'commit', '-q', '-m', 'init');
}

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
    permissionArgs: { default: [], 'accept-edits': [], auto: [], 'bypass-permissions': [] },
    session: { derive: 'none', resumeArgs: [] },
    timeoutMs: 60_000,
  };
}

interface Fixture {
  app: AppContext['app'];
  store: AppContext['store'];
  root: string;
  data: string;
  worktrees: string;
}

async function createFixture(runner: AgentRunner): Promise<Fixture> {
  const root = await temp('retry-evidence-repo-');
  const data = await temp('retry-evidence-data-');
  const worktrees = join(data, 'worktrees');
  await initRepo(root);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'git');
  vi.stubEnv('AGENT_WORKTREE_DIR', worktrees);
  vi.stubEnv('AGENT_ARTIFACT_DIR', join(data, 'artifacts'));
  const ctx = await buildApp({
    logPath: join(data, 'events.jsonl'),
    catalog: [agent('codex')],
    runner,
    logger: false,
  });
  apps.push(ctx);
  await ctx.app.ready();
  return { app: ctx.app, store: ctx.store, root, data, worktrees };
}

function buildRun(runId: string, root: string, node: Partial<NodeFacts>): RunFacts {
  return {
    id: runId,
    title: '证据核验测试',
    summary: '',
    goal: '验证声明产物核验与人工确认',
    workspaceRoot: root,
    specVersion: 'v1.0',
    stage: 'execute',
    createdAt: AT,
    nodeOrder: ['implement'],
    nodes: {
      implement: {
        id: 'implement',
        type: 'implement',
        title: '实现公告页面',
        description: '',
        dependsOn: [],
        files: ['index.html'],
        deliverables: [{ path: 'index.html' }],
        acceptance: ['打开页面核对'],
        agentId: 'codex',
        attempts: 0,
        maxAttempts: 3,
        ...node,
      },
    },
  };
}

/** 先直接写入运行事实，再推进到节点失败。 */
async function seedFailed(fixture: Fixture, runId: string, node: Partial<NodeFacts>) {
  const run = buildRun(runId, fixture.root, node);
  await fixture.store.emit({ type: 'run.created', at: AT, runId, run });
  await fixture.store.emit({ type: 'run.frozen', at: AT, runId });
  const advanced = await fixture.app.inject({ method: 'POST', url: `/api/runs/${runId}/advance` });
  expect(advanced.statusCode, advanced.body).toBe(200);
  await vi.waitFor(() => {
    expect(fixture.store.snapshot.runs[runId]?.nodes.implement?.failureReason).toBeDefined();
  }, { timeout: 10_000 });
}

const preview = async (app: Fixture['app'], runId: string) =>
  (await app.inject({ method: 'GET', url: `/api/runs/${runId}/nodes/implement/retry-preview` })).json();

const retry = (
  app: Fixture['app'],
  runId: string,
  payload: Record<string, unknown>,
): Promise<LightMyRequestResponse> =>
  app.inject({ method: 'POST', url: `/api/runs/${runId}/retry-failed`, payload });

afterEach(async () => {
  await Promise.all(apps.splice(0).map((ctx) => ctx.app.close().catch(() => {})));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  vi.unstubAllEnvs();
});

describe('失败节点重跑的证据核验', () => {
  it('没有声明 deliverables、files 只含 ** 的失败 implement 可直接预览并重跑', async () => {
    let calls = 0;
    const runner: AgentRunner = {
      async run() {
        calls += 1;
        if (calls === 1) return { ok: false, exitCode: 1, output: '', error: '首次失败' };
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const fixture = await createFixture(runner);
    const runId = 'run-no-deliverables';
    // 旧逻辑会回退到 node.files 的 ** 并卡死；现在无 deliverables 直接不阻断。
    await seedFailed(fixture, runId, { files: ['**'], deliverables: undefined });
    expect(calls).toBe(1);

    const shown = await preview(fixture.app, runId);
    expect(shown).toMatchObject({ allowed: true, overrideAllowed: false });
    expect(shown.blockReason).toBeUndefined();
    expect(shown.interruptedArtifacts).toBeUndefined();

    const result = await retry(fixture.app, runId, { nodeId: 'implement', previewToken: shown.token });
    expect(result.statusCode, result.body).toBe(200);
    expect(calls).toBe(2);
    expect(fixture.store.eventsForRun(runId).some((event) =>
      event.type === 'node.reset' && event.reason === '重试失败节点')).toBe(true);
  }, 30_000);

  it('声明 .npmrc / .env.example 这类仓库文件可正常核验，不返回 unavailable', async () => {
    let calls = 0;
    const runner: AgentRunner = {
      async run(request) {
        calls += 1;
        if (calls === 1) {
          await writeFile(join(request.cwd, '.npmrc'), 'registry=https://example.invalid\n');
          await writeFile(join(request.cwd, '.env.example'), 'EXAMPLE=1\n');
          return { ok: false, exitCode: 23, output: '', error: 'CLI 异常退出' };
        }
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const fixture = await createFixture(runner);
    const runId = 'run-dotfiles';
    await seedFailed(fixture, runId, {
      files: ['.npmrc', '.env.example'],
      deliverables: [{ path: '.npmrc' }, { path: '.env.example' }],
    });

    const shown = await preview(fixture.app, runId);
    expect(shown).toMatchObject({
      allowed: true,
      overrideAllowed: false,
      interruptedArtifacts: { status: 'changes', count: 2 },
    });
    expect(shown.blockReason).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain('unavailable');
    const result = await retry(fixture.app, runId, { nodeId: 'implement', previewToken: shown.token });
    expect(result.statusCode, result.body).toBe(200);
    expect(calls).toBe(2);
  }, 30_000);

  it('声明产物超过 32 MiB：默认仍阻断，allowUnverified 可人工确认后重跑且进入回执指纹', async () => {
    let calls = 0;
    const runner: AgentRunner = {
      async run(request) {
        calls += 1;
        if (calls === 1) {
          const file = await open(join(request.cwd, 'index.html'), 'w');
          try { await file.truncate(32 * MiB + 1); } finally { await file.close(); }
          return { ok: false, exitCode: 23, output: '', error: 'CLI 异常退出' };
        }
        await writeFile(join(request.cwd, 'index.html'), '<!doctype html><title>ok</title>\n');
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const fixture = await createFixture(runner);
    const runId = 'run-oversized';
    await seedFailed(fixture, runId, { files: ['index.html'], deliverables: [{ path: 'index.html' }] });

    const shown = await preview(fixture.app, runId);
    expect(shown).toMatchObject({
      allowed: false,
      overrideAllowed: true,
      interruptedArtifacts: { status: 'unavailable' },
    });
    expect(shown.blockReason).toContain('32 MiB');

    // 原默认行为保持：不传 allowUnverified 仍然 409。
    const blocked = await retry(fixture.app, runId, { nodeId: 'implement', previewToken: shown.token });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe('retry_blocked');
    // 没带预览令牌或令牌不匹配时不能走人工确认。
    const noToken = await retry(fixture.app, runId, { nodeId: 'implement', allowUnverified: true });
    expect(noToken.statusCode).toBe(409);
    expect(noToken.json().error).toBe('retry_preview_stale');
    const wrongToken = await retry(fixture.app, runId, {
      nodeId: 'implement', allowUnverified: true, previewToken: '0'.repeat(64),
    });
    expect(wrongToken.statusCode).toBe(409);
    expect(wrongToken.json().error).toBe('retry_preview_stale');
    expect(calls).toBe(1);

    const requestId = '6b3f0f9b-8a3e-4f2e-9d5a-2c8c7f1e4a10';
    const overridden = await retry(fixture.app, runId, {
      nodeId: 'implement', allowUnverified: true, previewToken: shown.token, requestId,
    });
    expect(overridden.statusCode, overridden.body).toBe(200);
    expect(calls).toBe(2);
    expect(fixture.store.eventsForRun(runId).some((event) =>
      event.type === 'node.reset' && event.reason === '未核验声明产物后重跑')).toBe(true);

    // 同一 requestId + allowUnverified 复用回执，不重复执行；去掉 allowUnverified 则是不同确认。
    const replay = await retry(fixture.app, runId, {
      nodeId: 'implement', allowUnverified: true, previewToken: shown.token, requestId,
    });
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ reused: true });
    expect(calls).toBe(2);
    const conflict = await retry(fixture.app, runId, {
      nodeId: 'implement', previewToken: shown.token, requestId,
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe('request_id_conflict');
  }, 30_000);

  it('通配符声明产物：unavailable 可人工确认，但冲突场景 overrideAllowed=false 仍 409', async () => {
    // --- 通配符：unavailable，允许人工确认 ---
    let wildCalls = 0;
    const wildRunner: AgentRunner = {
      async run() {
        wildCalls += 1;
        if (wildCalls === 1) return { ok: false, exitCode: 1, output: '', error: '首次失败' };
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const wildFixture = await createFixture(wildRunner);
    const wildRunId = 'run-wildcard';
    await seedFailed(wildFixture, wildRunId, {
      files: ['dist/**'], deliverables: [{ path: 'dist/**' }],
    });
    const wildPreview = await preview(wildFixture.app, wildRunId);
    expect(wildPreview).toMatchObject({
      allowed: false,
      overrideAllowed: true,
      interruptedArtifacts: { status: 'unavailable', reason: expect.stringContaining('通配符') },
    });
    const wildResult = await retry(wildFixture.app, wildRunId, {
      nodeId: 'implement', allowUnverified: true, previewToken: wildPreview.token,
    });
    expect(wildResult.statusCode, wildResult.body).toBe(200);
    expect(wildCalls).toBe(2);

    // --- 冲突：overrideAllowed=false，allowUnverified 也被 409 拒绝 ---
    let conflictCalls = 0;
    const conflictRunner: AgentRunner = {
      async run(request) {
        conflictCalls += 1;
        if (conflictCalls === 1) {
          await writeFile(join(request.cwd, 'index.html'), 'draft\n');
          return { ok: false, exitCode: 23, output: '', error: 'CLI 异常退出' };
        }
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const conflictFixture = await createFixture(conflictRunner);
    const conflictRunId = 'run-conflict';
    await seedFailed(conflictFixture, conflictRunId, { files: ['index.html'], deliverables: [{ path: 'index.html' }] });
    const nodeDir = join(conflictFixture.worktrees, conflictRunId, 'implement');
    await rm(join(nodeDir, 'index.html'));
    await mkdir(join(nodeDir, 'index.html'));

    const conflictPreview = await preview(conflictFixture.app, conflictRunId);
    expect(conflictPreview).toMatchObject({
      allowed: false,
      overrideAllowed: false,
      interruptedArtifacts: { status: 'conflict' },
    });
    expect(conflictPreview.blockReason).toContain('冲突');
    const conflictBlocked = await retry(conflictFixture.app, conflictRunId, {
      nodeId: 'implement', allowUnverified: true, previewToken: conflictPreview.token,
    });
    expect(conflictBlocked.statusCode).toBe(409);
    expect(conflictBlocked.json().error).toBe('retry_blocked');
    expect(conflictCalls).toBe(1);
    expect(conflictFixture.store.eventsForRun(conflictRunId).some((event) =>
      event.type === 'node.reset')).toBe(false);
  }, 45_000);

  it('cleans only a confirmed zero-byte orphan and then performs a real retry', async () => {
    let calls = 0;
    const fixture = await createFixture({
      async run(request) {
        calls += 1;
        if (calls === 1) {
          return { ok: false, exitCode: 23, output: '', error: 'scope mismatch: server/{' };
        }
        await writeFile(join(request.cwd, 'index.html'), '<!doctype html><title>ok</title>\n');
        return { ok: true, exitCode: 0, output: 'tool receipt: recovered' };
      },
    });
    const runId = 'run-confirmed-cleanup';
    try {
      // A tracked user file is inside the declared write scope but is not the
      // cleanup candidate. It must survive the recovery transition unchanged.
      await mkdir(join(fixture.root, 'server'), { recursive: true });
      await writeFile(join(fixture.root, 'server', 'user.txt'), 'keep me\n');
      git(fixture.root, 'add', 'server/user.txt');
      git(fixture.root, 'commit', '-q', '-m', 'user file');
      await seedFailed(fixture, runId, {
        files: ['index.html', 'server/user.txt'],
        deliverables: [{ path: 'index.html' }],
      });
      const nodeDir = join(fixture.worktrees, runId, 'implement');
      await mkdir(join(nodeDir, 'server'), { recursive: true });
      await writeFile(join(nodeDir, 'server', '{'), '');
      expect(existsSync(join(nodeDir, 'server', '{'))).toBe(true);

      const shown = await preview(fixture.app, runId);
      expect(shown.allowed).toBe(false);
      expect(shown.interruptedArtifacts).toMatchObject({ status: 'conflict' });

      const retried = await retry(fixture.app, runId, {
        nodeId: 'implement',
        previewToken: shown.token,
        reason: '用户确认清理 server/{ 后重跑',
        cleanupPaths: ['server/{'],
      });
      expect(retried.statusCode, retried.body).toBe(200);
      expect(calls).toBe(2);
      expect(existsSync(join(nodeDir, 'server', '{'))).toBe(false);
      const preservedUserFile = await readFile(join(nodeDir, 'server', 'user.txt'), 'utf8');
      expect(preservedUserFile.replace(/\r\n/g, '\n')).toBe('keep me\n');

      const events = fixture.store.eventsForRun(runId);
      expect(events.filter((event) => event.type === 'node.started')).toHaveLength(2);
      expect(events.some((event) => event.type === 'node.failed')).toBe(true);
      expect(events.some((event) => event.type === 'node.reset')).toBe(true);
      expect(events.some((event) => event.type === 'node.completed')).toBe(true);
    } finally {
      await fixture.app.close();
    }
  }, 45_000);

  it('依赖缓存与写入范围内的 helper 不阻断重跑，超出写入范围仍被明确拒绝', async () => {
    let calls = 0;
    const runner: AgentRunner = {
      async run(request) {
        calls += 1;
        if (calls === 1) {
          await mkdir(join(request.cwd, 'server', 'node_modules', 'pkg'), { recursive: true });
          await mkdir(join(request.cwd, 'server', 'prototypes', 'api-contract'), { recursive: true });
          await writeFile(join(request.cwd, 'index.html'), '<!doctype html><title>first</title>\n');
          await writeFile(join(request.cwd, 'server', 'prototypes', 'api-contract', 'helper.mjs'), 'export {};\n');
          for (let i = 0; i < 5; i += 1) {
            await writeFile(join(request.cwd, 'server', 'node_modules', 'pkg', `dep-${i}.js`), '// dep\n');
          }
          return { ok: false, exitCode: 23, output: '', error: 'CLI 异常退出' };
        }
        await writeFile(join(request.cwd, 'index.html'), '<!doctype html><title>recovered</title>\n');
        return { ok: true, exitCode: 0, output: 'done' };
      },
    };
    const fixture = await createFixture(runner);
    const runId = 'run-cache-and-scope';
    await seedFailed(fixture, runId, {
      files: ['index.html', 'server/prototypes/api-contract/**'],
      deliverables: [{ path: 'index.html' }],
    });

    const shown = await preview(fixture.app, runId);
    expect(shown).toMatchObject({ allowed: true, interruptedArtifacts: { status: 'changes' } });
    expect(shown.blockReason).toBeUndefined();
    const retried = await retry(fixture.app, runId, { nodeId: 'implement', previewToken: shown.token });
    expect(retried.statusCode, retried.body).toBe(200);
    expect(calls).toBe(2);
  }, 45_000);

  it('超出 node.files 的历史文件会被区分报告为写入范围问题，而不是 Git 冲突', async () => {
    let calls = 0;
    const fixture = await createFixture({
      async run() {
        calls += 1;
        return { ok: false, exitCode: 23, output: '', error: 'fixture failure' };
      },
    });
    const runId = 'run-outside-scope';
    await seedFailed(fixture, runId, {
      files: ['index.html'],
      deliverables: [{ path: 'index.html' }],
    });
    const nodeDir = join(fixture.worktrees, runId, 'implement');
    await writeFile(join(nodeDir, 'index.html'), '<!doctype html><title>first</title>\n');
    await writeFile(join(nodeDir, 'unexpected.txt'), 'outside\n');

    const shown = await preview(fixture.app, runId);
    expect(shown.allowed).toBe(false);
    expect(shown.blockReason).toContain('超出授权写入范围');
    expect(shown.blockReason).toContain('unexpected.txt');
    expect(shown.interruptedArtifacts.reason).toContain('超出授权写入范围');
    expect(calls).toBe(1);
  }, 45_000);

  it('allows a selected terminal worker retry on a PM run, but still rejects an unscoped retry', async () => {
    let calls = 0;
    const fixture = await createFixture({
      async run(request) {
        calls += 1;
        if (calls === 1) return { ok: false, exitCode: 23, output: '', error: 'fixture failure' };
        await writeFile(join(request.cwd, 'index.html'), '<!doctype html><title>recovered</title>\n');
        return { ok: true, exitCode: 0, output: 'done' };
      },
    });
    const runId = 'run-pm-selected-retry';
    await seedFailed(fixture, runId, { files: ['index.html'], deliverables: [{ path: 'index.html' }] });
    // This fixture emulates the real PM-supervised run without changing the
    // worker failure evidence or granting a graph amendment.
    fixture.store.snapshot.runs[runId]!.supervisor = newSupervisorFacts();
    const shown = await preview(fixture.app, runId);
    const unscoped = await retry(fixture.app, runId, {});
    expect(unscoped.statusCode).toBe(409);
    expect(unscoped.json().error).toBe('pm_dialogue_only');
    const selected = await retry(fixture.app, runId, { nodeId: 'implement', previewToken: shown.token });
    expect(selected.statusCode, selected.body).toBe(200);
    expect(calls).toBe(2);
  }, 45_000);
});
