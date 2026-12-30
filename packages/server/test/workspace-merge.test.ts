import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitWorktreeWorkspace } from '../src/workspace';

/**
 * 真实 git 的合并集成测试。
 *
 * 假工作区测不出真正会出事的地方：worktree 的创建参数、未提交改动有没有
 * 落成提交、冲突时集成分支能不能收干净。这里在临时仓库里跑真的 git 与
 * 真的 worktree，Windows 与 Linux 都要跑得通，所以路径一律走 node:path，
 * git 一律走 execFile（不经过 shell，避免引号与转义差异）。
 */

const execFileAsync = promisify(execFile);

/** 每个用例建的临时仓库，afterEach 统一清掉 */
const tempRepos: string[] = [];

const g = { windowsHide: true, timeout: 120_000 } as const;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, ...g });
  return stdout;
}

interface Fixture {
  root: string;
  /** worktree 存放根，刻意不在 root 里：真实服务把它放在编排器自己的 data 下 */
  worktreeRoot: string;
  workspace: GitWorktreeWorkspace;
}

async function createRepo(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'orchestrator-merge-'));
  tempRepos.push(root);
  const worktreeRoot = await mkdtemp(join(tmpdir(), 'orchestrator-merge-wt-'));
  tempRepos.push(worktreeRoot);

  await execFileAsync('git', ['init'], { cwd: root, ...g });
  // 本机可能没有全局身份，临时仓库自带一份，否则 merge 提交会直接失败
  await git(root, ['config', 'user.name', 'Orchestrator Test']);
  await git(root, ['config', 'user.email', 'test@example.invalid']);
  // Windows 默认 autocrlf 会改写换行，冲突与否会跟着漂移；显式关掉保证两端一致
  await git(root, ['config', 'core.autocrlf', 'false']);
  // 全局 gpgsign 开着时，没有密钥的环境提交会失败
  await git(root, ['config', 'commit.gpgsign', 'false']);

  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8');
  await git(root, ['add', '--all']);
  await git(root, ['commit', '-m', 'init']);

  return { root, worktreeRoot, workspace: new GitWorktreeWorkspace(root, worktreeRoot) };
}

/** 集成工作区目录，与 GitWorktreeWorkspace 内部的布局一致 */
function integrationDirOf(worktreeRoot: string, runId: string): string {
  return join(worktreeRoot, runId, '_integration');
}

afterEach(async () => {
  // Windows 上 worktree 里的文件句柄释放得慢，删不掉就重试几次；
  // 临时目录残留不该让测试判红
  await Promise.all(
    tempRepos.splice(0).map((root) =>
      rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
        () => {},
      ),
    ),
  );
});

