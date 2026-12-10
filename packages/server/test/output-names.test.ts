import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { initializeOutputName, projectOutputPath, rememberOutputNode } from '../src/project-files.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, {recursive:true,force:true}))); });
it('reserves Chinese output folders safely, distinguishes duplicate titles and never renames old files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'output-title-')); roots.push(root);
  const title = '../CON:<公告>\\夹/..'; const revision='4fca20d7-b2bd-40f8-a834-4913a48982c4';
  const old = await projectOutputPath(root,'legacy','result',revision);
  await mkdir(old,{recursive:true}); await writeFile(join(old,'old.txt'),'keep');
  await initializeOutputName(root,'new-1',title); await initializeOutputName(root,'new-2',title);
  const folder = await projectOutputPath(root,'new-1');
  expect(dirname(folder)).toBe(join(root,'workflow-output'));
  expect(basename(folder)).toMatch(/^CON 公告 夹-[a-f0-9]{16}$/);
  expect(await projectOutputPath(root,'new-2')).not.toBe(folder);
  await expect(initializeOutputName(root,'new-1',title)).rejects.toThrow();
  await rememberOutputNode(root,'new-1','node-a','写首页'); const node = await projectOutputPath(root,'new-1','tasks','node-a',revision);
  await rememberOutputNode(root,'new-1','node-a','改名后');
  expect(await projectOutputPath(root,'new-1','tasks','node-a',revision)).toBe(node);
  expect(node).toContain('写首页-'); expect(basename(node)).toMatch(/^版本-[a-f0-9]{16}$/);
  await expect(projectOutputPath(root,'new-1','tasks','../bad',revision)).rejects.toThrow();
  await expect(projectOutputPath(root,'new-1','result','../bad')).rejects.toThrow();
  expect(old).toBe(join(root,'workflow-output','legacy','result',revision));
  expect(await readFile(join(old,'old.txt'),'utf8')).toBe('keep');
});
