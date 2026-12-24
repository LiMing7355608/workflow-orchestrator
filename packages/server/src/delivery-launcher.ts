import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const signature = '@rem Workflow Orchestrator desktop launcher v1\r\n';

/** Switch the managed entry only after the application has been published. */
export async function updateLauncher(base: string, artifact: string): Promise<string> {
  const path = relative(base, artifact);
  const parts = path.split(/[\\/]/);
  if (!parts[0]?.startsWith('desktop-') || parts.length < 2 || !/\.exe$/i.test(path) ||
      parts.some(part => !/^[\p{L}\p{N} _.()+-]+$/u.test(part) || /[. ]$/.test(part))) {
    throw new Error('成品路径不适合创建固定启动入口。');
  }
  let current = base;
  for (const part of parts) {
    current = join(current,part);
    const info = await lstat(current);
    if (info.isSymbolicLink() || (current === artifact ? !info.isFile() || !info.size : !info.isDirectory()))
      throw new Error('未找到有效桌面程序。');
  }
  // Historical package directories retain their previously published double-click entry.
  const entry = join(base,basename(base)==='desktop-packages' ? 'start-latest.cmd' : '启动最新版.cmd');
  const previous = await lstat(entry).catch((e:NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (previous && (!previous.isFile() || previous.size > 8192 ||
      !(await readFile(entry,'utf8')).startsWith(signature))) throw new Error('保留已有的同名启动文件。');
  const tmp = entry + '.' + randomUUID();
  try {
    await writeFile(tmp, signature + '@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n' +
      'cd /d "%~dp0' + parts.slice(0,-1).join('\\') + '" || exit /b 1\r\nstart "" ".\\' + parts.at(-1) + '"\r\n',
      {flag:'wx'});
    await rename(tmp,entry);
    return entry;
  } finally {
    await rm(tmp,{force:true});
  }
}

const marker = '.workflow-desktop-managed';
const owner = 'workflow-orchestrator/desktop-v1';

async function ownedDirectory(path: string) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink() ||
      (await readFile(join(path,marker),'utf8').catch(()=>'')) !== owner)
    throw new Error('desktop-current 不是本应用管理的目录，已保留原文件。');
  return true;
}

/** Only discard the exact directory moved by this invocation, never scan sibling releases. */
export async function publishDesktop(base:string, result:import('./delivery-packager.js').PackageResult) {
  const staged = resolve(result.outputDir);
  const target = join(resolve(base),'desktop-current');
  const retired = join(resolve(base),'.replacing-'+randomUUID());
  if (dirname(staged)!==resolve(base) || !/^desktop-[a-z0-9]{1,8}-\d{14}$/i.test(relative(base,staged)) ||
      !(await lstat(staged)).isDirectory()) throw new Error('桌面包暂存目录无效。');
  function remap(file:string) {
    const local = relative(staged,file);
    if (!local || local.split(sep).includes('..') || resolve(staged,local)!==resolve(file) ||
        !resolve(file).startsWith(staged+sep)) throw new Error('成品超出本次打包目录。');
    return join(target,local);
  }
  const artifactPath=remap(result.artifactPath);
  const zipPath=result.zipPath ? remap(result.zipPath) : undefined;
  for (const file of [result.artifactPath, ...(result.zipPath?[result.zipPath]:[])]) {
    const info=await lstat(file);
    if (info.isSymbolicLink() || (info.isFile() ? !info.size : !info.isDirectory())) throw new Error('成品缺失或不可用。');
  }
  await writeFile(join(staged,marker),owner,{flag:'wx'});
  const replace=await ownedDirectory(target);
  if (replace) await rename(target,retired);
  try { await rename(staged,target); }
  catch (error) {
    if (replace) await rename(retired,target);
    throw error;
  }
  if (replace && await ownedDirectory(retired)) await rm(retired,{recursive:true,maxRetries:5,retryDelay:150});
  return {...result,artifactPath,zipPath,outputDir:target};
}
