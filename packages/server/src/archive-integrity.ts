import { createHash } from 'node:crypto';
import { lstat, type FileHandle } from 'node:fs/promises';
import type { SavedTaskFiles } from '@orchestrator/core';
import { openSingleFile } from './single-file.js';

type Stamp = NonNullable<SavedTaskFiles['archive']>;
export type IntegrityResult = 'matched' | 'mismatch' | 'unavailable';

export function validArchiveStamp(stamp: Stamp, commit?: string) {
  return stamp.algorithm === 'sha256' && /^[a-f0-9]{64}$/.test(stamp.digest) &&
    /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(stamp.commit) && (!commit || stamp.commit === commit) &&
    Number.isSafeInteger(stamp.bytes) && stamp.bytes > 0 && stamp.bytes < 0xffffffff;
}

// Read positionally. Keep the same descriptor at offset zero for Fastify and
// avoid buffering an entire release or reopening a path after verification.
export async function verifyOpenArchive(path: string, handle: FileHandle, expected: Stamp,
  signal?: AbortSignal): Promise<IntegrityResult> {
  try {
    const start = await handle.stat({ bigint: true });
    if (!start.isFile() || start.nlink !== 1n || !validArchiveStamp(expected)) return 'unavailable';
    if (Number(start.size) !== expected.bytes) return 'mismatch';
    const sha = createHash('sha256');
    const chunk = Buffer.allocUnsafe(Math.min(expected.bytes, 256 * 1024));
    for (let position = 0; position < expected.bytes;) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, expected.bytes - position), position);
      if (!bytesRead) return 'mismatch';
      sha.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }
    const end = await lstat(path, { bigint: true });
    if (signal?.aborted || !end.isFile() || end.nlink !== 1n || start.dev !== end.dev || start.ino !== end.ino ||
        start.size !== end.size || start.mtimeNs !== end.mtimeNs || start.ctimeNs !== end.ctimeNs) return 'unavailable';
    return sha.digest('hex') === expected.digest ? 'matched' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}

export async function verifyArchiveIntegrity(path: string, expected: Stamp, signal?: AbortSignal): Promise<IntegrityResult> {
  const handle = await openSingleFile(path).catch(() => undefined);
  if (!handle) return 'unavailable';
  try {
    return await verifyOpenArchive(path, handle, expected, signal);
  } finally {
    await handle.close();
  }
}
