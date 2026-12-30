import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmdirSync } from 'node:fs';
import { lstat, mkdir, open, realpath, readdir, rm, stat, unlink } from 'node:fs/promises';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type {
  MergeRequest,
  MergeResult,
  NodeArtifact,
  PublicationPlan,
  WorkspacePort,
} from '@orchestrator/core';
import { checkoutBirthKey, recordCheckoutBirth, releaseCleanTransient } from './worktree-retention.js';
import {editProjectFile,type ProjectEdit} from './supervisor-edit.js';
import { isWorkspaceFilePath } from '@orchestrator/core';
import { openSingleFile } from './single-file.js';
import { assertRunId, isMissing, ownedPath } from './project-files.js';


const execFileAsync = promisify(execFile);

/** 采集 diff 的输出上限。超大改动宁可在这里截断，也不要把进程缓冲区撑爆。 */
const CAPTURE_MAX_BUFFER = 8 * 1024 * 1024;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const RETRY_EVIDENCE_MAX_FILES = 128;

/**
 * Repository-level Git object writes must not interleave.
 *
 * Every node worktree shares one object store, so two concurrent
 * `merge-tree --write-tree` (or `commit-tree` / `commit`) runs can race on the
 * same loose object.  The winner creates it read-only, and on Windows the
 * loser then fails with "unable to write file .git/objects/…: Permission
 * denied" instead of skipping an object that already exists — which surfaced
 * as a whole node failing during workspace preparation.  Serializing these
 * writes keeps that race out of the picture; they are short, and correctness
 * matters more than the small amount of parallelism they would buy.
 */
let repoWriteChain: Promise<unknown> = Promise.resolve();
function serializeRepoWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = repoWriteChain.then(task, task);
  repoWriteChain = result.then(() => undefined, () => undefined);
  return result;
}

export type FailedAttemptCleanup =
  | { status: 'cleaned'; removed: string[] }
  | { status: 'clean'; removed: [] }
  | { status: 'conflict' | 'unavailable'; reason: string; removed?: string[] };

function relativePath(value: string): string | undefined {
  const path = value.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) return;
  return path;
}

/**
 * 证据核验的路径规则与 ZIP 打包无关。
 *
 * 只拒绝逃出节点工作区、绝对路径和通配符；普通仓库文件（包括 .npmrc、
 * .env.example 这类 dotfile）必须可以核验。
 */
function retryEvidencePathError(path: string): string | undefined {
  if (typeof path !== 'string' || path.length === 0) return '声明产物路径为空。';
  if (path.includes('\0')) return `声明产物路径包含非法字符：${path}`;
  if (/[*?[\]{}]/.test(path)) return `声明产物路径含通配符，无法确定具体文件：${path}`;
  if (path.includes('\\') || path.startsWith('/') || /^[a-zA-Z]:/.test(path))
    return `声明产物路径必须是节点工作区内的相对路径：${path}`;
  if (path.split('/').some(part => part === '' || part === '.' || part === '..'))
    return `声明产物路径包含空路径段或越界段：${path}`;
  return undefined;
}

/**
 * 集成工作区在 `<worktreeRoot>/<runId>/` 下占用的目录名，与节点目录同级。
 *
 * 取一个不可能与节点 id 撞车的名字：它在同一个父目录里与所有节点 worktree
 * 并列，用 `integration` 之类的名字迟早会和一个真实的节点 id 重叠。
 */
const INTEGRATION_DIR = '_integration';
const packageCaches=['node_modules','.pnpm-store','.npm','__pycache__','.venv'];
const cachePathspecs=packageCaches.map(name=>':(icase,glob)**/'+name+'/**');
const cacheExcludePathspecs=packageCaches.map(name=>':(exclude,icase,glob)**/'+name+'/**');

/**
 * Turn a node's authorized paths (write scope and/or declared deliverables)
 * into Git pathspecs.  Keep the same component-boundary semantics as `publish`:
 * a trailing `/` means descendants, `*` patterns stay globs, and plain names
 * match literally so `server/` never matches `server-old/`.
 */
function scopePathspecs(paths: readonly string[]): string[] {
  return paths
    .map(raw => raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''))
    .filter(path => path && !path.startsWith('/') && !path.startsWith('!') && !path.split('/').includes('..'))
    .flatMap(path => {
      if (path.endsWith('/')) {
        const directory = path.replace(/\/+$/, '');
        return directory ? [':(top,glob)' + directory + '/**'] : [];
      }
      return /[*?\[]/.test(path) ? [':(top,glob)' + path] : [':(top,literal)' + path];
    });
}

/**
 * 一次 git 调用的结构化结果。
 *
 * merge 路径上不能靠抛异常：一次合并里有多条 git 命令，某一条失败到底是
 * 「冲突」「分支不存在」还是「没有提交身份」，只有把这些信息留住才能
 * 给出可执行的结论。所以统一收敛成这个形状，失败也是返回值。
 */
interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number;
}

/**
 * 目标目录是不是一个可用的 git 工作树。
 *
 * 为什么要单独问一句：`git worktree add` 在非 git 目录里会失败，但那是一句
 * 混合着用法提示的 git 报错，用户看到的是「这个 Agent 跑挂了」，而真实原因
 * 是「你选的目录不是仓库」。校验必须发生在建运行之前，并且能翻译成人话。
 *
 * 判据是 `--is-inside-work-tree` 而不是「有没有 .git 目录」：前者由 git 自己
 * 回答（子目录、worktree、软链接都算对），后者会在 submodule、worktree 里的
 * `.git` 文件、以及任意子目录上给出错误结论。裸仓库同样返回 false——它没有
 * 可交付的工作区。
 */
