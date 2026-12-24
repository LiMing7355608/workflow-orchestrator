import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { archiveFilename, prepareLauncher } from '../src/project-launch.js';
import { writeProjectZip, archiveSafePath } from '../src/project-zip.js';

const temps:string[]=[];
async function temp(){const root=await mkdtemp(join(tmpdir(),'workflow-release-'));temps.push(root);return root;}
afterEach(async()=>{for(const p of temps.splice(0)) await rm(p,{recursive:true,force:true});});
const py=['python','python3'].find(p=>spawnSync(p,['--version'],{timeout:4000}).status===0);
it('excludes credentials and installed dependency trees even if Git tracks them',()=>{
  for(const name of ['backend/.env.local','frontend/node_modules/vite/index.js','a/secret.json','key.pem','a/.npmrc','a/service-account.json','a/token.txt','AUX.txt','foo/.git/config']) expect(archiveSafePath(name),name).toBe(false);
  expect(archiveSafePath('src/tokenizer.ts')).toBe(true);
});
it('uses a readable revision name and never overwrites an existing launch file',async()=>{
  const root=await temp(); await writeFile(join(root,'START-WINDOWS.cmd'),'original');
  const m=await prepareLauncher(root,'计算器: 迭代 2','version');expect(m.mode).toBe('unsupported');
  expect(m.launch).not.toBe('START-WINDOWS.cmd');expect(await readFile(join(root,'START-WINDOWS.cmd'),'utf8')).toBe('original');
  expect(archiveFilename('../计算器:迭代','abc-123')).toMatch(/^project-r1-[a-f0-9]{12}\.zip$/);
});
it.skipIf(!py)('preserves project paths and runs a trusted calculator from the extracted archive',async()=>{
  const root=await temp(), out=await temp(), extracted=join(out,'unpacked');await mkdir(extracted);
  await mkdir(join(root,'lib'));await writeFile(join(root,'lib','calc.py'),'def add(a,b): return a+b\n');
  await writeFile(join(root,'calculator.py'),'from lib.calc import add\nprint("CALC:", add(12,30))\n');
  const m=await prepareLauncher(root,'计算器','v1');const zip=join(out,'calculator.zip');
  await writeProjectZip(root,zip,m.macLaunch);
  execFileSync(py!,['-m','zipfile','-e',zip,extracted],{timeout:15000});
  expect(await readFile(join(extracted,'lib','calc.py'),'utf8')).toContain('def add');
  const args=process.platform==='win32'?['/d','/c',m.launch]:['workflow-launch/launch.py'];
  const result=execFileSync(process.platform==='win32'?process.env.ComSpec||'cmd.exe':py!,args,{cwd:extracted,encoding:'utf8',timeout:15000});
  expect(result).toContain('CALC: 42');
  if (process.platform === 'darwin') {
    expect(execFileSync('/bin/sh', [m.macLaunch], { cwd: extracted, encoding: 'utf8' })).toContain('CALC: 42');
    expect(execFileSync(py!, ['-c', 'import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).getinfo(sys.argv[2]).external_attr >> 16)', zip, m.macLaunch],
      { encoding: 'utf8' }).trim()).toBe(String(0o100755));
  }
}, 20_000); // Real Python extraction and launcher startup can exceed 5 s on Windows CI.
/** Controlled mutations exercise the launch path, not a model's self-reported test result. */
it.skipIf(!py)('a black-box acceptance oracle distinguishes a runnable incorrect ZIP from a correct ZIP', async()=>{
  const expectation='220';
  const observed: Array<{ variant: string; exit: number | null; actual: string; verified: boolean }> = [];
  for(const [variant, calculation] of [['intentionally-wrong','base + percent / 100'],['correct','base + base * percent / 100']] as const) {
    const root=await temp(), out=await temp(), dest=join(out,'unpacked');
    await mkdir(dest);
    await writeFile(join(root,'calculator.py'),[
      'from decimal import Decimal',
      'base, percent = map(Decimal, input().split())',
      'print('+calculation+')',
    ].join('\n')+'\n');
    const launcher=await prepareLauncher(root,'Calculator acceptance fixture','v1');
    const zip=join(out,'calculator.zip');
    await writeProjectZip(root,zip,launcher.macLaunch);
    execFileSync(py!,['-m','zipfile','-e',zip,dest],{timeout:15000});
    const run=spawnSync(process.platform==='win32' ? process.env.ComSpec||'cmd.exe' : py!,
      process.platform==='win32' ? ['/d','/c',launcher.launch] : ['workflow-launch/launch.py'],
      {cwd:dest,encoding:'utf8',timeout:15000,input:'200 10\n'});
    const actual=(run.stdout??'').trim();
    observed.push({variant,exit:run.status,actual,verified:run.status===0&&actual===expectation});
  }
  expect(observed).toEqual([
    {variant:'intentionally-wrong',exit:0,actual:'200.1',verified:false},
    {variant:'correct',exit:0,actual:'220',verified:true},
  ]);
  console.log('CALCULATOR_ACCEPTANCE_DEMO', {input:'200 + 10%',expectation,observed});
}, 45000);

