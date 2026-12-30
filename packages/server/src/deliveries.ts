import { openSingleFile } from './single-file.js';
import { fileKind } from './published-snapshot.js';
import { readDeliveryIdentity, releaseLabel, validReleaseLabel } from './delivery-identity.js';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, readFile, mkdir, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { isWorkspaceFilePath, type SavedTaskFiles, type TaskDeliverable } from '@orchestrator/core';
import { extract } from 'tar';
import { initializeResultName, rememberOutputNode, isMissing, projectOutputPath, projectRunPath, writeAtomic } from './project-files.js';

import { inspectApplication } from './application-integrity.js';
import { prepareLauncher, archiveFilename } from './project-launch.js';
import { archiveSafePath, writeProjectZip } from './project-zip.js';

const git = promisify(execFile);
const FILES_SHOWN = 100;

async function checkedEntry(root: string, path: string, distinguishInvalidParent = false): Promise<{ path: string; regular: boolean } | undefined> {
  if (!isWorkspaceFilePath(path)) throw new Error('无效的交付文件路径。');
  const parts = path.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (!info) return undefined;
    if (index === parts.length - 1) return { path: current, regular: info.isFile() };
    if (!info.isDirectory() || info.isSymbolicLink()) return distinguishInvalidParent ? { path: current, regular: false } : undefined;
  }
  return undefined;
}

/* Presence is advisory for drain and an explicit gate before publication. The immutable
 * commit and content checks in saveTaskDelivery still run; a symlink is never evidence. */
export async function missingWorktreeDeliverables(cwd: string, items: readonly TaskDeliverable[]): Promise<string[]> {
  const missing: string[] = [];
  for (const item of items) {
    const entry = await checkedEntry(cwd, item.path, true);
    if (item.kind === 'remove' ? entry !== undefined : !entry?.regular) missing.push(item.path);
  }
  return missing;
}

async function saveBlob(root: string, commit: string, path: string, target: string): Promise<void> {
  const child = spawn('git', ['cat-file', 'blob', commit + ':' + path], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error('无法读取已提交的文件。' + path)));
  });
  try {
    await Promise.all([
      pipeline(child.stdout, createWriteStream(target, { flags: 'wx' }), { signal: AbortSignal.timeout(120_000) }),
      exited,
    ]);
  } catch (error) {
    child.kill();
    await exited.catch(() => {});
    throw error;
  }
}

async function repositoryRoot(root: string) {
  const { stdout } = await git('git', ['rev-parse', '--show-toplevel'], { cwd: root, windowsHide: true });
  return realpath(stdout.replace(/\r?\n$/, ''));
}

