import { it, expect } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { npmEntry } from '../src/probe';

it('resolves npm shims without a shell in paths with spaces and rejects parent paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent cli & 测试-'));
  try {
    const shim = join(dir, 'agent.cmd');
    const entry = join(dir, 'node_modules', '@org', 'tool', 'cli');
    await mkdir(join(entry, '..'), {recursive:true});
    await writeFile(entry, 'console.log(1)');
    const wrap = (path:string) => writeFile(shim, 'SET "_prog=node"\r\n"%_prog%"  "%dp0%\\node_modules\\' + path + '" %*');
    await wrap('@org\\tool\\cli');
    expect(await npmEntry(shim)).toBe(entry);
    await wrap('..\\agent.cmd');
    expect(await npmEntry(shim)).toBeUndefined();
  } finally { await rm(dir, {recursive:true, force:true}); }
});
