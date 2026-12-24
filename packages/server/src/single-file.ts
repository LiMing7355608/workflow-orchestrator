import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { relative, resolve } from 'node:path';

const same = (a: BigIntStats, b: BigIntStats) =>
  a.isFile() && b.isFile() && a.nlink === 1n && b.nlink === 1n && a.ino !== 0n &&
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/** A read capability for one existing regular file. Never reopen a validated filename for streaming. */
export async function openSingleFile(path: string, expectedBytes?: number, maxBytes?: number) {
  const unavailable = () => new Error('文件身份、位置或大小无法确认。');
  if (relative(resolve(path), await realpath(path)) !== '') throw unavailable();
  const before = await lstat(path, { bigint: true });
  if (!same(before,before) ||
      expectedBytes !== undefined && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || before.size !== BigInt(expectedBytes)) ||
      maxBytes !== undefined && before.size > BigInt(maxBytes)) throw unavailable();
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await fd.stat({bigint:true});
    if (!same(before,opened) || !same(opened,await lstat(path,{bigint:true})) ||
        relative(resolve(path), await realpath(path)) !== '') throw unavailable();
    return fd;
  } catch (error) { await fd.close(); throw error; }
}
