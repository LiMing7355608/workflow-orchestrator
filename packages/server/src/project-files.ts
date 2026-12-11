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
function readableTitle(title:string) {
  const safe = Array.from(title.normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu,' ')
    .replace(/\s+/g,' ').trim()).slice(0,28).join('').trim();
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(safe) ? '项目 ' + safe : safe || '未命名项目';
}
function outputLabel(title: string, id: string): string {
  // Compatibility with output-title.txt from earlier desktop builds.
  const safe = Array.from(title.normalize('NFC').replace(/[^\p{L}\p{N} _-]+/gu, ' ')
    .replace(/\s+/g, ' ').trim()).slice(0, 28).join('').trim();
  return (safe || '未命名') + '-' + shortKey(id);
}
function alreadyExists(error:unknown) { return (error as NodeJS.ErrnoException).code==='EEXIST'; }

/** Reserve a new directory exclusively; never adopt or move a pre-existing directory. */
export async function initializeOutputName(root: string, runId: string, title: string): Promise<void> {
  assertRunId(runId);
  const output = await ownedPath(root, WORKFLOW_OUTPUT);
  await mkdir(output, { recursive: true });
  const mapping=await projectRunPath(root,runId,'output-directory.txt');
  // Reserve the run once before allocating a human-facing directory name.
  await mkdir(dirname(mapping),{recursive:true});
  const claim=await projectRunPath(root,runId,'output-directory.claim');
  await writeFile(claim,'',{flag:'wx'});
  const base=readableTitle(title);
  for(let n=1;n<=1000;n++){
    const name=n===1?base:base+' ('+n+')';
    try{await mkdir(join(output,name));}
    catch(error){if(alreadyExists(error))continue;throw error;}
    await writeAtomic(await projectRunPath(root,runId,'output-title.txt'), title);
    await writeAtomic(mapping,name);
    return;
  }
  throw new Error('同名交付目录过多。');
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

/** Only map the integrated release directory; journal IDs and node revisions stay unchanged. */
export async function initializeResultName(root:string,runId:string,revision:string,generation:number) {
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(revision) ||
    !Number.isSafeInteger(generation) || generation<1)throw new Error('无效的交付版本');
  if(await readOptional(await projectRunPath(root,runId,'output-title.txt'))===undefined)return;
  const folder=await projectOutputPath(root,runId,'result');
  await mkdir(folder,{recursive:true});
  const mapping=await projectRunPath(root,runId,'result-names',revision+'.txt');
  await mkdir(dirname(mapping),{recursive:true});
  for(let n=1;n<=1000;n++){
    const name='V'+generation+(n===1?'':'-'+n);
    const claim=await projectRunPath(root,runId,'result-names',name+'.claim');
    try{await writeFile(claim,revision,{flag:'wx'});}
    catch(error){if(alreadyExists(error))continue;throw error;}
    const occupied=await lstat(join(folder,name)).catch((error:unknown)=>{if(!isMissing(error))throw error;});
    if(occupied)continue;
    await writeFile(mapping,name,{flag:'wx'});
    return;
  }
  throw new Error('同名成品版本过多。');
}

export async function projectOutputPath(root: string, runId: string, ...parts: string[]): Promise<string> {
  assertRunId(runId);
  const title = await readOptional(await projectRunPath(root, runId, 'output-title.txt'));
  if (title === undefined) return ownedPath(root, WORKFLOW_OUTPUT, runId, ...parts);
  const recorded=await readOptional(await projectRunPath(root,runId,'output-directory.txt'));
  if(recorded!==undefined && !/^[\p{L}\p{N} _-]{1,28}(?: \((?:[2-9]|[1-9]\d{1,2}|1000)\))?$/u.test(recorded))
    throw new Error('无效的交付目录名');
  const physical = [recorded ?? outputLabel(title, runId)];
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
      const label=bucket==='result'?await readOptional(await projectRunPath(root,runId,'result-names',match[1]!+'.txt')):undefined;
      if(label!==undefined&&!/^V[1-9]\d{0,15}(?:-[1-9]\d{0,3})?$/.test(label))throw new Error('无效的交付版本名称');
      physical.push((label??'版本-'+shortKey(match[1]!)) + (match[2] ?? ''));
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
