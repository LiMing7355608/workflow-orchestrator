import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const signature = '@rem Workflow Orchestrator desktop launcher v1\r\n';

/** Switch only a managed entry. Locked/running binaries remain usable until the next launch. */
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
  const entry = join(base,'启动最新版.cmd');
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