export async function saveTaskDelivery(input: {
  root: string;
  runId: string;
  nodeId: string;
  nodeTitle?: string;
  cwd: string;
  commit?: string;
  deliverables: TaskDeliverable[];
  recovery?: boolean;
}): Promise<SavedTaskFiles | undefined> {
  const { root, runId, nodeId, cwd, commit, deliverables, recovery } = input;
  if (commit && !/^[a-f0-9]{40,64}$/i.test(commit)) throw new Error('交付提交编号无效。');
  if (deliverables.some(({ path }) => !isWorkspaceFilePath(path))) throw new Error('无效的交付文件路径。');

  const targets = new Map<string, boolean>();
  if (commit) {
    // Agent paths are relative to its entire worktree, even when the output folder is nested.
    const repository = await repositoryRoot(root);
    if (relative(repository, await realpath(root))) {
      await writeAtomic(await projectRunPath(root, runId, 'repository.json'), JSON.stringify({ root, repository }));
    }
    const { stdout } = await git('git', ['--literal-pathspecs', 'ls-tree', '--full-tree', '-r', '-t', '-z', commit, '--', ...deliverables.map(({ path }) => path)], {
      cwd: root, windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
    });
    for (const line of stdout.split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      targets.set(line.slice(tab + 1), /^100(?:644|755) blob /.test(line.slice(0, tab)));
    }
  }

  if(commit && !recovery){
    const missing=deliverables.filter(d=>d.kind!=='remove' && targets.get(d.path)!==true);
    if(missing.length)throw new Error('未找到已写入的交付文件。'+missing.map(d=>d.path).join('、'));
  }
  const revision = randomUUID();
  await rememberOutputNode(root, runId, nodeId, input.nodeTitle ?? nodeId);
  const bucket = recovery ? 'recovery' : 'tasks';
  const target = await projectRunPath(root, runId, 'evidence', bucket, nodeId, revision);
  const stage = await projectRunPath(root, runId, 'evidence', bucket, nodeId, revision + '.tmp');
  try {
    const files: SavedTaskFiles['files'] = [];
    const removed: string[] = [];
    const recoveryMissing: string[] = [];
    let completeRecoveryObservation = recovery === true && !commit;
    for (const item of deliverables) {
      // Never infer the state of a removal declaration from a skipped recovery file.
      if (recovery && item.kind === 'remove') { completeRecoveryObservation = false; continue; }
      const source = await checkedEntry(cwd, item.path, recovery === true);
      if (item.kind === 'remove') {
        if (source || targets.has(item.path)) throw new Error('应删除的文件仍在工程内。' + item.path);
        removed.push(item.path);
        continue;
      }
      if (!source?.regular || commit && targets.get(item.path) !== true) {
        if (recovery) {
          // Missing is a positive filesystem observation, not an inaccessible path,
          // link, directory, unsupported blob or absent legacy receipt.
          if (source === undefined) recoveryMissing.push(item.path);
          else completeRecoveryObservation = false;
          continue;
        }
        throw new Error('未找到已写入的交付文件。' + item.path);
      }
      const out = join(stage, ...item.path.split('/'));
      await mkdir(dirname(out), { recursive: true });
      if (commit) await saveBlob(root, commit, item.path, out);
      else {
        const sourceFile = await openSingleFile(source.path);
        try { await pipeline(sourceFile.createReadStream({autoClose:false}), createWriteStream(out,{flags:'wx'})); }
        finally { await sourceFile.close(); }
      }
      files.push({ path: item.path, bytes: (await lstat(out)).size });
    }
    if (!files.length && recovery) return undefined;
    await mkdir(stage, { recursive: true });
    await rename(stage, target);
    return { revision, storage: 'evidence', files, fileCount: files.length, removed,
      ...(completeRecoveryObservation && { recoveryMissing }) };
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

async function listFiles(root: string): Promise<Pick<SavedTaskFiles, 'files' | 'fileCount'>> {
  const files: SavedTaskFiles['files'] = [];
  let fileCount = 0;
  async function walk(directory: string, prefix: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await walk(absolute, path + '/');
      else if (entry.isFile()) {
        fileCount += 1;
        if (files.length < FILES_SHOWN) files.push({ path, bytes: (await lstat(absolute)).size });
      }
    }
  }
  await walk(root, '');
  return { files, fileCount };
}

export async function saveIntegratedDelivery(
  root: string, runId: string, commit: string, planned: Iterable<TaskDeliverable>,
  onArchiveError?: (error: unknown) => void, projectTitle = basename(root), generation = 1,
  applicationGate?: 'source-entry-v1',
): Promise<SavedTaskFiles> {
  if (!/^[a-f0-9]{40,64}$/i.test(commit)) throw new Error('无法确定集成提交。');
  const revision = randomUUID();
  const stage = await projectOutputPath(root, runId, 'result', revision + '.tmp');
  const generatedZip = await projectRunPath(root, runId, revision + '.zip.tmp');
  await mkdir(dirname(stage), { recursive: true });
  await mkdir(stage);
  const items = [...planned];
  const repository = await repositoryRoot(root);
  const opts = { cwd: repository, windowsHide: true, timeout: 120_000 };
  try {
    // A nested output folder can share a repository with unrelated sibling projects.
    // Include declared files and additions/edits since this run's pinned base only.
    let included: Set<string> | undefined;
    const nested = Boolean(relative(repository, await realpath(root)));
    let changed: Set<string> | undefined;
    if (nested || applicationGate) {
      const { stdout } = await git('git', ['diff', '--no-renames', '--diff-filter=AMT', '--name-only', '-z',
        'refs/orchestrator/run-base/' + runId, commit, '--'], opts);
      changed = new Set(stdout.split('\0').filter(Boolean));
    }
    if (nested) {
      included = new Set(changed);
      for (const item of items) if (item.kind !== 'remove') included.add(item.path);
    }
    // Stream the pinned tree straight into the validated staging directory. Large tracked caches
    // rejected below should never materialise as a second, unfiltered TAR on the user's disk.
    const tarProcess=spawn('git',['archive','--format=tar',commit],{cwd:repository,windowsHide:true,stdio:['ignore','pipe','ignore']});
    const tarExit=new Promise<void>((ok,no)=>{tarProcess.once('error',no);tarProcess.once('close',code=>code===0?ok():no(Error('无法读取集成提交归档。')));});
    const archiveNames = new Map<string,string>();
    let caseConflict=false;
    const extracted=pipeline(tarProcess.stdout,extract({
      cwd: stage, strict: true,
      filter: (path, entry) => {
        const name=path.replace(/\/$/,'');
        if (!archiveSafePath(name) || !('type' in entry) || !['File','Directory'].includes(entry.type)) return false;
        if (included && (entry.type === 'Directory' || !included.has(name))) return false;
        if(caseConflict)return false;
        let parent='';
        for(const part of name.split('/')){
          parent = parent ? parent+'/'+part : part;
          const key=parent.normalize('NFC').toLowerCase(), prior=archiveNames.get(key);
          // Compare every component even for restricted exports that skip directory entries.
          // Do not throw from a TAR stream event: stop extraction, drain, then fail publication.
          if(prior!==undefined && prior!==parent){caseConflict=true;return false;}
          archiveNames.set(key,parent);
        }
        return true;
      },
    }),{signal:AbortSignal.timeout(120_000)});
    try { await Promise.all([tarExit,extracted]); }
    catch(e) { tarProcess.kill(); tarProcess.stdout.destroy(); await Promise.allSettled([tarExit,extracted]); throw e; }
    if(caseConflict)throw new Error('交付路径的大小写或 Unicode 写法在 Windows 上冲突；原文件和既有版本未改动。');
    for (const item of items) {
      const saved = await checkedEntry(stage, item.path);
      if (item.kind === 'remove' ? saved : !saved?.regular) {
        throw new Error('集成交付未满足文件要求。' + item.path);
      }
    }
    const application = applicationGate
      ? await inspectApplication(stage, items, changed!, commit, revision, generation > 1) : undefined;
    const listing = await listFiles(stage);
    const { name, version } = await readDeliveryIdentity(stage);
    await initializeResultName(root,runId,revision,generation,version);
    const target = await projectOutputPath(root, runId, 'result', revision);
    // If a user folder already had the proposed name, the exclusively reserved suffix is also part of the frozen ZIP identity.
    const reserved = basename(target);
    const id = validReleaseLabel(reserved, revision) ? reserved : releaseLabel(revision,generation,version);
    const fileName = archiveFilename(name || projectTitle,revision,generation,version,id);
    const artifact = { id, filename: fileName, ...(version && { sourceVersion: version }) };
    const launcher = await prepareLauncher(stage, projectTitle, artifact.id);
    await rename(stage, target);
    let archive: SavedTaskFiles['archive'];
    try {
      const outputDir = await projectRunPath(root, runId, 'output');
      await mkdir(outputDir, { recursive: true });
      const versionedZip = await projectRunPath(root, runId, 'output', revision + '.zip');
      const zipped = await writeProjectZip(target, generatedZip, launcher.macLaunch);
      await rename(generatedZip, versionedZip);
      archive = { ...zipped, commit };
      // Modern downloads always resolve this immutable ZIP via the journal revision.
      // Do not copy it into output.zip. The legacy read fallback remains untouched.
      await writeAtomic(join(outputDir, 'current.json'), JSON.stringify({ revision, commit, filename: fileName, artifact, launcher, ...listing, application, archive }, null, 2) + '\n');
    } catch (error) {
      onArchiveError?.(error);
    }
    return { revision, storage: 'project', artifact, ...listing, removed: [], ...(application && { application }), ...(archive && { archive }) };
  } finally {
    await Promise.allSettled([
      rm(stage, { recursive: true, force: true }),
      rm(generatedZip, { force: true }),
    ]);
  }
}

export function deliveryDirectory(root: string, runId: string, nodeId: string, delivery: SavedTaskFiles,
  kind: 'task' | 'integrated' | 'recovery'): Promise<string> {
  if (delivery.storage === 'evidence' && kind !== 'integrated') {
    return projectRunPath(root, runId, 'evidence', kind === 'recovery' ? 'recovery' : 'tasks', nodeId, delivery.revision);
  }
  if (delivery.storage === 'project') {
    return kind === 'integrated' ? projectOutputPath(root, runId, 'result', delivery.revision) :
      projectOutputPath(root, runId, kind === 'recovery' ? 'recovery' : 'tasks', nodeId, delivery.revision);
  }
  return kind === 'integrated' ? projectRunPath(root, runId, 'output', delivery.revision) :
    projectRunPath(root, runId, 'deliveries', nodeId, delivery.revision);
}

export async function deliveryFile(
  root: string, runId: string, nodeId: string, path: string, delivery: SavedTaskFiles, integrated: boolean,
): Promise<string | undefined> {
  if (!isWorkspaceFilePath(path) || !archiveSafePath(path) || fileKind(path,0)==='restricted' || !Array.isArray(delivery.files)) return undefined;
  const entry=delivery.files.find(f=>f.path===path);
  if(!entry || !Number.isSafeInteger(entry.bytes) || entry.bytes<0)return undefined;
  const directory = await deliveryDirectory(root, runId, nodeId, delivery, integrated ? 'integrated' : 'task');
  const file = await checkedEntry(directory, path);
  return file?.regular ? file.path : undefined;
}

/** Download the same filename that belonged to an existing delivery, without renaming any archive. */
export async function deliveryDownloadName(root: string | undefined, runId: string, delivery: SavedTaskFiles | undefined, title: string, generation: number): Promise<string> {
  const safe = (v: unknown): v is string => typeof v === 'string' && v.length <= 240 && /^[^/\\:"*?<>|\u0000-\u001f\u007f]+\.zip$/iu.test(v);
  if (safe(delivery?.artifact?.filename)) return delivery.artifact.filename;
  if (root && delivery?.revision) {
    try {
      const file=await projectRunPath(root,runId,'output','current.json');
      const stat=await lstat(file);
      if(stat.isFile() && stat.size <= 2*1024*1024) {
        const saved=JSON.parse(await readFile(file,'utf8')) as {revision?:string;filename?:unknown};
        if (saved.revision===delivery.revision && safe(saved.filename)) return saved.filename;
      }
    } catch { /* Missing metadata in an old journal: reconstruct the original download label. */ }
  }
  const oldTitle = title.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0,60).replace(/[. ]+$/,'') || 'Project';
  const gen = Number.isSafeInteger(generation) && generation>0 ? generation : 1;
  return '项目-'+oldTitle+'-v'+gen+'-'+(delivery?.revision || runId).replace(/[^a-z0-9]/gi,'').slice(0,10)+'.zip';
}

export function attachment(filename: string): string {
  return 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(basename(filename)).replace(/['()*]/g, (value) =>
    '%' + value.charCodeAt(0).toString(16).toUpperCase(),
  );
}
