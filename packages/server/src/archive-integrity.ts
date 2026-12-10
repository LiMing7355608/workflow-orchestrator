import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import type { SavedTaskFiles } from '@orchestrator/core';

type Stamp = NonNullable<SavedTaskFiles['archive']>;
export type IntegrityResult = 'matched' | 'mismatch' | 'unavailable';

function unchanged(a: Awaited<ReturnType<typeof lstat>>, b: Awaited<ReturnType<typeof lstat>>) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

/** Inspect the current bytes without extracting or executing them. */
export async function verifyArchiveIntegrity(path: string, expected: Stamp, signal?: AbortSignal): Promise<IntegrityResult> {
  try {
    const before = await lstat(path);
    if (!before.isFile()) return 'unavailable';
    const handle = await open(path, 'r');
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || !unchanged(before, opened)) return 'unavailable';
      if (opened.size !== expected.bytes) return 'mismatch';
      const sha = createHash('sha256');
      let bytes = 0;
      const stream = handle.createReadStream({ autoClose: false, signal });
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > expected.bytes) return 'mismatch';
        sha.update(chunk);
      }
      const after = await lstat(path);
      if (!after.isFile() || !unchanged(opened, after)) return 'unavailable';
      return bytes === expected.bytes && sha.digest('hex') === expected.digest ? 'matched' : 'mismatch';
    } finally {
      await handle.close();
    }
  } catch {
    return 'unavailable';
  }
}
