import { it, expect, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { nodeForNpmShim, npmEntry } from '../src/probe';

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
it('keeps an ordinary Node server on its own execPath without probing', async () => {
  const accepts = vi.fn();
  expect(await nodeForNpmShim(join(tmpdir(),'dsh.cmd'), {
    executable:process.execPath, electron:false, directories:[]
  },accepts)).toBe(process.execPath);
  expect(accepts).not.toHaveBeenCalled();
});

it('uses an actual native Node for desktop npm clients, preferring the shim sibling and never relative PATH entries', async () => {
  const shim = join(tmpdir(),'npm prefix','dsh.cmd'), bin = join(tmpdir(),'System Node');
  const bundled = join(tmpdir(),'npm prefix','node.exe'), target = join(bin,'node.exe');
  const host = {executable:join(tmpdir(),'workflow-orchestrator.exe'),electron:true,directories:['.','', 'relative-bin','"'+bin+'"',bin]};
  const accepts = vi.fn(async(file:string)=>file===target);
  expect(await nodeForNpmShim(shim,host,accepts)).toBe(target);
  expect(accepts.mock.calls.flat()).toEqual([bundled,target]);
  const sibling = vi.fn(async(file:string)=>file===bundled);
  expect(await nodeForNpmShim(shim,host,sibling)).toBe(bundled);
  expect(sibling).toHaveBeenCalledTimes(1);
  await expect(nodeForNpmShim(shim,host,async()=>false)).rejects.toThrow(/系统 Node.js/);
});
