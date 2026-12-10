import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { WORKFLOW_OUTPUT } from '@orchestrator/core';

export const PROJECT_DATA = '.workflow-orchestrator';

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export function assertRunId(runId: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(runId)) {
    throw new Error('运行编号不能用作项目路径');
  }
}

export function projectRunsRoot(root: string): string {
  return join(root, PROJECT_DATA, 'runs');
}

/**
 * Prevent a managed file path from following a link or Windows junction outside
 * the selected workspace. A missing component is valid for first use.
 */
export async function ownedPath(root: string, ...parts: string[]): Promise<string> {
  let path = resolve(root);
  async function rejectLink() {
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error(`项目数据路径不能是符号链接或联接：${path}`);
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  await rejectLink();
  for (const part of parts) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(part) || part === '.' || part === '..') {
      throw new Error('无效的项目数据路径');
    }
    path = join(path, part);
    await rejectLink();
  }
  return path;
}

export async function projectRunPath(root: string, runId: string, ...parts: string[]): Promise<string> {
  assertRunId(runId);
  return ownedPath(root, PROJECT_DATA, 'runs', runId, ...parts);
}

function shortKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}
function outputLabel(title: string, id: string): string {
  const safe = Array.from(title.normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim()).slice(0, 28).join('').trim();
  return (safe || '未命名') + '-' + shortKey(id);
}

/** Reserve a new directory exclusively; never adopt or move a pre-existing directory. */
export async function initializeOutputName(root: string, runId: string, title: string): Promise<void> {
  assertRunId(runId);
  const output = await ownedPath(root, WORKFLOW_OUTPUT);
  await mkdir(output, { recursive: true });
  await mkdir(join(output, outputLabel(title, runId)));
  await writeAtomic(await projectRunPath(root, runId, 'output-title.txt'), title);
}

function assertOutputNodeId(id: string): void {
  // Same component alphabet as legacy ownedPath; accepting dots preserves e.g. build.ui.
  if (!/^[a-zA-Z0-9_.-]+$/.test(id) || id === '.' || id === '..') throw new Error('无效的节点编号');
}

export async function rememberOutputNode(root: string, runId: string, id: string, title: string): Promise<void> {
  if (await readOptional(await projectRunPath(root, runId, 'output-title.txt')) === undefined) return;
  assertOutputNodeId(id);
  const path = await projectRunPath(root, runId, 'output-names', shortKey(id) + '.txt');
  await mkdir(dirname(path), { recursive: true });
  if (await readOptional(path) === undefined) await writeAtomic(path, title);
}

export async function projectOutputPath(root: string, runId: string, ...parts: string[]): Promise<string> {
  assertRunId(runId);
  const title = await readOptional(await projectRunPath(root, runId, 'output-title.txt'));
  if (title === undefined) return ownedPath(root, WORKFLOW_OUTPUT, runId, ...parts);
  const physical = [outputLabel(title, runId)];
  const [bucket, ...tail] = parts;
  if (bucket !== undefined) {
    const buckets: Record<string,string> = {tasks:'任务交付',recovery:'恢复草稿',result:'集成成品'};
    if (!Object.hasOwn(buckets,bucket)) throw new Error('未知交付目录');
    physical.push(buckets[bucket]!);
    if (bucket !== 'result' && tail.length) {
      const id = tail.shift()!;
      assertOutputNodeId(id);
      const label = await readOptional(await projectRunPath(root, runId, 'output-names', shortKey(id) + '.txt'));
      physical.push(outputLabel(label ?? id, id));
    }
    for (const revision of tail) {
      const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(\.tmp)?$/i.exec(revision);
      if (!match) throw new Error('无效的交付版本');
      physical.push('版本-' + shortKey(match[1]!) + (match[2] ?? ''));
    }
  }
  let dir = await ownedPath(root, WORKFLOW_OUTPUT);
  for (const part of physical) {
    dir = join(dir, part);
    const stat = await lstat(dir).catch((err: unknown) => { if (!isMissing(err)) throw err; });
    if (stat?.isSymbolicLink()) throw new Error('交付目录不能是符号链接或联接');
  }
  return dir;
}

export async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

export async function writeAtomic(path: string, content: string, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