describe('GitWorktreeWorkspace.merge（真实 git）', () => {
  it('only refreshes a clean workspace pinned to its publication',async()=>{
    const {workspace}=await createRepo();
    const dir=await workspace.prepare('run','producer',[]);
    await writeFile(join(dir,'result'),'value');
    const commit=await workspace.publish('run','producer');
    const nodes=[{id:'producer',commit}];
    expect(await workspace.cleanPublishedBranch('run',nodes)).toBe(true);
    expect(await workspace.cleanPublishedBranch('run',[{id:'producer',commit:'wrong'}])).toBe(false);
    await writeFile(join(dir,'local'),'keep');
    expect(await workspace.cleanPublishedBranch('run',nodes)).toBe(false);
  });
  it('forwards only matching repairs to the pinned retry checkout, including directory globs', async () => {
    const { root, workspace } = await createRepo();
    const id = 'run-scope-repair';
    const other = await workspace.prepare(id, 'observer', []);
    await workspace.prepare(id, 'work', []);
    for (const name of ['src', 'src-old']) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'config.txt'), 'port=8080');
    }
    const edits = ['src/config.txt','src-old/config.txt'].map(path => ({path, before:null, after:'port=8080'}));
    const scoped = await workspace.scopedRepairs(edits, ['src/**']);
    expect(scoped).toEqual([edits[0]]);
    expect(await workspace.scopedRepairs(edits, ['src/'])).toEqual(scoped);
    expect(await workspace.scopedRepairs(edits, [])).toEqual([]);
    workspace.queueRepair(id, 'work', scoped, () => true);
    const dir = await workspace.prepare(id, 'work', []);
    expect(await readFile(join(dir, 'src/config.txt'),'utf8')).toBe('port=8080');
    await expect(readFile(join(dir, 'src-old/config.txt'))).rejects.toMatchObject({ code:'ENOENT' });
    await expect(readFile(join(other, 'src/config.txt'))).rejects.toMatchObject({ code:'ENOENT' });
  });

  it('checks the review branch and rejects both committed and uncommitted reviewer changes', async () => {
    const { workspace } = await createRepo();
    const run = 'run-review-input';
    const dir = await workspace.prepare(run, 'review', []);
    await workspace.assertReviewInput(run, 'review');
    await writeFile(join(dir, 'README.md'), 'unapproved content');
    await expect(workspace.assertReviewInput(run, 'review')).rejects.toThrow('偏离上游');
    await git(dir, ['commit', '-am', 'not reviewed']);
    await expect(workspace.assertReviewInput(run, 'review')).rejects.toThrow('偏离上游');
  });

  it('拒绝发布已提交的越界锁文件，修正后发布声明路径', async () => {
    const { root, workspace } = await createRepo();
    const runId = 'run-publish-scope';
    const dir = await workspace.prepare(runId, 'web', []);
    await expect(workspace.publish(runId, 'web', undefined, {files:['proof.txt'],deliverables:['proof.txt']}))
      .rejects.toThrow('节点未产生文件改动');
    await mkdir(join(dir, 'src', 'nested'), { recursive: true });
    await writeFile(join(dir, 'src', 'nested', 'page.ts'), 'export {};');
    await writeFile(join(dir, 'proof.txt'), 'proof');
    await writeFile(join(dir, 'pnpm-lock.yaml'), 'unowned lockfile');
    await git(dir, ['add', '--all']);
    await git(dir, ['commit', '-m', 'agent commit']);
    const scope = { files: ['src/**/*.ts'], deliverables: ['proof.txt'] };
    const beforePublish = vi.fn();
    await expect(workspace.publish(runId, 'web', beforePublish, scope))
      .rejects.toThrow('节点改动超出声明的文件范围：pnpm-lock.yaml');
    expect(beforePublish).not.toHaveBeenCalled();
    const ref = 'refs/orchestrator/published/' + runId + '/web/commit';
    await expect(git(root, ['rev-parse', '--verify', ref])).rejects.toThrow();
    await rm(join(dir, 'pnpm-lock.yaml'));
    await expect(workspace.publish(runId, 'web', beforePublish, scope)).resolves.toMatch(/^[a-f0-9]+$/);
    expect(beforePublish).toHaveBeenCalledOnce();
  }, 20_000);

  it('treats a trailing-slash scope as a directory, not a partial path prefix', async () => {
    const { workspace } = await createRepo();
    const runId = 'run-directory-scope';
    const dir = await workspace.prepare(runId, 'web', []);
    await mkdir(join(dir, 'server', 'toolchain'), { recursive: true });
    await writeFile(join(dir, 'server', 'toolchain', 'entry.txt'), 'inside');

    await expect(workspace.publish(runId, 'web', undefined, {
      files: ['server/'],
      deliverables: ['server/toolchain/entry.txt'],
    })).resolves.toMatch(/^[a-f0-9]+$/);
  }, 20_000);

  it('keeps a same-prefix sibling and a malformed brace path out of directory scope', async () => {
    const { workspace } = await createRepo();
    const runId = 'run-directory-scope-boundary';
    const dir = await workspace.prepare(runId, 'web', []);
    await mkdir(join(dir, 'server-old'), { recursive: true });
    await writeFile(join(dir, 'server-old', 'entry.txt'), 'outside');

    await expect(workspace.publish(runId, 'web', undefined, {
      files: ['server/'],
      deliverables: ['server/toolchain/entry.txt'],
    })).rejects.toThrow('server-old/entry.txt');

    const second = await workspace.prepare(runId, 'brace-scope', []);
    await mkdir(join(second, 'server'), { recursive: true });
    await writeFile(join(second, 'server', '{'), 'malformed scope artifact');
    await expect(workspace.publish(runId, 'brace-scope', undefined, {
      files: ['server/prototypes/toolchain/**'],
      deliverables: ['server/prototypes/toolchain/entry.txt'],
    })).rejects.toThrow('server/{');
  }, 20_000);

  it('指出下游无法汇合的上游节点和 add/add 冲突文件', async () => {
    const { workspace, worktreeRoot } = await createRepo();
    const runId = 'run-lockfile-conflict';
    for (const id of ['web', 'api']) {
      const dir = await workspace.prepare(runId, id, []);
      await writeFile(join(dir, 'pnpm-lock.yaml'), id);
      await workspace.publish(runId, id);
    }
    await expect(workspace.prepare(runId, 'e2e', ['web', 'api']))
      .rejects.toThrow('无法将上游节点「api」与「web」汇合：Git 合并冲突文件：pnpm-lock.yaml');
    expect(existsSync(join(worktreeRoot, runId, 'e2e'))).toBe(false);
  }, 20_000);

  it('下游读取已发布的实现，审查 diff 与合并保留 Agent 自己提交的文件', async () => {
    const { root, workspace, worktreeRoot } = await createRepo();
    const runId = 'run-with-dependencies';
    const impl = await workspace.prepare(runId, 'commit', []);
    await writeFile(join(impl, 'module.txt'), 'upstream\n');
    await git(impl, ['add', 'module.txt']);
    await git(impl, ['commit', '-m', 'implement module']);
    await workspace.publish(runId, 'commit');
    expect((await workspace.capture(runId, 'commit')).diff).toContain('+upstream');

    const downstream = await workspace.prepare(runId, 'integration', ['commit']);
    const inherited = await readFile(join(downstream, 'module.txt'), 'utf8');
    await writeFile(join(downstream, 'entry.txt'), inherited);
    await workspace.publish(runId, 'integration');
    expect((await workspace.capture(runId, 'integration')).files).toEqual(['entry.txt']);

    const targetBranch = `run/${runId}`;
    await expect(workspace.merge({ runId, targetBranch, nodeIds: ['commit', 'integration'] }))
      .resolves.toMatchObject({ ok: true });
    expect(await git(root, ['show', `${targetBranch}:module.txt`])).toBe('upstream\n');
    const head = await git(root, ['rev-parse', 'HEAD']);
    await expect(workspace.pinIterationBase('run-next', runId, 'f'.repeat(40))).rejects.toThrow('基线已变化');
    const commit = await workspace.pinIterationBase('run-next', runId);
    expect(commit).toBe((await git(root, ['rev-parse', targetBranch])).trim());
    const next = await workspace.prepare('run-next', 'implement', []);
    expect(await readFile(join(next, 'entry.txt'), 'utf8')).toBe('upstream\n');
    expect(await git(root, ['rev-parse', 'HEAD'])).toBe(head);
    await expect(workspace.pinIterationBase('run-next', runId)).rejects.toThrow();
    await expect(workspace.pinIterationBase('run-missing', 'no-such-run')).rejects.toThrow();
    expect(await readFile(join(integrationDirOf(worktreeRoot, runId), 'entry.txt'), 'utf8'))
      .toBe('upstream\n');
  }, 15_000);
  it('发布检查点不会覆盖工作区内尚未提交的手工修改', async () => {
    const {workspace}=await createRepo();
    const dir=await workspace.prepare('run-restore','task');
    await writeFile(join(dir,'shared.txt'),'published');
    const commit=await workspace.publish('run-restore','task');
    expect(await workspace.resumePublished('run-restore','task',commit)).toBe(dir);
    await writeFile(join(dir,'shared.txt'),'human');
    await expect(workspace.resumePublished('run-restore','task',commit)).rejects.toThrow('手工修改');
    expect(await readFile(join(dir,'shared.txt'),'utf8')).toBe('human');
  },20000);
  it('旧运行缺少审查基线时仅允许干净快进，绝不覆盖人工修改', async () => {
    const { root, workspace }=await createRepo();
    const id='run-legacy-base';
    const impl=await workspace.prepare(id,'impl',[]);
    await writeFile(join(impl,'proof.txt'),'old');
    const old=await workspace.publish(id,'impl');
    const review=await workspace.prepare(id,'review',['impl'],{impl:old});
    await workspace.release(id,'review');
    const baseRef='refs/orchestrator/node-base/'+id+'/review';
    expect((await git(root,['rev-parse',baseRef])).trim()).toBe(old);
    await git(root,['update-ref','-d',baseRef]); // simulate old journals/workspaces
    await writeFile(join(impl,'proof.txt'),'new');
    const updated=await workspace.publish(id,'impl');
    await workspace.prepare(id,'review',['impl'],{impl:updated});
    expect(await readFile(join(review,'proof.txt'),'utf8')).toBe('new');
    await git(root,['update-ref','-d',baseRef]);
    await writeFile(join(review,'mine.txt'),'do not discard');
    await writeFile(join(impl,'proof.txt'),'third');
    const third=await workspace.publish(id,'impl');
    await expect(workspace.prepare(id,'review',['impl'],{impl:third})).rejects.toThrow('保留现场');
    expect(await readFile(join(review,'mine.txt'),'utf8')).toBe('do not discard');
    expect((await git(review,['rev-parse','HEAD'])).trim()).toBe(updated);
  }, 20_000);
  it('已发布提交变化时不创建集成分支，也不让审查读取错误版本', async () => {
    const { root, workspace, worktreeRoot } = await createRepo();
    const runId = 'run-stale-proof';
    const targetBranch = `run/${runId}`;
    const impl = await workspace.prepare(runId, 'impl', []);
    await writeFile(join(impl, 'result.txt'), 'first\n');
    const first = await workspace.publish(runId, 'impl');
    await writeFile(join(impl, 'result.txt'), 'second\n');
    const second = await workspace.publish(runId, 'impl');
    expect(second).not.toBe(first);

    await expect(workspace.prepare(runId, 'review', ['impl'], { impl: first })).rejects.toThrow('流程记录不一致');
    const result = await workspace.merge({ runId, targetBranch, nodeIds: ['impl'], expectedCommits: { impl: first } });
    expect(result).toMatchObject({ ok: false, merged: [], reason: expect.stringContaining('流程记录不一致') });
    expect(existsSync(integrationDirOf(worktreeRoot, runId))).toBe(false);
    await expect(workspace.merge({ runId, targetBranch, nodeIds: ['impl'], expectedCommits: { impl: second } }))
      .resolves.toMatchObject({ ok: true });
    expect(await git(root, ['show', `${targetBranch}:result.txt`])).toBe('second\n');
  }, 15_000);

  it('两个节点改同一个文件时返回冲突，并保守地回滚现场', async () => {
    const { worktreeRoot, workspace } = await createRepo();
    const runId = 'run-conflict';
    const targetBranch = `run/${runId}`;

    // 两个节点各自在自己的 worktree 里改同一处，且都不提交——
    // 这正是真实 Agent 的形态：改动留在工作区里
    const dirA = await workspace.prepare(runId, 'impl-a');
    const dirB = await workspace.prepare(runId, 'impl-b');
    await writeFile(join(dirA, 'shared.txt'), 'from a\n', 'utf8');
    await writeFile(join(dirB, 'shared.txt'), 'from b\n', 'utf8');

    const result = await workspace.merge({
      runId,
      nodeIds: ['impl-a', 'impl-b'],
      targetBranch,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('同一文件的同一处改动应当冲突');
    }
    expect(result.branch).toBe(targetBranch);
    expect(result.conflicts).toContain('shared.txt');
    // 第一个节点确实合进去了，冲突不能把既成事实抹掉
    expect(result.merged).toEqual(['impl-a']);
    expect(result.reason).toContain('impl-b');
    expect(result.failedNodeId).toBe('impl-b');

    // 现场必须收干净：留着 MERGING 状态，下一次合并会直接报错
    const integration = integrationDirOf(worktreeRoot, runId);
    const status = await git(integration, ['status', '--porcelain']);
    expect(status.trim()).toBe('');
    const gitDir = (await git(integration, ['rev-parse', '--absolute-git-dir'])).trim();
    expect(existsSync(join(gitDir, 'MERGE_HEAD'))).toBe(false);
    expect(await git(integration, ['show', 'HEAD:shared.txt'])).toBe('from a\n');
  }, 20_000);

  it('两个节点改不同文件时合并成功，merged 如实列出两个节点', async () => {
    const { root, worktreeRoot, workspace } = await createRepo();
    const runId = 'run-clean';
    const targetBranch = `run/${runId}`;

    const dirC = await workspace.prepare(runId, 'impl-c');
    const dirD = await workspace.prepare(runId, 'impl-d');
    await writeFile(join(dirC, 'c.txt'), 'c\n', 'utf8');
    await writeFile(join(dirD, 'd.txt'), 'd\n', 'utf8');

    const result = await workspace.merge({
      runId,
      nodeIds: ['impl-c', 'impl-d'],
      targetBranch,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(`合并应当成功，实际失败：${result.reason}`);
    }
    expect(result.branch).toBe(targetBranch);
    expect(result.merged).toEqual(['impl-c', 'impl-d']);
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/);

    // 未提交的改动要真的进集成分支：两个文件都在集成工作区里
    const integration = integrationDirOf(worktreeRoot, runId);
    expect(await readFile(join(integration, 'c.txt'), 'utf8')).toBe('c\n');
    expect(await readFile(join(integration, 'd.txt'), 'utf8')).toBe('d\n');

    // 重复合并同一批节点应当成功且幂等：集成分支与目录都要被复用，
    // 而不是因为「分支已存在」直接报错
    const again = await workspace.merge({
      runId,
      nodeIds: ['impl-c', 'impl-d'],
      targetBranch,
    });
    expect(again.ok).toBe(true);
    if (again.ok) {
      expect(again.merged).toEqual(['impl-c', 'impl-d']);
    }

    // 合并结束后不删节点 worktree 与分支：冲突排查需要现场
    expect(await git(root, ['branch', '--list', `node/${runId}/impl-c`])).toContain('impl-c');
    expect(existsSync(join(worktreeRoot, runId, 'impl-c'))).toBe(true);
    // 而目标仓库本身必须干净：worktree 一律不落在用户工程里
    expect(existsSync(join(root, '.worktrees'))).toBe(false);
  }, 20_000);

  it.each(['checkpoint', 'receipt'] as const)('recovers an interrupted Git %s write without resetting or remerging committed sources', async (boundary) => {
    const { root, worktreeRoot, workspace } = await createRepo();
    const runId = 'run-write-gap';
    const targetBranch = 'run/' + runId;
    const request = { runId, targetBranch, nodeIds: ['first', 'second'] };
    for (const nodeId of request.nodeIds) {
      const dir = await workspace.prepare(runId, nodeId, []);
      await writeFile(join(dir, nodeId + '.txt'), nodeId);
      await workspace.publish(runId, nodeId);
    }
    const port = workspace as unknown as {
      gitRun: (args: string[], cwd: string, timeout?: number, env?: NodeJS.ProcessEnv) =>
        Promise<{ ok: boolean; stdout: string; stderr: string }>;
    };
    const real = port.gitRun.bind(port);
    const original = vi.spyOn(port, 'gitRun').mockImplementation(async (...call) => {
      const [args] = call;
      if (args[0] === 'update-ref' && (boundary === 'checkpoint' ? args[1]!.endsWith('/commit') : args[1]!.includes('/receipts/'))) {
        throw new Error('fixture interrupted after Git commit');
      }
      return real(...call);
    });
    try {
      await expect(workspace.merge(request)).rejects.toThrow('fixture interrupted after Git commit');
    } finally { original.mockRestore(); }

    const published = (await git(root, ['rev-parse', targetBranch])).trim();
    const reflog = () => git(root, ['reflog', 'show', '--format=%H %gs', targetBranch]);
    const before = await reflog();
    const restarted = new GitWorktreeWorkspace(root, worktreeRoot);
    const result = await restarted.merge(request);
    expect(result).toMatchObject({ ok: true, merged: request.nodeIds });
    const after = await reflog();
    if (boundary === 'checkpoint') {
      expect(after.split('\n').slice(1).join('\n')).toBe(before);
      expect(await git(root, ['rev-parse', targetBranch + '^1'])).toBe(published + '\n');
    } else {
      expect(after).toBe(before);
      expect(result).toMatchObject({ commit: published });
    }
    await expect(restarted.merge(request)).resolves.toEqual(result);
    expect(await reflog()).toBe(after);
  }, 30_000);

  it('does not treat a manually committed integration change as recovered', async () => {
    const { root, worktreeRoot, workspace } = await createRepo();
    const runId = 'run-manual-commit', targetBranch = 'run/' + runId;
    const request = { runId, targetBranch, nodeIds: ['impl'] };
    const dir = await workspace.prepare(runId, 'impl', []);
    await writeFile(join(dir, 'result.txt'), 'result');
    await workspace.publish(runId, 'impl');
    expect((await workspace.merge(request)).ok).toBe(true);
    const integration = integrationDirOf(worktreeRoot, runId);
    await writeFile(join(integration, 'manual.txt'), 'manual');
    await git(integration, ['add', 'manual.txt']);
    await git(integration, ['commit', '-m', 'Manual change']);
    const head = await git(integration, ['rev-parse', 'HEAD']);
    const restarted = new GitWorktreeWorkspace(root, worktreeRoot);
    expect(await restarted.merge(request)).toMatchObject({ ok: false, reason: expect.stringContaining('已保留现场') });
    expect(await git(integration, ['rev-parse', 'HEAD'])).toBe(head);
    expect(await readFile(join(integration, 'manual.txt'), 'utf8')).toBe('manual');
  }, 30_000);

  it('does not reuse a cached integration or reset a clean worktree switched by the user', async () => {
    const { worktreeRoot, workspace } = await createRepo();
    const runId = 'run-switched', request = { runId, targetBranch: 'run/' + runId, nodeIds: ['impl'] };
    const dir = await workspace.prepare(runId, 'impl');
    await writeFile(join(dir, 'result.txt'), 'first');
    expect((await workspace.merge(request)).ok).toBe(true);
    const integration = integrationDirOf(worktreeRoot, runId);
    await git(integration, ['switch', '-c', 'manual']);
    const before = await git(integration, ['reflog', 'show', '--format=%H %gs', 'manual']);
    expect(await workspace.merge(request)).toMatchObject({ ok: false, conflicts: [], merged: [] });
    expect((await git(integration, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('manual');
    expect(await git(integration, ['reflog', 'show', '--format=%H %gs', 'manual'])).toBe(before);
  }, 20_000);
  // This fixture runs two real Git integrations; the Windows CI runner can need more than Vitest's default 5s.
  it('集成回退不覆盖用户原目录或集成工作区内的手工修改', async () => {
    const { root, worktreeRoot, workspace } = await createRepo();
    const runId = 'run-dirty-safety', request = { runId, targetBranch: 'run/' + runId, nodeIds: ['impl'] };
    const dir = await workspace.prepare(runId, 'impl');
    await writeFile(join(dir, 'result.txt'), 'first\n');
    expect((await workspace.merge(request)).ok).toBe(true);
    const integration = integrationDirOf(worktreeRoot, runId);
    const before = await git(integration, ['rev-parse', 'HEAD']);
    await writeFile(join(root, 'human.txt'), '个人未提交内容');
    await writeFile(join(integration, 'result.txt'), '手工编辑尚未提交');
    const again = await workspace.merge(request);
    expect(again).toMatchObject({ ok: false, conflicts: [], merged: [] });
    expect(await git(integration, ['rev-parse', 'HEAD'])).toBe(before);
    expect(await readFile(join(integration, 'result.txt'), 'utf8')).toBe('手工编辑尚未提交');
    expect(await readFile(join(root, 'human.txt'), 'utf8')).toBe('个人未提交内容');
  }, 20_000);
  it('节点分支不存在时返回结构化失败，而不是抛异常', async () => {
    const { workspace } = await createRepo();
    const runId = 'run-ghost';

    // 没有 prepare 过任何节点，直接要求合并
    const result = await workspace.merge({
      runId,
      nodeIds: ['never-ran'],
      targetBranch: `run/${runId}`,
    });

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('不存在的分支不该被当成合并成功');
    }
    expect(result.merged).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.reason).toContain('never-ran');
  });
});
