import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { SnakeArchiveReleaseGate, SNAKE_ARCHIVE_RUN } from '../src/snake-archive-release.js';
import { projectRunPath } from '../src/project-files.js';
import { writeProjectZip } from '../src/project-zip.js';

test('fixed archive gate holds missing, stale, failed, malformed, and mismatched evidence across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archive-gate-'));
  try {
    const runId = SNAKE_ARCHIVE_RUN;
    const revision = 'a3462b37-f9ee-4ece-a994-a2117bb227ad';
    const commit = '1'.repeat(40);
    const candidate = { root, runId, revision, integrationCommit: commit };
    const output = await projectRunPath(root, runId, 'output');
    await mkdir(output, { recursive: true });
    const payload = join(root, 'payload');
    await mkdir(payload);
    await writeFile(join(payload, 'index.html'), '<h1>fixed example</h1>');
    const archive = join(output, revision + '.zip');
    await writeProjectZip(payload, archive);
    await writeFile(join(output, 'current.json'), JSON.stringify({ revision, commit }));
    const original = await readFile(archive);
    const fixed = { commit, revision, zipSha256: createHash('sha256').update(original).digest('hex') };

    const gate = new SnakeArchiveReleaseGate(fixed);
    // The test-only gate binding must never turn arbitrary fixture bytes into browser evidence.
    expect(await gate.compareFixedBehavior(candidate)).toBeUndefined();
    expect(await gate.runFixedBehavior(candidate)).toBeUndefined();
    expect(await gate.compareFixedBehavior({ ...candidate, runId: 'other' })).toBeUndefined();
    expect((await gate.inspect({ ...candidate, runId: 'other' })).status).toMatchObject({ eligible: false, status: 'disabled' });
    expect((await gate.inspect(candidate)).status.status).toBe('disabled');
    await expect(gate.apply(candidate, 'verify')).rejects.toThrow('先启用');
    expect((await gate.apply(candidate, 'enable')).status).toBe('pending');
    const reloaded = new SnakeArchiveReleaseGate(fixed);
    expect((await reloaded.inspect(candidate)).status.status).toBe('pending');
    expect(await reloaded.apply(candidate, 'verify')).toMatchObject({ status: 'passed', binding: fixed });
    const verified = await new SnakeArchiveReleaseGate(fixed).inspect(candidate);
    expect(verified.status.status).toBe('passed');
    expect(verified.bytes).toEqual(original);
    expect((await reloaded.inspect({ ...candidate, integrationCommit: '2'.repeat(40) })).status.status).toBe('blocked');
    expect((await reloaded.inspect({ ...candidate, revision: undefined })).status.status).toBe('blocked');

    const changed = Buffer.concat([original, Buffer.from('different package')]);
    await writeFile(archive, changed);
    const stale = await reloaded.inspect(candidate);
    expect(stale.status.status).toBe('stale');
    expect(stale.bytes).toBeUndefined();
    expect((await reloaded.apply(candidate, 'verify')).status).toBe('failed');
    expect((await new SnakeArchiveReleaseGate(fixed).inspect(candidate)).status.status).toBe('failed');
    await rm(archive);
    expect((await reloaded.inspect(candidate)).status.status).toBe('blocked');
    await writeFile(await projectRunPath(root, runId, 'snake-archive-release.json'), '{}');
    expect((await reloaded.inspect(candidate)).status.status).toBe('blocked');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