export async function isGitWorkTree(dir: string): Promise<boolean> {
  const result = await new Promise<GitResult>((resolvePromise) => {
    execFile(
      'git',
      ['rev-parse', '--is-inside-work-tree'],
      { cwd: dir, windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => {
        resolvePromise({
          ok: error === null,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
        });
      },
    );
  });
  return result.ok && result.stdout.trim() === 'true';
}

/**
 * 每个实现节点独占一个 git worktree 与一条分支。
 *
 * 文件系统级隔离是并行安全的最终保障——调度器的文件范围检查只是静态近似，
 * 真正让两个 Agent 不会互相踩的是各写各的目录。
 *
 * 「仓库在哪」与「worktree 落在哪」是两个独立的位置，构造函数逼调用方把它们
 * 分开传：仓库根是用户选的目标目录（他要求成果出现的地方），而 worktree 必须
 * 落在编排器自己的 data 目录下——写进用户仓库的 `.worktrees/` 等于往他的
 * 工程里塞一堆还要他自己清理的垃圾，`git status` 也会被污染。
 */
export class GitWorktreeWorkspace implements WorkspacePort {
  // A retry checks out its pinned base, not the mutable project directory.
  // Apply only the exact edits of a committed rescue, once, before execution.
  private readonly repairs=new Map<string,{edits:ProjectEdit[]; current:()=>boolean}>();
  /** Reuse publication's Git path semantics, including directory and glob scopes.
   * Never copy other project edits into an isolated attempt. */
  async scopedRepairs(edits: ProjectEdit[], paths: readonly string[]): Promise<ProjectEdit[]> {
    const specs = scopePathspecs(paths);
    if (!specs.length || !edits.length) return [];
    const files = await this.gitRun(
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...specs],
      this.repoRoot,
    );
    if (!files.ok) throw new Error('无法核对重跑节点的修复范围。');
    const allowed = new Set(files.stdout.split('\0').filter(Boolean));
    return edits.filter(edit => allowed.has(edit.path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')));
  }

  queueRepair(runId:string,nodeId:string,edits:ProjectEdit[],current:()=>boolean) {
    const key=JSON.stringify([runId,nodeId]);
    const repair={edits,current};
    this.repairs.set(key,repair);
    return ()=>{if(this.repairs.get(key)===repair)this.repairs.delete(key);};
  }
  private readonly transientBirths = new Map<string,string>();
  constructor(
    private readonly repoRoot: string,
    private readonly worktreeRoot: string,
  ) {}

  async removeRun(runId: string): Promise<void> {
    assertRunId(runId);
    const directory = await ownedPath(this.worktreeRoot, runId);
    const listed = await this.gitValue(['worktree', 'list', '--porcelain']);
    const worktrees = listed.trim().split(/\r?\n\r?\n/).map((record) => ({
      path: record.split(/\r?\n/)[0]?.slice('worktree '.length),
      branch: record.match(/^branch (.+)$/m)?.[1]?.trim(),
    }));
    const names = await readdir(directory).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const owned = new Set(await Promise.all(names.map(async (name) => resolve(await ownedPath(this.worktreeRoot, runId, name)))));
    const checkedOutElsewhere = new Set<string>();
    for (const entry of worktrees) {
      if (entry.path && owned.has(resolve(entry.path))) {
        await this.gitValue(['worktree', 'remove', '--force', entry.path]);
      } else if (entry.branch) {
        checkedOutElsewhere.add(entry.branch);
      }
    }
    const integration = `refs/heads/run/${runId}`;
    const nodePrefix = `refs/heads/node/${runId}/`;
    const parents = ['node-base', 'published', 'run-base', 'integration'].map(
      (kind) => `refs/orchestrator/${kind}/${runId}`,
    );
    const references = (await this.gitValue([
      'for-each-ref', '--format=%(refname)', integration, nodePrefix, ...parents,
    ])).split(/\r?\n/).filter(Boolean);
    for (const ref of references) {
      if (checkedOutElsewhere.has(ref)) continue;
      if (ref === integration || ref.startsWith(nodePrefix)) {
        const baseline = ref === integration
          ? `refs/orchestrator/integration/${runId}/commit`
          : this.publishedRef(runId, ref.slice(nodePrefix.length));
        const recorded = await this.commitAt(baseline);
        const current = await this.commitAt(ref);
        if (current && (!recorded || current === recorded)) {
          // Compare the old SHA so an intervening change never gets removed.
          await this.gitValue(['update-ref', '-d', ref, current]);
        }
      }
    }
    for (const ref of references) {
      if (parents.some((parent) => ref === parent || ref.startsWith(parent + '/'))) {
        await this.gitValue(['update-ref', '-d', ref]);
      }
    }
    await rm(directory, { recursive: true, force: true });
  }

  private branchOf(runId: string, nodeId: string): string {
    return `node/${runId}/${nodeId}`;
  }

  private dirOf(runId: string, nodeId: string): string {
    return resolve(this.worktreeRoot, runId, nodeId);
  }

  private async git(args: string[]): Promise<void> {
    await execFileAsync('git', args, {
      cwd: this.repoRoot,
      windowsHide: true,
      timeout: 120_000,
    });
  }

  /** 带结果返回的 git 调用。所有失败都留在返回值里，不抛。 */
  private async gitRun(
    args: string[],
    cwd: string,
    timeout = 120_000,
    env?: NodeJS.ProcessEnv,
  ): Promise<GitResult> {
    try {
      const { stdout, stderr } = await execFileAsync('git', [
        '-c', 'user.name=Workflow Orchestrator', '-c', 'user.email=orchestrator@localhost',
        ...args,
      ], {
        cwd,
        windowsHide: true,
        timeout,
        maxBuffer: CAPTURE_MAX_BUFFER,
        ...(env ? { env: { ...process.env, ...env } } : {}),
      });
      return { ok: true, stdout, stderr };
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; message?: string; code?: number };
      return {
        ok: false,
        stdout: failure.stdout ?? '',
        stderr: failure.stderr ?? failure.message ?? '',
        exitCode: typeof failure.code === 'number' ? failure.code : undefined,
      };
    }
  }

  /**
   * 把 base 与 upstream 的改动汇成一棵树，返回树对象 id。
   *
   * `git merge-tree --write-tree` 是最省事的做法，但它要求 **Git 2.38+**，
   * 而机器上的 git 可能更老（实测 2.28 会把 `--write-tree` 当成 revision 解析，
   * 报 `unknown rev --write-tree`，整个节点直接「工作区准备失败」）。
   *
   * 老版本降级到三路 `read-tree`：这是 `git merge` 内部干的事，plumbing 层
   * 早就有，不需要任何新特性。代价是要自己管一个临时索引文件。
   */
  private async mergedTree(base: string, upstream: string): Promise<string> {
    const modern = await this.gitRun(
      ['merge-tree', '--write-tree', base, upstream],
      this.repoRoot,
    );
    if (modern.ok) {
      return modern.stdout.trim();
    }
    if (modern.exitCode === 1) {
      const paths = modern.stdout.split(/\r?\n/).flatMap(line => {
        const match = /^\d{6} [a-f0-9]+ [123]\t(.+)$/.exec(line);
        return match ? [match[1]!] : [];
      });
      throw new Error(paths.length
        ? 'Git 合并冲突文件：' + [...new Set(paths)].join('、')
        : modern.stdout.trim() || modern.stderr.trim() || 'Git 合并冲突');
    }
    if (modern.exitCode !== 129 && !/unknown (?:option|rev)/i.test(modern.stderr)) {
      throw new Error(modern.stderr.trim() || 'git merge-tree 失败');
    }

    // 两边的共同祖先：`read-tree -m` 的第一个参数是合并基，不是任意基线
    const ancestor = await this.gitValue(['merge-base', base, upstream], this.repoRoot);
    const indexFile = resolve(
      this.worktreeRoot,
      `.merge-index-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    );
    await mkdir(this.worktreeRoot, { recursive: true });
    const env = { GIT_INDEX_FILE: indexFile };

    try {
      const read = await this.gitRun(
        ['read-tree', '-m', '--aggressive', ancestor, base, upstream],
        this.repoRoot,
        120_000,
        env,
      );
      if (!read.ok) {
        // 真冲突：交给上层去记合并冲突，别在这里吞掉
        throw new Error(
          `汇集上游产物时发生冲突：${read.stderr.trim() || read.stdout.trim() || 'read-tree 失败'}`,
        );
      }
      const unmerged = await this.gitRun(['ls-files', '--unmerged', '-z'], this.repoRoot, 120_000, env);
      if (!unmerged.ok) {
        throw new Error(unmerged.stderr.trim() || '读取未合并文件失败');
      }
      if (unmerged.stdout) {
        const entries = unmerged.stdout.split('\0').filter(Boolean).map(entry => {
          const match = /^(\d+) ([0-9a-f]+) (\d+)\t(.+)$/.exec(entry);
          return match ? { mode: match[1]!, oid: match[2]!, stage: Number(match[3]), path: match[4]! } : undefined;
        }).filter((entry): entry is {mode:string;oid:string;stage:number;path:string} => Boolean(entry));
        const paths = [...new Set(entries.map(entry => entry.path))];
        const documentationOnly = paths.length > 0 && paths.every(path => path.startsWith('docs/decisions/'));
        if (!documentationOnly) {
          throw new Error('Git 合并冲突文件：' + paths.join('、'));
        }
        for (const path of paths) {
          const upstream = entries.find(entry => entry.path === path && entry.stage === 3);
          if (!upstream) throw new Error('Git 合并冲突文件：' + paths.join('、'));
          const resolved = await this.gitRun(
            ['update-index', '--add', '--cacheinfo', `${upstream.mode},${upstream.oid},${path}`],
            this.repoRoot,
            120_000,
            env,
          );
          if (!resolved.ok) throw new Error(resolved.stderr.trim() || '无法写入文档冲突解决结果');
        }
      }
      const written = await this.gitRun(['write-tree'], this.repoRoot, 120_000, env);
      if (!written.ok) {
        throw new Error(
          `写出合并后的树失败：${written.stderr.trim() || 'write-tree 失败'}`,
        );
      }
      return written.stdout.trim();
    } finally {
      await rm(indexFile, { force: true }).catch(() => {});
    }
  }

  private integrationDirOf(runId: string): string {
    return resolve(this.worktreeRoot, runId, INTEGRATION_DIR);
  }

  private baseRef(runId: string, nodeId?: string): string {
    return nodeId
      ? `refs/orchestrator/node-base/${runId}/${nodeId}`
      : `refs/orchestrator/run-base/${runId}`;
  }

  private publishedRef(runId: string, nodeId: string): string {
    return `refs/orchestrator/published/${runId}/${nodeId}/commit`;
  }

  private async commitAt(ref: string): Promise<string | undefined> {
    const result = await this.gitRun(['rev-parse', '--verify', '--quiet', ref], this.repoRoot);
    return result.ok ? result.stdout.trim() : undefined;
  }

  private async gitValue(args: string[], cwd = this.repoRoot): Promise<string> {
    const result = await this.gitRun(args, cwd);
    if (!result.ok) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || `git ${args[0]} 失败`);
    }
    return result.stdout.trim();
  }

  /** Read-only identity and ancestry proof for acknowledging a frozen delivery.
   * Deliberately uses refs, not HEAD or mutable worktree files, and never creates,
   * updates, cleans or reopens any checkout. */
  async assertFrozenDelivery(runId:string, commit:string, published:readonly {nodeId:string;commit:string}[],
    reviews:readonly {nodeId:string;head:string;inputs:readonly {nodeId:string;commit:string}[]}[]):Promise<void>{
    const slot=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/,oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if(!slot.test(runId)||!oid.test(commit)||await this.commitAt('refs/orchestrator/integration/'+runId+'/commit')!==commit)
      throw Error('集成交付提交已变化');
    const ancestor=async(a:string,b:string)=>(await this.gitRun(['merge-base','--is-ancestor',a,b],this.repoRoot)).ok;
    const valid=async(i:{nodeId:string;commit:string})=>slot.test(i.nodeId)&&oid.test(i.commit)&&
      await this.commitAt(this.publishedRef(runId,i.nodeId))===i.commit;
    for(const i of published)if(!await valid(i)||!await ancestor(i.commit,commit))throw Error('上游已发布版本变化');
    for(const r of reviews){
      if(!slot.test(r.nodeId)||!oid.test(r.head)||await this.commitAt(this.baseRef(runId,r.nodeId))!==r.head||
        !await ancestor(r.head,commit)||!r.inputs.length)throw Error('有效审查提交与集成交付不一致');
      for(const i of r.inputs)if(!await valid(i)||!await ancestor(i.commit,r.head))throw Error('审查输入已变化');
    }
  }

  /** Pin only the new run's baseline. Never checkout or mutate the user's HEAD or parent branch. */
  async pinIterationBase(runId: string, parentId: string, expectedCommit?: string): Promise<string> {
    for (const id of [runId, parentId]) if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) throw new Error('无效运行编号');
    if (runId === parentId) throw new Error('不能覆盖原运行');
    const commit = await this.commitAt('refs/orchestrator/integration/' + parentId + '/commit');
    if (!commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('找不到上一版已集成的 Git 提交，未创建迭代。');
    if (expectedCommit && commit !== expectedCommit) throw new Error('Git 集成基线已变化，请重新核对后再创建迭代。');
    await this.gitValue(['update-ref', this.baseRef(runId), commit, '']);
    return commit;
  }

  private async runBase(runId: string): Promise<string> {
    const ref = this.baseRef(runId);
    const existing = await this.commitAt(ref);
    if (existing) {
      return existing;
    }
    const head = await this.gitValue(['rev-parse', 'HEAD']);
    // 空旧值表示只能创建。并行节点会使用最先成功登记的基线。
    const created = await this.gitRun(['update-ref', ref, head, ''], this.repoRoot);
    if (created.ok) {
      return head;
    }
    const registered = await this.commitAt(ref);
    if (!registered) {
      throw new Error(created.stderr.trim() || '无法登记运行的 Git 基线');
    }
    return registered;
  }

  private async inputCommit(runId: string, nodeId: string, expected?: Readonly<Record<string, string>>): Promise<string> {
    const pinned = expected && Object.hasOwn(expected, nodeId) ? expected[nodeId] : undefined;
    if (!pinned) return this.nodeCommit(runId, nodeId);
    const published = await this.commitAt(this.publishedRef(runId, nodeId));
    if (published !== pinned) {
      throw new Error(`节点 ${nodeId} 的已发布提交与流程记录不一致，请重新执行并核对该节点。`);
    }
    return pinned;
  }

  async cleanPublishedBranch(runId:string,nodes:{id:string;commit:string|undefined}[]):Promise<boolean>{
    try{
      for(const {id,commit} of nodes){
        const dir=this.dirOf(runId,id);
        const published=await this.commitAt(this.publishedRef(runId,id));
        if(commit && published!==commit)return false;
        if(!existsSync(dir)){
          if(published || await this.commitAt('refs/heads/'+this.branchOf(runId,id)))return false;
          continue;
        }
        const expected=published ?? await this.commitAt(this.baseRef(runId,id));
        if(!expected || await this.gitValue(['symbolic-ref','--short','HEAD'],dir)!==this.branchOf(runId,id) ||
           await this.gitValue(['rev-parse','HEAD'],dir)!==expected || await this.gitValue(['status','--porcelain'],dir))return false;
      }
      return true;
    }catch{return false;}
  }

  private async dependencyBase(runId: string, upstreamIds: string[], expected?: Readonly<Record<string, string>>): Promise<string> {
    let base = await this.runBase(runId);
    const included: string[] = [];
    for (const id of upstreamIds) {
      const upstream = await this.inputCommit(runId, id, expected);
      if ((await this.gitRun(['merge-base', '--is-ancestor', upstream, base], this.repoRoot)).ok) {
        continue;
      }
      if ((await this.gitRun(['merge-base', '--is-ancestor', base, upstream], this.repoRoot)).ok) {
        base = upstream;
        included.push(id);
        continue;
      }
      let tree: string;
      try {
        tree = await this.mergedTree(base, upstream);
      } catch (error) {
        const source = included.length ? included.join('、') : '运行基线';
        throw new Error('无法将上游节点「' + id + '」与「' + source + '」汇合：' + errorText(error));
      }
      base = await this.gitValue([
        'commit-tree', tree, '-p', base, '-p', upstream, '-m', `汇集节点 ${id} 的上游产物`,
      ]);
      included.push(id);
    }
    return base;
  }

  async prepare(runId: string, nodeId: string, upstreamIds?: string[], expected?: Readonly<Record<string, string>>): Promise<string> {
    return serializeRepoWrite(() => this.prepareUnlocked(runId, nodeId, upstreamIds, expected));
  }

  /** A review is evidence about the immutable upstream tree, never a reviewer patch. */
  /** Read-only pin: every approved version must be an ancestor of the clean review checkout,
   * not merely a string supplied by a report. No checkout/import/cleanup is performed. */
  async externalRepairCheckout(runId:string,nodeId:string,commit:string):Promise<string>{
    const dir=await ownedPath(this.worktreeRoot,runId,nodeId); const ref=await this.commitAt(this.publishedRef(runId,nodeId));
    if(ref!==commit || await this.gitValue(['symbolic-ref','HEAD'],dir)!=='refs/heads/'+this.branchOf(runId,nodeId) ||
      await this.gitValue(['rev-parse','HEAD'],dir)!==commit || await this.gitValue(['--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain','--untracked-files=normal'],dir))throw new Error('原节点或其已发布版本不一致');
    return dir;
  }
  /** Preserve previously published ancestry when repairing several producers. Native rebase would
   * make unchanged downstream implementations appear to introduce the same files a second time. */
  async prepareExternalImplementation(runId:string,nodeId:string,prior:string,inputs:readonly {nodeId:string;commit:string}[]):Promise<string>{
    return serializeRepoWrite(async()=>{
      const dir=await this.externalRepairCheckout(runId,nodeId,prior), ref=this.baseRef(runId,nodeId), previous=await this.commitAt(ref);
      if(!previous)throw Error('原生产者基线缺失；不重写历史');
      const base=await this.dependencyBase(runId,inputs.map(i=>i.nodeId),Object.fromEntries(inputs.map(i=>[i.nodeId,i.commit])));
      if(!(await this.gitRun(['merge-base','--is-ancestor',previous,prior],dir)).ok)throw Error('原发布与其基线已分叉');
      const contains=async(a:string,b:string)=>(await this.gitRun(['merge-base','--is-ancestor',a,b],dir)).ok;
      if(!(await contains(base,prior))){
        let next:string;
        if(await contains(prior,base))next=base;
        else {const tree=await this.mergedTree(prior,base);
          next=await this.gitValue(['commit-tree',tree,'-p',prior,'-p',base,'-m','汇合集合修订依赖，保留原发布历史：'+nodeId]);}
        // Only exact old publication, clean branch, and a true fast-forward are eligible.
        await this.externalRepairCheckout(runId,nodeId,prior);await this.gitValue(['merge','--ff-only',next],dir);
        if(!await contains(prior,next)||!await contains(base,next))throw Error('新输入不含原发布或依赖');
      }
      if(previous!==base)await this.gitValue(['update-ref',ref,base,previous]);
      return dir;
    });
  }
  /** Build a pinned multi-parent review snapshot from the previously reviewed tree + actual
   * published blobs. An old Git merge-base can classify identical prior copies as unrelated
   * additions; never "choose theirs". Reject unless old producer, old aggregate, manifest
   * digests, currently published refs and the exact resulting path set all agree. */
  async assembleExternalReview(runId:string,nodeId:string,old:string,oldInputs:readonly {nodeId:string;commit:string}[],inputs:readonly {nodeId:string;commit:string}[],targets:readonly {id:string;priorCommit:string;files:readonly {path:string;beforeSha256:string|null;sha256:string}[]}[]):Promise<string>{
    return serializeRepoWrite(async()=>{
      await this.assertReviewInput(runId,nodeId); const dir=await ownedPath(this.worktreeRoot,runId,nodeId);
      const baseRef=this.baseRef(runId,nodeId),head=await this.gitValue(['rev-parse','HEAD'],dir);
      const ancestor=async(a:string,b:string)=>(await this.gitRun(['merge-base','--is-ancestor',a,b],dir)).ok;
      const active=new Map(inputs.map(s=>[s.nodeId,s.commit])),prior=new Map(oldInputs.map(s=>[s.nodeId,s.commit]));
      if(active.size!==prior.size||!oldInputs.length)throw Error('外部修订输入集合不一致');
      for(const s of inputs){const before=prior.get(s.nodeId),t=targets.find(t=>t.id===s.nodeId);
        if(!before||await this.commitAt(this.publishedRef(runId,s.nodeId))!==s.commit||!await ancestor(before,old)||
          (t?(before!==t.priorCommit||before===s.commit||!await ancestor(before,s.commit)):before!==s.commit))throw Error('旧收据或新发布祖先不一致');}
      const blob=async(c:string,p:string)=>{const o=await this.gitRun(['ls-tree','-z',c,'--',p],dir);if(!o.ok)throw Error('文件项无法核对');
        if(!o.stdout)return null;const hit=/^(100644|100755) blob ([a-f0-9]{40,64})\t([^\0]+)\0$/.exec(o.stdout);
        if(!hit || hit[3]!==p)throw Error('需要唯一的普通文件：'+p);return {mode:hit[1]!,id:hit[2]!};};
      const sha=async(id:string)=>{const size=Number(await this.gitValue(['cat-file','-s',id],dir));if(!Number.isSafeInteger(size)||size<0||size>1024*1024)throw Error('文件体积不符');
        const c=await this.gitRun(['cat-file','blob',id],dir);if(!c.ok||Buffer.byteLength(c.stdout)!==size||c.stdout.includes('\0'))throw Error('源文件不可核实');
        return createHash('sha256').update(c.stdout.replace(/\r\n/g,'\n')).digest('hex');};
      const parents=[old,...targets.map(t=>active.get(t.id)!)],entries:{path:string;mode:string;id:string}[]=[];
      for(const t of targets)for(const f of t.files){const a=await blob(t.priorCommit,f.path),o=await blob(old,f.path),after=await blob(active.get(t.id)!,f.path);
        if(!after || a?.id!==o?.id || a?.mode!==o?.mode || (a && a.mode!==after.mode) ||
          (o?await sha(o.id):null)!==f.beforeSha256 || await sha(after.id)!==f.sha256)throw Error('真实来源或旧聚合有内容冲突：'+f.path);
        entries.push({path:f.path,...after});}
      const verify=async(c:string)=>{const changed=await this.gitRun(['diff','--name-only','-z',old,c],dir);const changedNames=changed.stdout.split('\0').filter(Boolean).sort();
        if(!changed.ok||JSON.stringify(changedNames)!==JSON.stringify(entries.map(e=>e.path).sort()))throw Error('汇合改动超出或遗漏声明文件');
        for(const e of entries){const n=await blob(c,e.path);if(n?.id!==e.id||n?.mode!==e.mode)throw Error('汇合文件与发布不符');}
        if((await this.gitValue(['show','-s','--format=%P',c],dir))!==parents.join(' '))throw Error('外部修订汇合父提交不符');};
      if(head!==old){await verify(head);return head;} // idempotent only for an identical native graph, never trust a foreign HEAD
      const ix=resolve(this.worktreeRoot,'.external-review-index-'+randomUUID());
      const git=async(args:string[])=>{const res=await this.gitRun(args,dir,120000,{GIT_INDEX_FILE:ix});if(!res.ok)throw Error('隔离汇合索引失败');return res.stdout.trim();};
      try{await git(['read-tree',old]);for(const e of entries)await git(['update-index','--add','--cacheinfo',e.mode+','+e.id+','+e.path]);
        const tree=await git(['write-tree']),c=await this.gitValue(['commit-tree',tree,...parents.flatMap(p=>['-p',p]),'-m','汇合已核实的外部返工产物：'+nodeId],dir);
        await verify(c);await this.assertReviewInput(runId,nodeId);if(await this.gitValue(['rev-parse','HEAD'],dir)!==old)throw Error('审查工作区已变更');
        await this.gitValue(['merge','--ff-only',c],dir);await this.gitValue(['update-ref',baseRef,c,old],dir);return c;
      }finally{await unlink(ix).catch(()=>{});}
    });
  }
  async externalReviewHead(runId:string,nodeId:string,inputs:readonly {nodeId:string;commit:string}[]):Promise<string> {
    await this.assertReviewInput(runId,nodeId);
    const dir=await ownedPath(this.worktreeRoot,runId,nodeId);
    const head=await this.gitValue(['rev-parse','HEAD'],dir);
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head) || !inputs.length)throw new Error('无法核对审查提交');
    for(const i of inputs) {
      if(await this.commitAt(this.publishedRef(runId,i.nodeId))!==i.commit ||
         !(await this.gitRun(['merge-base','--is-ancestor',i.commit,head],dir)).ok)throw new Error('上游已发布版本或审查输入发生变化');
    }
    return head;
  }
  async assertReviewInput(runId: string, nodeId: string): Promise<void> {
    const dir = await ownedPath(this.worktreeRoot, runId, nodeId);
    const expected = await this.commitAt(this.baseRef(runId, nodeId));
    const branch = 'refs/heads/' + this.branchOf(runId, nodeId);
    if (!expected || await this.gitValue(['symbolic-ref', 'HEAD'], dir) !== branch ||
        await this.gitValue(['rev-parse', 'HEAD^{tree}'], dir) !== await this.gitValue(['rev-parse', expected + '^{tree}']) ||
        await this.gitValue(['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=normal'], dir)) {
      throw new Error('审查工作区已偏离上游版本');
    }
  }

  private async prepareUnlocked(runId: string, nodeId: string, upstreamIds?: string[], expected?: Readonly<Record<string, string>>): Promise<string> {
    const dir = await ownedPath(this.worktreeRoot, runId, nodeId);
    const branch = this.branchOf(runId, nodeId);
    const base = upstreamIds ? await this.dependencyBase(runId, upstreamIds, expected) : 'HEAD';
    const ref = this.baseRef(runId, nodeId);
    const previous = upstreamIds ? await this.commitAt(ref) : undefined;

    if (!existsSync(dir)) {
      await mkdir(dirname(dir), { recursive: true });
      const branchExists = await this.commitAt(`refs/heads/${branch}`);
      await this.git(branchExists
        ? ['worktree', 'add', dir, branch]
        : ['worktree', 'add', '-b', branch, dir, base]);
      const birth=await checkoutBirthKey(dir).catch(()=>undefined);
      if(birth && !branchExists){
        const tip=base==='HEAD'?await this.gitValue(['rev-parse','HEAD'],dir):base;
        this.transientBirths.set(dir,birth+':'+tip);
      }
      if (upstreamIds) await recordCheckoutBirth(this.repoRoot,this.worktreeRoot,runId,nodeId);
    }

    if (upstreamIds && previous !== base) {
      // Older releases discarded node-base but kept the branch. Only move a clean
      // worktree forward when ancestry proves it is safe; never guess a rebase point.
      if (!previous && !(await this.gitRun(['merge-base', '--is-ancestor', base, 'HEAD'], dir)).ok) {
        const forward = await this.gitRun(['merge-base', '--is-ancestor', 'HEAD', base], dir);
        if (!forward.ok || await this.gitValue(['status', '--porcelain'], dir)) {
          throw new Error('旧节点缺少基线，且存在分叉或未提交改动；已保留现场，请人工核对。');
        }
        await this.gitValue(['merge', '--ff-only', base], dir);
      }
      const oldTree = previous && await this.commitAt(`${previous}^{tree}`);
      const newTree = await this.commitAt(`${base}^{tree}`);
      if (previous && oldTree !== newTree) {
        if (await this.gitValue(['status', '--porcelain'], dir)) {
          throw new Error('上游产物已更新，请先保存当前节点工作区中的未提交改动');
        }
        const rebased = await this.gitRun(['rebase', '--onto', base, previous], dir);
        if (!rebased.ok) {
          await this.gitRun(['rebase', '--abort'], dir);
          throw new Error(`无法接入更新后的上游产物：${rebased.stderr.trim() || rebased.stdout.trim()}`);
        }
      }
      if (!previous || oldTree !== newTree) {
        await this.gitValue(['update-ref', ref, base]);
      }
    }
    const key=JSON.stringify([runId,nodeId]);
    const repair=this.repairs.get(key);
    if(upstreamIds && repair && repair.current()){
      this.repairs.delete(key);
      for(const edit of repair.edits)await editProjectFile(dir,edit,repair.current);
    }
    return dir;
  }

  /**
   * Inspect only the declared outputs; never prepare, stage or publish on a read.
   *
   * 证据核验不是 ZIP 打包：`.npmrc`、`.env.example` 这类仓库文件同样要能核验，
   * 所以这里不用 archiveSafePath 的黑名单，只拒绝逃出工作区、绝对路径、
   * 通配符，以及目录 / 符号链接 / 硬链接 / worktree 归属冲突。
   */
  async retryEvidence(runId:string,nodeId:string,paths:string[],writeScope:readonly string[] = [], recoveryFiles?:ReadonlySet<string>) {
    const conflict = (reason:string) => ({status:'conflict' as const, reason});
    const unavailable = (reason:string) => ({status:'unavailable' as const, reason});
    if (!paths.length) return unavailable('节点没有声明产物可核验。');
    if (paths.length>RETRY_EVIDENCE_MAX_FILES)
      return unavailable(`声明产物共 ${paths.length} 个，超过最多核验 ${RETRY_EVIDENCE_MAX_FILES} 个文件的上限。`);
    for (const path of paths) {
      const invalid = retryEvidencePathError(path);
      if (invalid) return unavailable(invalid);
    }
    let dir: string;
    let canonical: string;
    let record: string[];
    try {
      dir = await ownedPath(this.worktreeRoot, runId, nodeId);
      const git = async (cwd:string,...args:string[]) => (await execFileAsync('git',
        ['--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false',...args],
        {cwd,timeout:5000,windowsHide:true,maxBuffer:1024*1024,encoding:'utf8'})).stdout;
      canonical = await realpath(dir);
      const branch = 'refs/heads/'+this.branchOf(runId,nodeId);
      const records = (await git(this.repoRoot,'-c','core.quotepath=false','worktree','list','--porcelain')).split(/\r?\n\r?\n/);
      const found = records.map(item=>item.split(/\r?\n/)).find(lines=>lines.includes('branch '+branch));
      if (!found) return conflict('节点工作区不在当前仓库的 worktree 列表中，无法确认归属。');
      record = found;
      if (relative(canonical, await realpath(record[0]!.slice('worktree '.length))) ||
          !(await lstat(resolve(dir,'.git'))).isFile())
        return conflict('节点目录与登记的 worktree 路径或 .git 文件不一致，请人工核对。');
      const identity = (await git(dir,'rev-parse','--git-common-dir','--symbolic-full-name','HEAD')).trim().split(/\r?\n/);
      if (identity[1]!==branch || relative(await realpath(resolve(dir,identity[0]!)),await realpath(resolve(this.repoRoot,
        (await git(this.repoRoot,'rev-parse','--git-common-dir')).trim()))))
        return conflict('节点目录的分支或公共 Git 目录与登记的 worktree 不一致。');
    } catch (error) {
      return conflict('无法确认节点工作区归属：'+errorText(error));
    }
    const git = async (cwd:string,...args:string[]) => (await execFileAsync('git',
      ['--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false',...args],
      {cwd,timeout:5000,windowsHide:true,maxBuffer:1024*1024,encoding:'utf8'})).stdout;
    // Unlike `git` above, these calls intentionally use Git's magic pathspecs
    // (exclude cache directories, restrict to the node's authorized scope).
    const gitPaths = async (cwd:string,...args:string[]) => (await execFileAsync('git',
      ['--no-optional-locks','-c','core.fsmonitor=false',...args],
      {cwd,timeout:5000,windowsHide:true,maxBuffer:1024*1024,encoding:'utf8'})).stdout;
    try {
      const hash=createHash('sha256').update(JSON.stringify([canonical,record,paths]));
      let remaining=32*1024*1024;
      for (const path of paths) {
        let entry=dir;
        const parts=path.split('/');
        for (const [index,part] of parts.entries()) {
          entry=resolve(entry,part);
          const rel=relative(dir,entry);
          if (!rel || rel.startsWith('..') || isAbsolute(rel)) return unavailable(`声明产物路径越出节点工作区：${path}`);
          let info;
          try { info=await lstat(entry); }
          catch (error) {
            if (isMissing(error)) { hash.update('missing;'); break; }
            return unavailable(`无法读取声明产物「${path}」：${errorText(error)}`);
          }
          if (info.isSymbolicLink()) return conflict(`声明产物路径包含符号链接：${path}`);
          if (index<parts.length-1) {
            if (!info.isDirectory()) return conflict(`声明产物路径的父级不是目录：${path}`);
            continue;
          }
          if (!info.isFile()) return conflict(`声明产物不是普通文件：${path}`);
          if (info.nlink!==1) return conflict(`声明产物存在多个硬链接，拒绝核验：${path}`);
          remaining-=info.size;
          if (remaining<0) return unavailable('声明产物合计超过 32 MiB 的核验上限。');
          const file=await open(entry,'r');
          try {
            const stat=await file.stat();
            if (stat.ino!==info.ino || stat.dev!==info.dev || stat.size!==info.size)
              return conflict(`声明产物在核验期间发生变化：${path}`);
            hash.update(String(info.size)+':');
            if(info.size) for await(const chunk of file.createReadStream({autoClose:false,end:info.size-1})) hash.update(chunk);
          } finally { await file.close(); }
        }
      }
      // A failed CLI can leave a declared build output under an ignored directory.
      // Traditional + all reports each file, not just the ignored parent.
      // Inspect the whole worktree (excluding dependency caches, which are not
      // source even when the repository itself has no .gitignore), then compare
      // every change against the node's authorized paths.  Declared deliverables
      // are validated above; helper files inside the write scope are allowed to
      // remain for the retry, while anything outside the scope is still refused.
      const status=await gitPaths(dir,'status','--porcelain=v1','-z','--no-renames',
        '--untracked-files=all','--ignore-submodules=all','--',...cacheExcludePathspecs);
      const changes=status.split('\0').filter(Boolean);
      const conflicts=changes.filter(line=>/^(?:AA|DD|.U|U.)/.test(line)).map(line=>line.slice(3));
      if(conflicts.length)
        return conflict('节点工作区存在未解决的 Git 合并冲突：'+conflicts.slice(0,8).join('、')+
          (conflicts.length>8?` 等共 ${conflicts.length} 项`:''));
      const allowed=scopePathspecs([...paths,...writeScope]);
      const inScope=allowed.length
        ? new Set((await gitPaths(dir,'status','--porcelain=v1','-z','--no-renames',
            '--untracked-files=all','--ignore-submodules=all','--',...allowed,...cacheExcludePathspecs))
            .split('\0').filter(Boolean).map(line=>line.slice(3)))
        : new Set<string>();
      const unexpected=changes.map(line=>line.slice(3)).filter(path=>!inScope.has(path));
      if(unexpected.length)
        return conflict('节点工作区存在超出授权写入范围的改动路径：'+unexpected.slice(0,8).join('、')+
          (unexpected.length>8?` 等共 ${unexpected.length} 项`:'')+'；请人工核对或清理后再试。');
      const index=await git(dir,'ls-files','--stage','-z','--',...paths);
      // A staged deletion and an untracked replacement can name the same output.
      const count=new Set(changes.map(line=>line.slice(3))).size;
      // Distinguish the worker’s own saved, untracked additions from manual edits,
      // staged files, moves, helper changes, or a newer local commit. Only a verified
      // recovery snapshot will subsequently authorize a one-node PM continuation.
      let ownPartialAdditions=false;
      if(count && recoveryFiles && changes.every(line=>line.startsWith('?? ') && recoveryFiles.has(line.slice(3)))){
        const base=await this.commitAt(this.baseRef(runId,nodeId));
        ownPartialAdditions=!!base && record.includes('HEAD '+base);
      }
      return {status:count?'changes' as const:'clean' as const,count,...(ownPartialAdditions && {ownPartialAdditions:true as const}),
        fingerprint:hash.update(status).update(index).digest('hex')};
    } catch (error) {
      return unavailable('读取声明产物或节点工作区状态失败：'+errorText(error));
    }
  }

  /**
   * Remove only a confirmed, isolated artifact left by the failed attempt.
   *
   * This is deliberately narrower than retryEvidence: a retry confirmation is
   * not permission to clean a worktree.  Every candidate must be a literal
   * relative path, be reported by Git as an untracked file, be a regular
   * single-link zero-byte file, and have been created/changed during the
   * failed attempt.  Declared deliverables and all tracked/modified/ignored
   * files are never removed.  A single uncertain candidate aborts the whole
   * cleanup before any unlink, so a recovery request cannot partially eat a
   * user's real changes.
   */
  async cleanupFailedAttempt(
    runId: string,
    nodeId: string,
    candidates: readonly string[],
    declaredPaths: readonly string[] = [],
    attemptStartedAt?: string,
  ): Promise<FailedAttemptCleanup> {
    const raw = candidates.map(relativePath);
    if (raw.some(path => !path)) {
      return { status: 'unavailable', reason: '清理路径必须是明确的相对文件路径，且不能超过文件上限。' };
    }
    const normalized = [...new Set(raw as string[])];
    if (normalized.length > RETRY_EVIDENCE_MAX_FILES) {
      return { status: 'unavailable', reason: '清理路径必须是明确的相对文件路径，且不能超过文件上限。' };
    }
    const declared = new Set(declaredPaths.map(relativePath).filter((path): path is string => Boolean(path)));
    if (normalized.some(path => declared.has(path))) {
      return { status: 'conflict', reason: '拒绝删除节点声明的交付文件。' };
    }
    if (!normalized.length) return { status: 'clean', removed: [] };
    const startedMs = attemptStartedAt ? Date.parse(attemptStartedAt) : NaN;
    if (!Number.isFinite(startedMs)) {
      return { status: 'unavailable', reason: '缺少失败尝试的开始时间，无法判断孤立文件是否由本次尝试产生。' };
    }

    let dir: string;
    try {
      dir = await ownedPath(this.worktreeRoot, runId, nodeId);
      const canonical = await realpath(dir);
      const root = await realpath(this.worktreeRoot);
      const fromRoot = relative(root, canonical);
      if (fromRoot && (fromRoot.startsWith('..') || isAbsolute(fromRoot))) {
        return { status: 'conflict', reason: '节点工作区不在受管的 worktree 根目录内。' };
      }
      const git = async (...args: string[]) => (await execFileAsync('git',
        ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args],
        { cwd: dir, timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' })).stdout;
      const status = await git('status', '--porcelain=v1', '-z', '--no-renames',
        '--untracked-files=all', '--ignored=traditional', '--ignore-submodules=all', '--', ...normalized);
      const records = status.split('\0').filter(Boolean);
      const byPath = new Map<string, string>();
      for (const record of records) {
        if (record.length < 4) continue;
        byPath.set(record.slice(3), record.slice(0, 2));
      }
      const toRemove: { path: string; absolute: string }[] = [];
      for (const path of normalized) {
        const absolute = resolve(dir, ...path.split('/'));
        const rel = relative(dir, absolute);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
          return { status: 'unavailable', reason: `清理路径越出节点工作区：${path}` };
        }
        let info;
        try { info = await lstat(absolute); }
        catch (error) {
          if (isMissing(error)) continue;
          return { status: 'unavailable', reason: `无法读取待清理文件：${path}` };
        }
        const code = byPath.get(path);
        if (code !== '??') {
          return { status: 'conflict', reason: `待清理文件不是 Git 未跟踪文件，拒绝删除：${path}` };
        }
        if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) {
          return { status: 'conflict', reason: `待清理文件不是安全的普通单链接文件：${path}` };
        }
        if (info.size !== 0) {
          return { status: 'conflict', reason: `待清理文件并非 0 字节，保留供人工核对：${path}` };
        }
        const changedAt = Math.max(info.birthtimeMs || 0, info.ctimeMs || 0, info.mtimeMs || 0);
        if (changedAt < startedMs - 2000) {
          return { status: 'conflict', reason: `待清理文件早于本次失败尝试，保留用户文件：${path}` };
        }
        toRemove.push({ path, absolute });
      }
      for (const item of toRemove) {
        // Re-lstat immediately before unlink to close the check/use race and
        // never follow a newly-created link or remove a replaced file.
        const info = await lstat(item.absolute);
        if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1 || info.size !== 0) {
          return { status: 'conflict', reason: `清理前文件已变化，拒绝删除：${item.path}` };
        }
        await unlink(item.absolute);
      }
      return toRemove.length ? { status: 'cleaned', removed: toRemove.map(item => item.path) } : { status: 'clean', removed: [] };
    } catch (error) {
      return { status: 'unavailable', reason: `清理失败尝试产物时无法确认工作区：${errorText(error)}` };
    }
  }

  /** Compare the exact saved bytes without changing or cleaning a worker's checkout. */
  async matchesRecovery(runId:string,nodeId:string,savedRoot:string,files:readonly {path:string;bytes:number}[],missing:readonly string[] = []) {
    if(!files.length || files.reduce((sum,f)=>sum+f.bytes,0)>32*1024*1024)return false;
    try {
      const dir=await ownedPath(this.worktreeRoot,runId,nodeId);
      const read=async(root:string,f:{path:string;bytes:number})=>{
        if(!isWorkspaceFilePath(f.path))throw new Error('无效的恢复路径');
        const handle=await openSingleFile(resolve(root,f.path),f.bytes,32*1024*1024);
        try{return await handle.readFile();}finally{await handle.close();}
      };
      for(const f of files)if(!(await read(dir,f)).equals(await read(savedRoot,f)))return false;
      // Only ENOENT under ordinary owned path components proves absence. A link,
      // non-directory parent, unreadable or newly created entry blocks automatic retry.
      const absent=async(root:string,path:string)=>{
        if(!isWorkspaceFilePath(path))return false;
        const parts=path.split('/');let current=root;
        for(let i=0;i<parts.length;i++){
          current=resolve(current,parts[i]!);
          const info=await lstat(current).catch(error=>{if(isMissing(error))return undefined;throw error;});
          if(!info)return true;
          if(info.isSymbolicLink() || i===parts.length-1 || !info.isDirectory())return false;
        }
        return false;
      };
      for(const path of missing)if(!await absent(dir,path) || !await absent(savedRoot,path))return false;
      return true;
    } catch{return false;}
  }

  async resumePublished(runId: string, nodeId: string, commit: string): Promise<string> {
    const dir = await ownedPath(this.worktreeRoot, runId, nodeId);
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) ||
        await this.commitAt(this.publishedRef(runId, nodeId)) !== commit ||
        await this.gitValue(['symbolic-ref', '--short', 'HEAD'], dir) !== this.branchOf(runId, nodeId) ||
        await this.gitValue(['rev-parse', 'HEAD'], dir) !== commit ||
        await this.gitValue(['status', '--porcelain', '--untracked-files=normal'], dir)) {
      throw new Error('已发布提交、分支或工作区内容发生变化，请先核对手工修改。');
    }
    return dir;
  }

  async reconcilePublication(runId: string, nodeId: string, plan: PublicationPlan): Promise<string> {
    const dir = await ownedPath(this.worktreeRoot, runId, nodeId);
    const ref = this.publishedRef(runId, nodeId);
    const current = await this.commitAt(ref) ?? null;
    const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (!sha.test(plan.commit) || !sha.test(plan.base) || (plan.previous !== null && !sha.test(plan.previous)) ||
        (current !== plan.commit && current !== plan.previous) ||
        await this.commitAt(this.baseRef(runId, nodeId)) !== plan.base ||
        await this.gitValue(['symbolic-ref', '--short', 'HEAD'], dir) !== this.branchOf(runId, nodeId) ||
        await this.gitValue(['rev-parse', 'HEAD'], dir) !== plan.commit ||
        await this.gitValue(['status', '--porcelain', '--untracked-files=normal'], dir)) {
      throw new Error('发布目标、基线或工作区与预备记录不一致，已保留现场，请人工核对。');
    }
    if (current !== plan.commit) {
      // Only finish this exact interrupted ref transition; never move the user's branch.
      await this.gitValue(['update-ref', ref, plan.commit, plan.previous ?? '']);
    }
    return this.resumePublished(runId, nodeId, plan.commit);
  }

  async publish(
    runId: string, nodeId: string,
    beforePublish?: (plan: PublicationPlan) => Promise<void>,
    scope?: { files: readonly string[]; deliverables: readonly string[] },
  ): Promise<string> {
    const dir = this.dirOf(runId, nodeId);
    const branch = await this.gitValue(['symbolic-ref', '--short', 'HEAD'], dir);
    if (branch !== this.branchOf(runId, nodeId)) {
      throw new Error('节点执行期间切换了工作区分支');
    }
    const committed = await this.commitWorktree(dir, nodeId);
    if (!committed.ok) {
      throw new Error(committed.reason);
    }
    const head = await this.gitValue(['rev-parse', 'HEAD'], dir);
    const ref = this.publishedRef(runId, nodeId);
    const base=await this.commitAt(this.baseRef(runId,nodeId));
    // A client may have committed its entire installed dependency folder itself. Keep its commit
    // untouched but never pin newly added caches for every successor workspace to check out.
    if(base && !(await this.gitRun(['diff','--quiet','--no-renames','--diff-filter=A',base,head,'--',...cachePathspecs],dir,60_000)).ok)
      throw new Error('节点提交新增了依赖缓存，已保留原提交但未发布；请交付清单与锁文件，而不是安装目录。');
    if (scope) {
      if (!base) throw new Error('缺少节点发布基线，无法核对写入范围。');
      if (scope.deliverables.length && (base === head ||
        await this.gitValue(['rev-parse', base + '^{tree}'], dir) === await this.gitValue(['rev-parse', head + '^{tree}'], dir))) {
        throw new Error('节点未产生文件改动，不能将基线作为新交付。');
      }
      // A write scope may name a directory (`server/`) in addition to an
      // exact file or a glob.  Do not turn the directory into a plain string
      // prefix: `server/` must match descendants, but never `server-old/`.
      // Git's glob pathspec gives us the same component boundary semantics
      // and keeps the check in the repository's canonical path namespace.
      const exclusions = scope.files.map(raw => raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, ''))
        .filter(path => path && !path.startsWith('/') && !path.startsWith('!') && !path.split('/').includes('..'));
      const pathspecs = exclusions.flatMap(path => {
        if (path.endsWith('/')) {
          const directory = path.replace(/\/+$/, '');
          return directory ? [':(top,exclude,glob)' + directory + '/**'] : [];
        }
        return [
          ':(top,exclude,literal)' + path,
          ...(/[*?\[]/.test(path) ? [':(top,exclude,glob)' + path] : []),
        ];
      });
      // Treat renames as a removal and an addition, so both paths are checked.
      const changed = await this.gitRun(
        ['diff', '--name-only', '--no-renames', '-z', base, head, '--', ...pathspecs], dir,
      );
      if (!changed.ok) {
        throw new Error(changed.stderr.trim() || '核对节点写入范围失败');
      }
      const deliverables = new Set(scope.deliverables);
      const outside = changed.stdout.split('\0').filter(path => path && !deliverables.has(path));
      if (outside.length) {
        const paths = outside.slice(0, 12).join('、') + (outside.length > 12 ? ' 等共 ' + outside.length + ' 项' : '');
        throw new Error('节点改动超出声明的文件范围：' + paths + '。请核对任务范围或在节点工作区修正后重新执行。');
      }
    }
    if (beforePublish) {
      if (!base) throw new Error('缺少节点发布基线，已保留现场。');
      const previous = await this.commitAt(ref) ?? null;
      await beforePublish({ base, previous, commit: head });
      await this.gitValue(['update-ref', ref, head, previous ?? '']);
    } else {
      await this.gitValue(['update-ref', ref, head]);
    }
    return head;
  }

  private async nodeCommit(runId: string, nodeId: string): Promise<string> {
    const published = await this.commitAt(this.publishedRef(runId, nodeId));
    if (published) {
      return published;
    }
    // 兼容旧运行以及直接使用工作区的调用方。
    const saved = await this.commitWorktree(this.dirOf(runId, nodeId), nodeId);
    if (!saved.ok) {
      throw new Error(saved.reason);
    }
    const branch = this.branchOf(runId, nodeId);
    const commit = await this.commitAt(`refs/heads/${branch}`);
    if (!commit) {
      throw new Error(`节点分支不存在：${branch}`);
    }
    return commit;
  }

  /**
   * 采集节点工作目录里的改动，统一成一份 diff。
   *
   * 全程只在真实目录上跑 git CLI，不臆造内容；任何一步失败都退化成
   * 空产物而不是抛异常——采集失败只该让下游看不到 diff，
   * 不该把一次已经成功的执行判成失败。
   */
  async capture(runId: string, nodeId: string, publishedCommit?: string): Promise<NodeArtifact> {
    const capturedAt = new Date().toISOString();
    const empty: NodeArtifact = { diff: '', files: [], bytes: 0, capturedAt };

    const dir = this.dirOf(runId, nodeId);
    if (!existsSync(dir)) {
      return empty;
    }

    const options = {
      cwd: dir,
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: CAPTURE_MAX_BUFFER,
    };

    if (publishedCommit) {
      const baseCommit = await this.commitAt(this.baseRef(runId, nodeId));
      if (!baseCommit || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(publishedCommit)) return empty;
      const comparison = { baseCommit, commit: publishedCommit };
      // Compare committed objects, not the worktree. A late file write must not
      // become part of a supposedly published comparison.
      const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
      try {
        const { stdout: diff } = await execFileAsync('git', [...args, baseCommit, publishedCommit, '--'], options);
        const { stdout: names } = await execFileAsync('git', [...args, '--name-only', '-z', baseCommit, publishedCommit, '--'], options);
        return { diff, files: names.split('\0').filter(Boolean), bytes: Buffer.byteLength(diff, 'utf8'), capturedAt, comparison };
      } catch {
        return empty;
      }
    }

    // 未跟踪文件默认根本不出现在 `git diff` 里，而 Agent 新建文件是最常见的
    // 交付方式，漏掉它们等于什么都没采到。这里走 `git add -N`（intent-to-add）：
    // 只把路径登记进 index，不写入任何 blob 内容，工作区文件一字不动，
    // 随后 `git diff` 就会把整份新文件当作新增贴出来。
    // 没选 `git diff --no-index`，因为它要按文件逐个调用、对已跟踪文件还得
    // 另走一条分支，而且「有差异」时退出码是 1，会被 execFile 当成失败。
    await execFileAsync('git', ['add', '-N', '--all'], options).catch(() => {});

    const base = await this.commitAt(this.baseRef(runId, nodeId)) ?? 'HEAD';
    let diff = '';
    try {
      // 对比 HEAD 而不是「工作区 vs index」：Agent 自己执行过 git add 时，
      // 后者会把这些改动当成已提交内容而全部漏掉。
      const { stdout } = await execFileAsync(
        'git',
        ['diff', '--no-color', '--no-ext-diff', base],
        options,
      );
      diff = stdout;
    } catch {
      // 空仓库还没有 HEAD，退化成「工作区 vs index」
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['diff', '--no-color', '--no-ext-diff'],
          options,
        );
        diff = stdout;
      } catch {
        diff = '';
      }
    }

    let files: string[] = [];
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['diff', '--name-only', '-z', base],
        options,
      );
      files = stdout.split('\0').filter(Boolean);
    } catch {
      files = [];
    }

    return { diff, files, bytes: Buffer.byteLength(diff, 'utf8'), capturedAt };
  }

  /**
   * 释放工作区。
   *
   * 只清理**目录**，不删分支。
   *
   * 仅回收本进程创建且身份仍吻合的干净临时目录。分支不会保存未提交的文件；
   * 未跟踪、被忽略、用户修改、锁定以及无法确认的目录全部保留。发布节点另在签收后收纳。
   *
   * 分支留着：用户明确说过本地分支无所谓。反过来，删分支在「工作区里有未提交
   * 改动」时风险很大——那份改动并不总是已经落到 ref 上（节点失败、被中断、
   * 或 Agent 中途改了但没走到 publish），删了就真没了。宁可在目标仓库里多留
   * 一条 `node/<runId>/<nodeId>`，也不赌一把。
   *
   * 前提是 `repoRoot` 指向**目标仓库**而不是编排器自己：分支理应长在用户
   * 工程的 git 里，编排器自己的仓库只该有 main。
   */
  async release(runId: string, nodeId: string): Promise<void> {
    const dir = await ownedPath(this.worktreeRoot, runId, nodeId);
    if (!existsSync(dir)) {
      return;
    }

    if (!await releaseCleanTransient(this.repoRoot,dir,this.branchOf(runId,nodeId),this.transientBirths.get(dir))) return;
    this.transientBirths.delete(dir);

    // Keep node-base for as long as its branch exists: a re-review must rebase onto
    // the corrected implementation. removeRun cleans both owned references together.

    /**
     * 顺手收掉空的运行目录。
     *
     * 每个节点有自己的子目录，节点删完之后 `<worktreeRoot>/<runId>/` 就成了
     * 空壳。不清的话 `.worktrees` 里会留下一排只含空目录的运行 id，用户看不出
     * 哪些还在用、也不敢整体删。
     *
     * 只在确实为空时才删：还有兄弟节点在跑时这里必须留着。
     */
    const runDir = resolve(this.worktreeRoot, runId);
    try {
      if (existsSync(runDir) && readdirSync(runDir).length === 0) {
        rmdirSync(runDir);
      }
    } catch {
      // 目录被别人同时删掉、或还有兄弟节点：都不是问题
    }
  }

  /**
   * 把节点工作区里未提交的改动落成一个提交。
   *
   * 为什么必须做：节点分支是在 `prepare` 时从 HEAD 拉出来的，Agent 改完
   * 文件往往并不自己 commit（`capture` 采集的正是这些未提交改动）。
   * 不补这一步，分支 tip 还停在创建时的 HEAD，`git merge` 会把这条分支
   * 判定成「没有任何新提交」，等于白合——worktree 里干了活，集成分支上
   * 一个字都没有。
   *
   * 工作区已被释放或读不出状态时静默放行：那只是「没有待提交的改动」，
   * 不该把一次本来能成的合并拦下来。
   */
  private async commitWorktree(
    dir: string,
    nodeId: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    return serializeRepoWrite(() => this.commitWorktreeUnlocked(dir, nodeId));
  }

  private async commitWorktreeUnlocked(
    dir: string,
    nodeId: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (!existsSync(dir)) {
      return { ok: true };
    }

    const status = await this.gitRun(['status', '--porcelain'], dir, 60_000);
    if (!status.ok) {
      return { ok: false, reason: `读取节点 ${nodeId} 工作区失败：${status.stderr.trim()}` };
    }
    if (!status.stdout.trim()) {
      return { ok: true };
    }

    // Package caches are not source. Do not seed every successor checkout with an
    // agent's private installed dependencies merely because the project lacks .gitignore.
    // Existing tracked changes/deletions still stage, and a user's explicit index is never reset.
    const exclude=packageCaches.map(name=>':(exclude,icase,glob)**/'+name+'/**');
    // No positive pathspec here: an empty initial index makes Git add -u -- . fail.
    // dir is the checkout root; these implicit-all operations also work when only ignored caches exist.
    const tracked=await this.gitRun(['add','-u'],dir,60_000);
    const added=tracked.ok?await this.gitRun(['add','--all','--',...exclude],dir,60_000):tracked;
    if (!added.ok) {
      return { ok: false, reason: `节点 ${nodeId} 的改动暂存失败：${added.stderr.trim()}` };
    }
    // An explicit add of new cache files may contain human-authored patches. Leave the
    // index and bytes intact for review, rather than either publishing or undoing them.
    const stagedCaches=await this.gitRun(['diff','--cached','--name-only','--diff-filter=A','-z','HEAD','--',
      ...cachePathspecs],dir,60_000);
    if(!stagedCaches.ok || stagedCaches.stdout) return {ok:false,reason:'依赖缓存已有显式暂存的新增文件；已保留现场，请核对后重新发布。'};
    if((await this.gitRun(['diff','--cached','--quiet','HEAD','--'],dir)).ok)return {ok:true};

    // 不传 --no-verify：仓库自己的钩子不该被编排器绕过。钩子拦下时
    // 合并会明确失败并带上钩子的输出，人能看到真正的原因。
    const committed = await this.gitRun(
      ['commit', '-m', `node ${nodeId}: 节点工作区改动`],
      dir,
      120_000,
    );
    if (!committed.ok) {
      return { ok: false, reason: `节点 ${nodeId} 的改动提交失败：${committed.stderr.trim()}` };
    }
    return { ok: true };
  }

  /** 当前合并冲突留下的未合并路径。 */
  private async conflictFiles(dir: string): Promise<string[]> {
    const result = await this.gitRun(['diff', '--name-only', '--diff-filter=U'], dir);
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  /**
   * 准备集成分支与它的独立工作区。
   *
   * 复用而不是每次重建，理由有三：一是合并节点重跑（审查驳回后重跑一遍）
   * 不能把上次已经合进去的历史丢掉；二是冲突现场留在磁盘上才有人能接管；
   * 三是 `git worktree add -b` 对已存在的分支会直接报错。
   */
  private async ensureIntegration(
    runId: string,
    branch: string,
    dir: string,
    base: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (existsSync(dir)) {
      return { ok: true };
    }

    await mkdir(dirname(dir), { recursive: true });

    const existing = await this.gitRun(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`],
      this.repoRoot,
    );
    const added =
      existing.ok && existing.stdout.trim()
        ? await this.gitRun(['worktree', 'add', dir, branch], this.repoRoot)
        : await this.gitRun(['worktree', 'add', '-b', branch, dir, base], this.repoRoot);

    if (!added.ok) {
      return {
        ok: false,
        reason: `集成分支 ${branch} 的工作区准备失败：${added.stderr.trim() || 'git worktree add 失败'}`,
      };
    }
    await recordCheckoutBirth(this.repoRoot,this.worktreeRoot,runId,INTEGRATION_DIR);
    return { ok: true };
  }

  /**
   * Prove the prefix from the pinned base, not just ancestry of the sources.
   * An ordinary/manual merge, extra commit or different source order cannot
   * stand in for an orchestrator operation.
   */
  private async mergedPrefix(
    dir: string,
    current: string,
    base: string,
    previous: string | undefined,
    sources: ReadonlyArray<{ nodeId: string; commit: string }>,
    messageFor: (nodeId: string, index: number) => string,
  ): Promise<number | undefined> {
    const history = await this.gitRun([
      'rev-list', '--first-parent', '--reverse', '--max-count=' + (sources.length + 1), base + '..' + current,
    ], dir);
    if (!history.ok) return undefined;
    const commits = history.stdout.trim().split(/\r?\n/).filter(Boolean);
    if (commits.length > sources.length || (previous && previous !== base && !commits.includes(previous))) return undefined;
    let checked = 0;
    let parent = base;
    let count = 0;
    for (const { nodeId, commit } of sources) {
      // Git legitimately makes no commit if the source was already included.
      const ancestor = await this.gitRun(['merge-base', '--is-ancestor', commit, parent], dir);
      if (!ancestor.ok) {
        const next = commits[checked];
        if (!next) break;
        const details = await this.gitRun(['show', '-s', '--format=%P%n%B', next], dir);
        const expected = parent + ' ' + commit + '\n' + messageFor(nodeId, count);
        if (!details.ok || details.stdout.replace(/\r\n/g, '\n').trimEnd() !== expected) return undefined;
        parent = next;
        checked += 1;
      }
      count += 1;
    }
    return parent === current && checked === commits.length ? count : undefined;
  }

  /**
   * 合并节点分支到集成分支。
   *
   * 全程走 `execFile` 调真实 git，不解析、不臆造：
   *  - 逐个 `git merge --no-ff`，用合并提交把「谁合进来的」留成可读历史；
   *  - 任何一步失败都返回结构化结果，不抛异常；
   *  - 冲突时先 `merge --abort` 收干净现场再报告，否则集成分支会卡在
   *    MERGING 状态，下一次合并直接报错，重试永远失败；
   *  - 已成功的那些节点照实写进 `merged`，冲突不该抹掉既成事实。
   *
   * 成功后刻意不删节点 worktree 与分支：那是 `release` 的职责，而且
   * 冲突排查要看得见现场。
   */
  async merge(request: MergeRequest): Promise<MergeResult> {
    const { runId, nodeIds, targetBranch } = request;
    const merged: string[] = [];
    const dir = this.integrationDirOf(runId);
    // Resolve all source commits before creating/resetting the integration worktree.
    // Each merge then receives the same SHA even if a ref changes mid-operation.
    const sources: Array<{ nodeId: string; commit: string }> = [];
    try {
      for (const nodeId of nodeIds) {
        sources.push({ nodeId, commit: await this.inputCommit(runId, nodeId, request.expectedCommits) });
      }
    } catch (error) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: (error as Error).message };
    }

    const publishedSources=sources.slice();
    const scoped=request.approvedExternalReview;
    if(scoped){
      try{
        if(!request.expectedCommits||nodeIds.length!==Object.keys(request.expectedCommits).length||sources.some(s=>request.expectedCommits![s.nodeId]!==s.commit))throw Error('未完整绑定生产发布');
        const verified=await this.externalReviewHead(runId,scoped.nodeId,sources);if(verified!==scoped.head)throw Error('独立核准树已变化');
        sources.splice(0,sources.length,{nodeId:scoped.nodeId,commit:verified});
      }catch{return {ok:false,branch:targetBranch,conflicts:[],merged:[],reason:'外部复验或人工核准的精确输入已变化，未合并'};}
    }
    const approvedTree=async(c:string)=>!scoped||await this.commitAt(c+'^{tree}')===await this.commitAt(scoped.head+'^{tree}');
    const runBase = await this.commitAt(this.baseRef(runId));
    const prepared = await this.ensureIntegration(runId, targetBranch, dir, runBase ?? 'HEAD');
    if (!prepared.ok) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: prepared.reason };
    }

    const actualBranch = await this.gitRun(['symbolic-ref', '--quiet', 'HEAD'], dir);
    if (!actualBranch.ok || actualBranch.stdout.trim() !== 'refs/heads/' + targetBranch) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: '集成工作区已切换分支；请恢复到目标分支后重试。' };
    }
    const status = await this.gitRun(['status', '--porcelain'], dir);
    if (!status.ok || status.stdout.trim()) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: '集成工作区有未提交改动或无法读取' };
    }
    const integrationRef = `refs/orchestrator/integration/${runId}/commit`;
    const current = await this.commitAt(`refs/heads/${targetBranch}`);
    const previous = await this.commitAt(integrationRef);
    const mergeHead = await this.gitRun(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], dir);
    if (mergeHead.ok || !current) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: '集成工作区的 Git 状态需核对；已保留现场。' };
    }
    // Keep the v1 receipt key to reuse receipts written by older releases.
    const digest = createHash('sha256').update(JSON.stringify(scoped?['merge-v1-external-reviewed-tree',targetBranch,runBase,publishedSources,scoped]:['merge-v1', targetBranch, runBase, sources])).digest('hex');
    const receiptRef = 'refs/orchestrator/integration/' + runId + '/receipts/' + digest;
    const messageFor = (nodeId: string, index: number) =>
      'merge ' + this.branchOf(runId, nodeId) + '\n\nWorkflow-Integration: ' + digest + '/' + (index + 1);
    if (runBase && current === previous && (await this.commitAt(receiptRef)) === current && await approvedTree(current)) {
      return { ok: true, branch: targetBranch, merged: publishedSources.map(({ nodeId }) => nodeId), commit: current };
    }
    // A Git commit can land before either the checkpoint or the receipt write.
    // Reuse only exact commits made for this ordered input set; never infer success
    // from a branch label or presence of its files.
    const prefix = runBase && current !== runBase
      ? await this.mergedPrefix(dir, current, runBase, previous, sources, messageFor)
      : undefined;
    if (prefix === undefined && ((previous && previous !== current) || (runBase && !previous && current !== runBase))) {
      return { ok: false, branch: targetBranch, conflicts: [], merged, reason: '无法确认集成分支的中断进度，可能有手动提交。请核对 Git 历史；已保留现场。' };
    }
    if (prefix !== undefined) {
      const recorded = await this.gitRun(['update-ref', integrationRef, current, previous ?? ''], dir);
      if (!recorded.ok) return { ok: false, branch: targetBranch, conflicts: [], merged, reason: recorded.stderr.trim() };
      merged.push(...sources.slice(0, prefix).map(({ nodeId }) => nodeId));
    } else if (runBase && current !== runBase) {
      const reset = await this.gitRun(['reset', '--keep', runBase], dir);
      if (!reset.ok) {
        return { ok: false, branch: targetBranch, conflicts: [], merged, reason: reset.stderr.trim() };
      }
      const recorded = await this.gitRun(['update-ref', integrationRef, runBase, previous ?? ''], dir);
      if (!recorded.ok) {
        return { ok: false, branch: targetBranch, conflicts: [], merged, reason: recorded.stderr.trim() };
      }
    }

    for (let index = prefix ?? 0; index < sources.length; index += 1) {
      const { nodeId, commit } = sources[index]!;
      const nodeBranch = this.branchOf(runId, nodeId);
      const result = await this.gitRun(['merge', '--no-ff', commit, '-m', messageFor(nodeId, index)], dir);
      if (result.ok) {
        merged.push(nodeId);
        const recorded = await this.gitRun(['update-ref', integrationRef, 'HEAD'], dir);
        if (!recorded.ok) {
          return { ok: false, branch: targetBranch, conflicts: [], merged, reason: recorded.stderr.trim() };
        }
        continue;
      }

      const conflicts = await this.conflictFiles(dir);
      await this.gitRun(['merge', '--abort'], dir);
      return {
        ok: false,
        branch: targetBranch,
        conflicts,
        merged,
        failedNodeId: nodeId,
        reason:
          conflicts.length > 0
            ? `合并 ${nodeBranch} 时冲突`
            : `合并 ${nodeBranch} 失败：${result.stderr.trim() || result.stdout.trim() || 'git merge 未给出原因'}`,
      };
    }

    const head = await this.gitRun(['rev-parse', 'HEAD'], dir);
    if (!head.ok) return { ok: false, branch: targetBranch, conflicts: [], merged, reason: head.stderr.trim() };
    const commit = head.stdout.trim();
    if(!await approvedTree(commit))return {ok:false,branch:targetBranch,conflicts:[],merged:[],reason:'真实集成内容与人工核准树不一致，未确认交付'};
    if (runBase) {
      const recorded = await this.gitRun(['update-ref', receiptRef, commit], dir);
      if (!recorded.ok) return { ok: false, branch: targetBranch, conflicts: [], merged, reason: recorded.stderr.trim() };
    }
    return { ok: true, branch: targetBranch, merged:scoped?publishedSources.map(s=>s.nodeId):merged, commit };
  }
}

