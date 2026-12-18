import { it, expect } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macOpenCode } from '../src/probe.js';

it.skipIf(process.platform === 'win32')('resolves executable OpenCode and rejects invalid overrides', async () => {
  const home = await mkdtemp(join(tmpdir(), 'Mac 中文 '));
  try {
    const dir = join(home, '.opencode/bin');
    await mkdir(dir, { recursive: true });
    const bin = join(dir, 'opencode');
    await writeFile(bin, '', { mode: 0o600 });
    expect(await macOpenCode(home, bin)).toBeUndefined();
    await chmod(bin, 0o700);
    expect(await macOpenCode(home)).toBe(bin);
    expect(await macOpenCode(home, bin)).toBe(bin);
    expect(await macOpenCode(home, './opencode')).toBeUndefined();
    expect(await macOpenCode(home, dir)).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
