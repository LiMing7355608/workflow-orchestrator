import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { verifyArchiveIntegrity } from '../src/archive-integrity.js';
import { writeProjectZip } from '../src/project-zip.js';

it('matches the exact generated ZIP; an equal-size change no longer matches', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-zip-check-'));
  try {
    const files = join(root, 'files');
    const zip = join(root, 'delivery.zip');
    await mkdir(files);
    await writeFile(join(files, 'index.html'), '<h1>portable delivery</h1>');
    const stamp = { ...await writeProjectZip(files, zip), commit: 'a'.repeat(40) };
    const bytes = await readFile(zip);
    expect(stamp.bytes).toBe(bytes.length);
    expect(stamp.digest).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(await verifyArchiveIntegrity(zip, stamp)).toBe('matched');
    const different = Buffer.from(bytes);
    different[different.length - 1] = different[different.length - 1]! ^ 1;
    await writeFile(zip, different);
    expect(await verifyArchiveIntegrity(zip, stamp)).toBe('mismatch');
    expect(await verifyArchiveIntegrity(join(root, 'missing.zip'), stamp)).toBe('unavailable');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