/**
 * 不落 git 的临时目录实现，用于测试与无仓库场景。
 *
 * `root` 由调用方给（服务端统一给 `data/worktrees`，与目标仓库无关）：
 * 目标目录只决定「在哪个仓库里干活」，节点目录永远由编排器自己管。
 */
export class TempDirWorkspace implements WorkspacePort {
  constructor(private readonly root: string) {}

  async removeRun(runId: string): Promise<void> {
    assertRunId(runId);
    await rm(await ownedPath(this.root, runId), { recursive: true, force: true });
  }

  async prepare(runId: string, nodeId: string): Promise<string> {
    const dir = await ownedPath(this.root, runId, nodeId);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  /**
   * 释放临时目录：真的删掉。
   *
   * 早先这里刻意不清理「便于事后排查」，代价是目录无限累积，而规划与改图
   * 一度复用固定目录，上一轮的交付文件会被下一轮读回来。产物 diff 在 release
   * 之前就已采集落盘，删目录不会丢东西。
   */
  async release(runId: string, nodeId: string): Promise<void> {
    await rm(await ownedPath(this.root, runId, nodeId), {
      recursive: true,
      force: true,
    }).catch(() => {});
  }

  /**
   * 临时目录没有 git 基线，谈不上「改了什么」。
   * 明面上返回空产物，让编排器与审查节点都能看到「这里没有 diff」，
   * 而不是让 capture 缺失去触发一堆 undefined 判断。
   */
  async capture(): Promise<NodeArtifact> {
    return { diff: '', files: [], bytes: 0, capturedAt: new Date().toISOString() };
  }
}
