import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, parse, relative, resolve, sep } from 'node:path';

const same = (a: BigIntStats, b: BigIntStats) =>
  a.isFile() && b.isFile() && a.nlink === 1n && b.nlink === 1n && a.ino !== 0n &&
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** Windows may return TEMP in native DOS 8.3 spelling (RUNNER~1). Expanding an actual
 * short name must not turn into permission to follow a link or junction. Only components
 * that have a short-name spelling may differ, and the entire alias chain must be ordinary. */
async function physicalFilePath(path: string): Promise<string> {
  const logical=resolve(path), physical=await realpath(logical);
  if(relative(logical,physical)==='')return physical;
  const reject=()=>new Error('文件身份、位置或大小无法确认。');
  if(process.platform!=='win32')throw reject();
  const a=parse(logical).root,b=parse(physical).root;
  const names=logical.slice(a.length).split(sep).filter(Boolean);
  const actual=physical.slice(b.length).split(sep).filter(Boolean);
  if(relative(a,b)!=='' || names.length!==actual.length)throw reject();
  let current=a;
  for(const [i,name] of names.entries()){
    if(name.toLowerCase()!==actual[i]!.toLowerCase() && !/^[^~]+~[1-9][0-9]*(?:\.[^.]+)?$/i.test(name))throw reject();
    current=join(current,name);
    const st=await lstat(current);
    if(st.isSymbolicLink() || (i!==names.length-1 && !st.isDirectory()))throw reject();
  }
  return physical;
}
/** A read capability for one existing regular file. Never reopen a validated filename for streaming. */
export async function openSingleFile(path: string, expectedBytes?: number, maxBytes?: number) {
  const unavailable = () => new Error('文件身份、位置或大小无法确认。');
  const physical=await physicalFilePath(path);
  const before = await lstat(path, { bigint: true });
  if (!same(before,before) ||
      expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || before.size !== BigInt(expectedBytes)) ||
      maxBytes !== undefined && before.size > BigInt(maxBytes)) throw unavailable();
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await fd.stat({bigint:true});
    if (!same(before,opened) || !same(opened,await lstat(path,{bigint:true})) ||
        relative(physical,await physicalFilePath(path)) !== '') throw unavailable();
    return fd;
  } catch (error) { await fd.close(); throw error; }
}
