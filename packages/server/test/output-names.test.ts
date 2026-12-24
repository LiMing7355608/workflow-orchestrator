import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, win32 } from 'node:path';
import { initializeResultName, initializeOutputName, projectOutputPath, projectRunPath, rememberOutputNode } from '../src/project-files.js';
import { asciiSlug, declaredVersion, readDeliveryIdentity, releaseLabel, shortIdentity } from '../src/delivery-identity.js';

const roots: string[] = [];
async function temp() { const root = await mkdtemp(join(tmpdir(), 'output-name-')); roots.push(root); return root; }
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, {recursive:true,force:true}))); });
const rev = '4fca20d7-b2bd-40f8-a834-4913a48982c4', other='4fca20d7-b2bd-40f8-a834-4913a48982c5';
it('reserves portable names concurrently without consulting the locale, clock or renaming project files', async () => {
  const root = await temp();
  const title = '类小红书APP的方案设计 试运行'.repeat(100);
  // A preexisting user folder with our exact calculated name cannot be adopted.
  const existing = join(root,'workflow-output',asciiSlug(title)+'-'+shortIdentity('run-1'));
  await mkdir(existing,{recursive:true}); await writeFile(join(existing,'保留.txt'),'旧文件');
  await Promise.all(['run-1','run-2','run-3'].map(id=>initializeOutputName(root,id,title)));
  const folders = await Promise.all(['run-1','run-2','run-3'].map(id=>projectOutputPath(root,id)));
  expect(new Set(folders).size).toBe(3);
  expect(folders[0]).toBe(existing+'-2');
  for (const value of folders) {
    const name=basename(value!);
    expect(name.length).toBeLessThanOrEqual(44);
    expect(name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)+$/);
    expect(posix.basename(name)).toBe(win32.basename(name));
    expect(dirname(value!)).toBe(join(root,'workflow-output'));
  }
  expect(await readFile(join(existing,'保留.txt'),'utf8')).toBe('旧文件');
  await rememberOutputNode(root,'run-1','node-a','写首页');
  const path = await projectOutputPath(root,'run-1','tasks','node-a',rev);
  expect(path).toBe(join(folders[0]!,'tasks','node-a-'+shortIdentity('node-a'),'rev-'+shortIdentity(rev)));
  await rememberOutputNode(root,'run-1','node-a','后续界面改名');
  expect(await projectOutputPath(root,'run-1','tasks','node-a',rev)).toBe(path);
  await expect(projectOutputPath(root,'run-1','tasks','../bad',rev)).rejects.toThrow();
  await expect(projectOutputPath(root,'run-1','result','../bad')).rejects.toThrow();
  expect(await projectOutputPath(root,'run-1','recovery','node-a',rev)).toContain('recovery');
  await Promise.all([initializeResultName(root,'run-1',rev,2,'3.1.0-rc.1+local'),initializeResultName(root,'run-1',other,2)]);
  expect(await projectOutputPath(root,'run-1','result',rev)).toBe(join(folders[0]!,'releases',releaseLabel(rev,2,'3.1.0-rc.1+local')));
  expect(await projectOutputPath(root,'run-1','result',other)).toBe(join(folders[0]!,'releases',releaseLabel(other,2)));
  // Retrying a read from a new component/process never needs the localized title or local manifest.
  expect(basename(await projectOutputPath(root,'run-1','result',rev))).toBe('v3.1.0-rc.1+local-r2-'+shortIdentity(rev));
  await initializeResultName(root,'run-1',rev,2,'3.1.0-rc.1+local');
  await expect(initializeResultName(root,'run-1',rev,9)).rejects.toThrow('不匹配');
  const occupiedRev='4fca20d7-b2bd-40f8-a834-4913a4898299';
  const releaseRoot=join(folders[0]!,'releases'),occupied=join(releaseRoot,releaseLabel(occupiedRev,2));
  await mkdir(occupied);await writeFile(join(occupied,'keep'),'mine');
  await initializeResultName(root,'run-1',occupiedRev,2);
  expect(await projectOutputPath(root,'run-1','result',occupiedRev)).toBe(occupied+'-2');
  expect(await readFile(join(occupied,'keep'),'utf8')).toBe('mine');
  await expect(initializeOutputName(root,'run-1','其他项目')).rejects.toThrow();
  await writeFile(await projectRunPath(root,'run-1','output-directory-v2.txt'),'../somewhere');
  await expect(projectOutputPath(root,'run-1')).rejects.toThrow('交付目录标识');
});
it('preserves the three historical physical layouts, release labels and original non-ASCII filenames without migration',async()=>{
  const root=await temp();
  expect(await projectOutputPath(root,'raw','result',rev)).toBe(join(root,'workflow-output','raw','result',rev));
  const titleFile=await projectRunPath(root,'old','output-title.txt');
  await mkdir(dirname(titleFile),{recursive:true}); await writeFile(titleFile,'公告 工具');
  expect(basename(await projectOutputPath(root,'old'))).toMatch(/^公告 工具-[a-f0-9]{16}$/);
  await writeFile(await projectRunPath(root,'old','output-directory.txt'),'公告 工具 (2)');
  await rememberOutputNode(root,'old','ui','写首页');
  const directory = await projectOutputPath(root,'old');
  expect(directory).toBe(join(root,'workflow-output','公告 工具 (2)'));
  const task = await projectOutputPath(root,'old','tasks','ui',rev);
  expect(task).toContain('写首页-'); expect(basename(task)).toMatch(/^版本-[a-f0-9]{16}$/);
  await initializeResultName(root,'old',rev,1);
  await initializeResultName(root,'old',other,1);
  expect(await projectOutputPath(root,'old','result',rev)).toBe(join(directory,'集成成品','V1'));
  expect(await projectOutputPath(root,'old','result',other)).toBe(join(directory,'集成成品','V1-2'));
  await mkdir(task,{recursive:true}); await writeFile(join(task,'原文.md'),'不改名');
  expect(await readFile(join(await projectOutputPath(root,'old','tasks','ui',rev),'原文.md'),'utf8')).toBe('不改名');
});
it('records only a real root manifest version, rejecting non-SemVer, nested manifests and unsafe names',async()=>{
  const root=await temp();
  for(const value of [null,'1','v1.0.0','1.02.0','1.2.3-01','1.0.0/path','1.2.3\n','release 7']) expect(declaredVersion(value)).toBeUndefined();
  for(const value of ['0.0.0','1.0.0','1.2.3-Beta.2+BUILD.02']) expect(declaredVersion(value)).toBe(value);
  const long='1.2.3-'+ 'a'.repeat(52);
  expect(declaredVersion(long)).toBe(long); expect(releaseLabel(rev,2,long)).toBe(releaseLabel(rev,2));
  expect(asciiSlug('CON')).toBe('project-con'); expect(asciiSlug('中文')).toBe('project');
  expect(asciiSlug('CRÈME / 17')).toBe('creme-17');
  await mkdir(join(root,'nested'));
  await writeFile(join(root,'nested','package.json'),'{"version":"9.9.9"}');
  expect(await readDeliveryIdentity(root)).toEqual({});
  await writeFile(join(root,'package.json'),'\uFEFF{"name":"@Acme/NoteKit","version":"2.1.0-rc.3+build.15"}');
  expect(await readDeliveryIdentity(root)).toEqual({name:'acme-notekit',version:'2.1.0-rc.3+build.15'});
  await writeFile(join(root,'package.json'),'broken');
  expect(await readDeliveryIdentity(root)).toEqual({});
});
