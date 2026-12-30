import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGzip } from 'node:zlib';
import { z } from 'zod';
import { asciiSlug, declaredVersion } from './delivery-identity.js';
import { preparedRuntime, type Prepared } from './app-runtime-prepared.js';
import { projectRunPath } from './project-files.js';
import { openSingleFile } from './single-file.js';
import { runtimeArchive } from './release-contract.js';
import { verifiedDesktopShell } from './verified-desktop-shell.js';
import type { PackageDeliveryOptions, PackagePlan, PackageResult } from './delivery-packager.js';

const sh = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const exec = promisify(execFile);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
type Stamp = Parameters<typeof runtimeArchive>[1];
export type NativePackSelection = { root:string; id:string; revision:string; commit:string; stamp:Stamp };
type Engine = { dir:string; exe:string; version:string };
type Pins = [string,string][];
type Sample = { seed:number; asOf:string; hash:string; counts:Record<string,number> };
export type VerifiedDesktopInputs = { fingerprint:string; files:Prepared['files']; python:string; pins:Pins; engine:Engine; id:string; commit:string; sample?:Sample; launcher?:'deployment/trial/launch.py'|'deployment/candidate/launch.py'|'showcase_start.py'; indexFile?:'frontend/dist/index.html'|'dist/index.html'; reproducibleDemo?:true };
const pythonProbe = [
 'import sys, importlib.metadata as md, json, sqlite3',
 'pins=json.loads(sys.argv[1])',
 'assert sys.version_info >= (3,11) and sys.version_info < (4,0) and pins and all(md.version(n)==v for n,v in pins)',
 'print("READY")',
].join('\n');
const engineCore = ['chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','ffmpeg.dll','icudtl.dat','libEGL.dll','libGLESv2.dll','LICENSE','LICENSES.chromium.html','resources.pak','snapshot_blob.bin','v8_context_snapshot.bin','version'];
const optionalEngine = ['dxcompiler.dll','dxil.dll','vulkan-1.dll','vk_swiftshader.dll','vk_swiftshader_icd.json','chrome_crashpad_handler.exe'];
async function regular(path:string) {
 try {const st=await lstat(path);return st.isFile()&&!st.isSymbolicLink()&&st.size>0;}catch{return false;}
}
async function electronEngine(): Promise<Engine|undefined> {
 // Origins are the trusted host executable or server's installed dependencies; never resolve a project-supplied engine.
 const available:string[]=[];
 if(process.versions.electron && /\.exe$/i.test(process.execPath))available.push(process.execPath);
 try{const req=createRequire(import.meta.url),pkg=req.resolve('electron/package.json');available.push(join(dirname(pkg),'dist','electron.exe'));}catch{ /* packaged Workbench has no dev deps */ }
 for(const original of available){try{
   const exe=await realpath(original),dir=dirname(exe);
   if(!await regular(exe) || !(await Promise.all(engineCore.map(n=>regular(join(dir,n))))).every(Boolean))continue;
   const version=(await readFile(join(dir,'version'),'utf8')).trim();if(!/^\d+\.\d+\.\d+$/.test(version))continue;
   if(!(await lstat(join(dir,'locales'))).isDirectory() || !await regular(join(dir,'locales','en-US.pak')))continue;
   return {exe,dir,version};
 }catch{/* try the next trusted origin */}}
}
function pinsFor(data:Buffer|undefined):Pins|undefined {
 if(!data||data.length>8192)return;
 const lines=data.toString('utf8').split(/\r?\n/).map(l=>l.replace(/#.*/,'').trim()).filter(Boolean);
 if(!lines.length||lines.length>65)return;
 const pins:Pins=[];for(const line of lines){const m=/^([a-zA-Z][a-zA-Z0-9._-]{0,79})==([0-9][0-9A-Za-z._+-]{0,39})$/.exec(line);if(!m)return;pins.push([m[1]!,m[2]!]);}return pins;
}
function envFor(py:string) {
 const env:NodeJS.ProcessEnv={};for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','ProgramFiles','ProgramW6432','ProgramFiles(x86)','HOMEDRIVE','HOMEPATH'])if(process.env[key])env[key]=process.env[key];
 env.PATH=[dirname(py),join(process.env.SystemRoot??'C:\\Windows','System32')].join(';');env.NO_PROXY='127.0.0.1,localhost';return env;
}
// An optional fixed regeneration contract. No shell command/path supplied in a report is ever evaluated.
function reviewedSample(source:Map<string,Buffer>,prepared:Prepared):Sample|undefined {
 const file=source.get('reports/trial/data-experiments.json');
 if(!file||!prepared.files.has('experiments/data/generate_trial.py')||!prepared.files.has('experiments/data/common.py'))return;
 let data:unknown;try{data=JSON.parse(file.toString('utf8'));}catch{return;}
 const count=z.number().int().min(0).max(2_000_000);
 const parsed=z.object({reportId:z.literal('trial-data-experiments'),generation:z.object({defaultSeed:z.number().int().min(0).max(2147483647),candidateCutoffAt:z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/),scale:z.object({book:count,copy:count,reader:count,loan:count})}),seedRuns:z.array(z.object({contentHash:sha})).min(2),reproducibility:z.object({allEqual:z.literal(true)})}).safeParse(data);
 if(!parsed.success)return;
 const {generation,seedRuns}=parsed.data;
 if(!seedRuns.every(r=>r.contentHash===seedRuns[0]!.contentHash))throw Error('已评审的模拟数据校验记录不一致。');
 return {seed:generation.defaultSeed,asOf:generation.candidateCutoffAt,counts:generation.scale,hash:seedRuns[0]!.contentHash};
}
// Generated assets can be newer than an old engineering scan. In that case only the
// exact package already approved on the preview path is eligible, not a new self-signed manifest.
export async function reviewedDesktopAssets(source:Map<string,Buffer>,raw:Pick<Prepared,'files'|'fingerprint'>,sel:NativePackSelection) {
 const generated=[...raw.files].filter(([n])=>n.startsWith('frontend/dist/'));
 if(generated.length&&generated.every(([n,b])=>source.get(n)?.equals(b)))return true;
 try{const proof=source.get('deployment/trial/evidence/browser/static-scan-package.json');
   if(proof&&proof.length<1024*1024){
    const scan=z.object({status:z.literal('pass'),violations:z.array(z.unknown()).max(0),files:z.array(z.object({path:z.string(),bytes:z.number().int(),sha256:sha})).max(4096)}).parse(JSON.parse(proof.toString('utf8')));
    const files=scan.files.filter(f=>f.path.startsWith('frontend/dist/'));const checks=new Map(files.map(f=>[f.path,f]));
    if(generated.length&&checks.size===files.length&&checks.size===generated.length&&generated.every(([n,b])=>{const r=checks.get(n);return r?.bytes===b.length&&r.sha256===sh(b);}))return true;
   }
 }catch{/* fall back to the current exact local user's review binding */}
 try{
   const fd=await openSingleFile(await projectRunPath(sel.root,sel.id,'native-preview-binding.json'),undefined,4096);
   let rawBinding;try{rawBinding=JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}
   return rawBinding?.schema==='workflow-native-preview-binding/v1' && rawBinding.runId===sel.id&&rawBinding.revision===sel.revision&&rawBinding.commit===sel.commit&&rawBinding.archiveSha256===sel.stamp.digest&&rawBinding.packageFingerprint===raw.fingerprint&&typeof rawBinding.enabled==='boolean';
 }catch{return false;}
}
const unsupported=(reason:string):PackagePlan=>({supported:false,strategy:'unsupported',strategyLabel:'本机试运行包暂不能打包',mode:'fullstack',reason});
export async function inspectVerifiedDesktop(sel:NativePackSelection):Promise<{plan:PackagePlan;native?:VerifiedDesktopInputs}|undefined>{
 const source=await runtimeArchive(await projectRunPath(sel.root,sel.id,'output',sel.revision+'.zip'),sel.stamp,sel.commit);
 const recipe=await preparedRuntime(source,sel.id,sel);
 if(!recipe)return;
 const raw=recipe.native;
 if(!raw)return {plan:unsupported(recipe.plan.blockers[0]??'需要唯一且可核验的当前版本试运行包。')};
 if(!await reviewedDesktopAssets(source,raw,sel))return {plan:unsupported('前端构建未与当前归档或已确认的本机预览对应；请先核对此版预览，再刷新打包。')};
 if(process.platform!=='win32'||process.arch!=='x64')return {plan:unsupported('此试运行包目前支持 Windows x64 桌面打包。')};
 const engine=await electronEngine();if(!engine)return {plan:unsupported('找不到工作台自带的完整 Electron 引擎；请在 Windows 桌面工作台内重新打包。')};
 const pins=pinsFor(raw.files.get('backend/requirements.txt'));if(!pins||!raw.python)return {plan:unsupported('需要本机 Python 3.11+ 和明确锁定版本的 Python 依赖。')};
 try{const probe=await exec(raw.python,['-B','-E','-P','-X','utf8','-c',pythonProbe,JSON.stringify(pins)],{windowsHide:true,timeout:4000,cwd:dirname(raw.python),env:envFor(raw.python),maxBuffer:4096});if(probe.stdout.trim()!=='READY')throw Error();}
 catch{return {plan:unsupported('本机 Python 3.11+ 或交付锁定依赖未满足：'+pins.map(p=>p.join('==')).join('、')+'。不会自动安装。')};}
 const sample=reviewedSample(source,raw);
 return {plan:{supported:true,strategy:'verified-windows',strategyLabel:'Windows 桌面应用 · 离线打包 · 需本机 Python 及锁定依赖',mode:'fullstack',packageFingerprint:raw.fingerprint},
   native:{files:raw.files,python:raw.python,pins,engine,id:sel.id,commit:sel.commit,fingerprint:raw.fingerprint,sample}};
}
// New source variants are supplied only by an integrity-verified original candidate
// or an explicit subsequent showcase manifest. The entry choices are fixed, not user commands.
export async function inspectOfflineDesktop(files:Map<string,Buffer>, options:{python:string;id:string;commit:string;fingerprint:string;launcher:NonNullable<VerifiedDesktopInputs['launcher']>;indexFile:NonNullable<VerifiedDesktopInputs['indexFile']>;reproducibleDemo?:true}):Promise<{plan:PackagePlan;native?:VerifiedDesktopInputs}>{
 if(process.platform!=='win32'||process.arch!=='x64')return {plan:unsupported('当前支持 Windows x64。')};
 if(!files.has(options.launcher)||!files.has(options.indexFile))return {plan:unsupported('固定启动入口或首页缺失。')};
 const engine=await electronEngine(),pins=pinsFor(files.get('backend/requirements.txt'));
 if(!engine||!pins||!options.python)return {plan:unsupported('需要工作台自带 Electron 引擎、本机 Python 3.11+ 和锁定依赖。')};
 try{const probe=await exec(options.python,['-B','-E','-P','-X','utf8','-c',pythonProbe,JSON.stringify(pins)],{windowsHide:true,timeout:6500,cwd:dirname(options.python),env:envFor(options.python),maxBuffer:4096});if(probe.stdout.trim()!=='READY')throw Error();}
 catch{return {plan:unsupported('本机 Python 或锁定依赖未满足：'+pins.map(p=>p.join('==')).join('、')+'；不会自动安装。')};}
 return {plan:{supported:true,strategy:'verified-windows',strategyLabel:'Windows 桌面 EXE · 离线 · 本机 Python',mode:'fullstack',packageFingerprint:options.fingerprint},
 native:{files,pins,engine,...options}};
}
export async function packageVerifiedDesktop(opts:PackageDeliveryOptions, native:VerifiedDesktopInputs):Promise<PackageResult>{
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('需要 Windows x64。');
 const {outputBaseDir,revision,title,signal,onLog}=opts;signal.throwIfAborted();
 const safeTitle=title.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,140)||'本机桌面应用';
 let version='0.0.0';try{version=declaredVersion(JSON.parse(native.files.get('frontend/package.json')!.toString('utf8')).version)??version;}catch{/* use shell version only */}
 const slug=asciiSlug(safeTitle.split(/[—–·]/)[0]??safeTitle,'workflow-app');
 const short=revision.replace(/[^a-z0-9]/gi,'').slice(0,8);
 const indexFile=native.indexFile??'frontend/dist/index.html',launcher=native.launcher??'deployment/trial/launch.py';
 if(!short||!native.files.has(indexFile)||!native.files.has(launcher))throw Error('交付版本或首页缺失。');
 await mkdir(outputBaseDir,{recursive:true});
 const scratch=await mkdtemp(join(outputBaseDir,'.verified-package-'));const staged=join(scratch,'stage'),appFolder=slug+'-win32-x64';
 const dest=join(staged,appFolder),resources=join(dest,'resources'),shell=join(resources,'app'),payload=join(resources,'payload');
 try{
   await mkdir(shell,{recursive:true});await mkdir(payload);
   onLog('打包','使用工作台自带的 Electron '+native.engine.version+' 和核验后的离线快照；不会运行 npm 或下载。');
   const {dir,exe}=native.engine;const engineNames=[...engineCore];for(const n of optionalEngine)if(await regular(join(dir,n)))engineNames.push(n);
   for(const n of engineNames){signal.throwIfAborted();await copyFile(join(dir,n),join(dest,n));}
   await mkdir(join(dest,'locales'));for(const lang of await readdir(join(dir,'locales'))){if(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?\.pak$/i.test(lang)&&await regular(join(dir,'locales',lang)))await copyFile(join(dir,'locales',lang),join(dest,'locales',lang));}
   const binary=join(dest,slug+'.exe');await copyFile(exe,binary);
   const files:[string,Buffer][]=[...native.files.entries()];
   const rows=files.map(([path,b])=>({path,bytes:b.length,sha256:sh(b)}));
   for(const [name,b] of files){signal.throwIfAborted();const f=join(payload,...name.split('/'));await mkdir(dirname(f),{recursive:true});await writeFile(f,b,{flag:'wx'});}
   let seed:undefined|{sha256:string;bytes:number;contentHash:string;counts:Record<string,number>};
   if(native.sample){
     onLog('模拟数据','正在从已评审生成器重建试运行数据；不读取正在使用的数据库。');
     const db=join(scratch,'simulation.db'),receipt=join(scratch,'generated.json'),s=native.sample;
     // Run only the fixed, archived module on immutable-by-construction staged files; no command text or paths from the report.
     const run='import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module("experiments.data.generate_trial",run_name="__main__",alter_sys=True)';
     await exec(native.python,['-B','-E','-P','-X','utf8','-c',run,payload,'--seed',String(s.seed),'--as-of',s.asOf,'--output',db,'--json-out',receipt],{cwd:scratch,env:envFor(native.python),signal,windowsHide:true,timeout:900_000,maxBuffer:512*1024});
     const actual=JSON.parse(await readFile(receipt,'utf8'));const counts=actual.rowCounts??actual.coreCounts;
     if(actual.contentHash!==s.hash||Object.entries(s.counts).some(([k,v])=>counts?.[k]!==v))throw Error('重建的模拟库与此归档的复算证据不一致，未发布。');
     const bytes=(await stat(db)).size;if(bytes<=0||bytes>1_500_000_000)throw Error('模拟库体积超出支持范围。');
     const gz=createGzip({level:5}),digest=createHash('sha256');gz.on('data',b=>digest.update(b));
     await pipeline(createReadStream(db),gz,createWriteStream(join(payload,'seed.db.gz'),{flags:'wx'}),{signal});
     seed={sha256:digest.digest('hex'),bytes,contentHash:s.hash,counts:s.counts};
     onLog('模拟数据','复算通过：'+s.counts.loan+' 笔模拟借阅；每个安装实例使用独立数据库。');
   }
   signal.throwIfAborted();
   const config={schema:1,appId:'run-'+sh(native.id).slice(0,20),title:safeTitle,revision,commit:native.commit,packageFingerprint:native.fingerprint,pins:native.pins,pythonProbe,files:rows,indexSha:sh(native.files.get(indexFile)!),launcher,indexFile,reproducibleDemo:native.reproducibleDemo===true,seed};
   await writeFile(join(shell,'package.json'),JSON.stringify({name:'workspace-'+slug,productName:safeTitle,version,main:'main.cjs'}));
   await writeFile(join(shell,'main.cjs'),verifiedDesktopShell);await writeFile(join(shell,'release.json'),JSON.stringify(config));
   await writeFile(join(dest,'README.txt'),'\uFEFF'+safeTitle+'\r\n双击 '+slug+'.exe 启动。请复制整个文件夹，不要单独移动 EXE。\r\nWindows x64；自带离线 Electron 窗口，需要本机 Python 3.11+ 及这些已安装版本：'+native.pins.map(p=>p.join('==')).join('、')+'。\r\n不包含 Python 安装器，不需要 npm，不联网安装。使用独立端口和用户数据目录，不读取原试运行的数据库。'+(seed?'首次启动将导入经过复算的模拟数据。':native.reproducibleDemo?'每次开启独立展示实例，首次生成模拟数据，不修改原交付。':'首次启动按原项目的离线夹具初始化。')+'\r\n');
   const outputDir=join(outputBaseDir,'desktop-'+short+'-'+new Date().toISOString().replace(/[-:T]/g,'').slice(0,14));await rename(staged,outputDir);
   onLog('打包','已生成 Windows x64 桌面程序与离线资源；请保留整个程序目录。');
   return {strategy:'verified-windows',outputDir,artifactPath:join(outputDir,appFolder,basename(binary)),artifactKind:'exe'};
 }finally{
   if(relative(resolve(outputBaseDir),scratch).startsWith('.verified-package-')&&dirname(scratch)===resolve(outputBaseDir))await rm(scratch,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
 }
}