const supportsFullstack=py && spawnSync(py,['-c','import fastapi, uvicorn'],{timeout:8000}).status===0;
it.skipIf(!supportsFullstack)('serves a trusted extracted fixture via real local Vite and FastAPI over loopback without opening a browser',async()=>{
  const root=await temp(), out=await temp(), dest=join(out,'unpacked'); await mkdir(dest);
  await mkdir(join(root,'frontend'));await mkdir(join(root,'backend'));
  await writeFile(join(root,'frontend','index.html'),'<title>Calculator</title>');
  await writeFile(join(root,'frontend','package.json'),'{"devDependencies":{"vite":"^6"}}');
  await writeFile(join(root,'backend','main.py'),'from fastapi import FastAPI()'.replace('()','')+'\napp = FastAPI()\n@app.get("/add")\ndef add(a:int,b:int): return a+b\n');
  const m=await prepareLauncher(root,'双进程计算器','v1');const zip=join(out,'package.zip');await writeProjectZip(root,zip,m.macLaunch);
  execFileSync(py!,['-m','zipfile','-e',zip,dest],{timeout:15000});
  const mods=join(dest,'frontend','node_modules');await mkdir(mods);
  const require=createRequire(import.meta.url);
  await symlink(dirname(require.resolve('vite/package.json')),join(mods,'vite'),process.platform==='win32'?'junction':'dir');
  const r=spawnSync(py!,[join(dest,dirname(m.docs),'launch.py'),'--smoke'],{timeout:35000,encoding:'utf8'});
  expect(r.status,r.stderr).toBe(0);expect(r.stdout.match(/HTTP 200:/g)).toHaveLength(2);
},45000);
it('recognizes only complete frontend/backend layouts and reports missing dependencies',async()=>{
  const root=await temp(); await mkdir(join(root,'backend'));await mkdir(join(root,'frontend'));
  await writeFile(join(root,'backend','requirements.txt'),'fastapi\nuvicorn\n');
  await writeFile(join(root,'backend','main.py'),'from fastapi import FastAPI\napp = FastAPI()\n');
  expect((await prepareLauncher(root,'半成品','1')).mode).toBe('unsupported');
  await writeFile(join(root,'frontend','package.json'),'{"devDependencies":{"vite":"^6"}}');
  await writeFile(join(root,'frontend','index.html'),'<title>计算器</title>');
  const m=await prepareLauncher(root,'完整项目','2');expect(m).toMatchObject({mode:'fullstack',app:'main:app'});
  if(py){const r=spawnSync(py,[join(root,m.docs,'..','launch.py'),'--check'],{encoding:'utf8'});
    expect(r.status).toBe(2);expect(r.stderr).toContain('frontend dependencies');}
});
