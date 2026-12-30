import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { projectOutputPath } from './project-files.js';
import { archiveSafePath } from './project-zip.js';
import { staticAssets, preflightPage } from './app-runtime-http.js';
import { inspectPython } from './app-runtime-environment.js';
import type { Recipe } from './app-runtime-plan.js';

const launcher = 'deployment/trial/launch.py';
const fixed = ['app/main.py','backend/main.py','backend/requirements.txt','frontend/package.json','frontend/package-lock.json',launcher,
  'deployment/trial/start.bat','deployment/trial/stop.bat'];
const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const schema = z.object({schemaVersion:z.literal(1),kind:z.literal('trial-offline-package'),
  destination:z.string().max(4096),fileCount:z.number().int().min(9).max(500),
  files:z.array(z.object({path:z.string().max(512),bytes:z.number().int().nonnegative().max(16*1024*1024),sha256:z.string().regex(/^[a-f0-9]{64}$/)})).max(500)});
const fold=(p:string)=>process.platform==='win32'?p.toLowerCase():p;
export type Prepared = {dir:string; fingerprint:string; files:Map<string,Buffer>; python:string; assets:Map<string,Buffer>; attachOnly?:Identity; launcher?:'deployment/candidate/launch.py'|'showcase_start.py'; isolateOnly?:true; showcase?:true; };
export type Identity={pid:number;port:number;created:string};
function same(a:string,b:string){return fold(resolve(a))===fold(resolve(b));}
async function regular(root:string, name:string, max:number) {
  if (!archiveSafePath(name)) throw Error('unsafe');
  let parent=root;
  for(const part of name.split('/')){
    parent=join(parent,part);
    const st=await lstat(parent); if(st.isSymbolicLink())throw Error('link');
  }
  const st=await lstat(parent);if(!st.isFile()||st.nlink!==1||st.size>max||!same(await realpath(parent),parent))throw Error('file');
  const data=await readFile(parent);if(data.length!==st.size)throw Error('changed');
  return data;
}
function nativeProfile(source:Map<string,Buffer>) {
  const text=(p:string)=>source.get(p)?.toString('utf8')??'';
  return fixed.every(p=>source.has(p)) && /FastAPI\s*\(/.test(text('app/main.py')) &&
    /def\s+(?:create_app|__getattr__)\s*\(/.test(text('app/main.py')) &&
    /(?:uvicorn\.run|uvicorn\.Server)\s*\(/.test(text(launcher)) &&
    ['--app-root','--db','--host','--port','--no-browser'].every(arg=>text(launcher).includes(arg));
}
const generated = (p:string)=>p.startsWith('frontend/dist/');
const aliases:Record<string,string>={'start.bat':'deployment/trial/start.bat','stop.bat':'deployment/trial/stop.bat','RUNBOOK.md':'deployment/trial/runbook.md'};
async function validate(dir:string, source:Map<string,Buffer>, selection:{revision:string;commit:string;stamp:{digest:string}}):Promise<Omit<Prepared,'python'>> {
  if(!(await lstat(dir)).isDirectory() || !same(await realpath(dir),dir))throw Error('dir');
  const manifest=await regular(dir,'package-manifest.json',512*1024);
  const m=schema.parse(JSON.parse(manifest.toString()));
  if (m.fileCount!==m.files.length || !same(m.destination,dir))throw Error('manifest mismatch');
  const files=new Map<string,Buffer>();let total=0;const seen=new Set<string>();
  for(const row of m.files){
    const name=row.path,key=name.normalize('NFC').toLowerCase();
    if(seen.has(key)||!archiveSafePath(name))throw Error('manifest path');
    seen.add(key);
    const bytes=await regular(dir,name,row.bytes);
    if(bytes.length!==row.bytes||sum(bytes)!==row.sha256||(total+=bytes.length)>64*1024*1024)throw Error('manifest bytes');
    const expected=source.get(aliases[name]??name);
    if (!generated(name) && (!expected||!expected.equals(bytes)))throw Error('source mismatch');
    files.set(name,bytes);
  }
  if (![...fixed,'start.bat','stop.bat','frontend/dist/index.html'].every(p=>files.has(p)))throw Error('missing launch files');
  // Native package is an executable snapshot. Reject any extra importable or
  // unmanifested files in its source/resource trees, including symlinks.
  let visited=0;
  async function walk(prefix:string) {
    for (const item of await readdir(join(dir,prefix),{withFileTypes:true})){
      if(++visited>2000)throw Error('too many');
      const p=prefix+item.name;
      if(item.isSymbolicLink())throw Error('symlink');
      if(item.isDirectory())await walk(p+'/');
      else if(!item.isFile()||!files.has(p))throw Error('unexpected package file');
    }
  }
  for(const name of ['app','backend','contracts','deployment','docs','experiments','frontend']){
    if([...files.keys()].some(p=>p.startsWith(name+'/')))await walk(name+'/');
  }
  // For project scripts that import modules at the app root, reject extra
  // executable entries. User data, runtime logs and text reports are not code.
  for (const item of await readdir(dir,{withFileTypes:true})) {
    if(item.isSymbolicLink())throw Error('package root link');
    if(item.isDirectory() && !['app','backend','contracts','deployment','docs','experiments','frontend','logs','data'].includes(item.name))throw Error('untracked import directory');
    if(item.isFile()&&!files.has(item.name)&&item.name!=='package-manifest.json'&&!/\.(?:md|txt)$/i.test(item.name))throw Error('unexpected root file');
  }
  const assets=staticAssets(files,'frontend/dist/');
  if(preflightPage(assets))throw Error('invalid frontend');
  const fingerprint=sum(Buffer.from(JSON.stringify([selection.revision,selection.commit,selection.stamp.digest,sum(manifest),dir])));
  return {dir,files,assets,fingerprint};
}
export async function preparedRuntime(source:Map<string,Buffer>, id:string, selection:{root:string;revision:string;commit:string;stamp:{digest:string}}):Promise<Recipe|undefined>{
  if(!nativeProfile(source))return;
  const plan:Recipe['plan']={kind:'fullstack', requirements:['本机离线试运行包 · 前端已构建 · 使用原项目启动入口 · 不联网安装依赖'],
    blockers:[],commands:['原交付包 start.bat / deployment/trial/launch.py · 127.0.0.1 · no-browser'],
    environment:{platform:process.platform==='win32'?'Windows':process.platform,tools:[]}};
  let candidates: Awaited<ReturnType<typeof validate>>[]=[];
  try {
    const selected=await projectOutputPath(selection.root,id,'result',selection.revision), parent=dirname(selected);
    // Never use a request-supplied path or a package manifest's arbitrary destination.
    const entries=await readdir(parent,{withFileTypes:true});
    if(entries.length>1000)throw Error('too many');
    for(const entry of entries){
      if(!entry.isDirectory()||entry.isSymbolicLink()||entry.name===basename(selected))continue;
      const dir=join(parent,entry.name);
      try{ candidates.push(await validate(dir,source,selection)); }catch{/* not the verified package */}
      if(candidates.length>1)break;
    }
  }catch{/* no prepared package in the selected release directory */}
  if(candidates.length!==1){
    plan.blockers.push(candidates.length>1?'存在多个与此版相符的本机运行包，请先确定唯一试运行包。':'已识别单进程 FastAPI + 前端的一键启动交付；需先使用此版本的一键打包方案生成带清单的试运行包，确保配置和前端构建与当前归档吻合。');
    return {plan};
  }
  const {python,tool}=await inspectPython();
  plan.environment.tools.push(tool,{id:'static',status:'ready',detail:'本机包清单及原始归档代码已核对；前端资源可用。'});
  if(!python && !await findPreparedProcess(candidates[0]!.dir))plan.blockers.push('未找到可运行本机试运行包的 Python，请先检查环境。');
  const native={...candidates[0]!,python};
  plan.preparedFingerprint=native.fingerprint;
  return {plan,native};
}

// Read-only process identity check. PID, listening port and full command line
// must all match the validated package; logs, request URL and PID files alone
// are never sufficient to connect a local service.
async function windowsIdentity(pid:number,dir:string,entry:string=launcher):Promise<Identity|undefined>{
  if(process.platform!=='win32' || !Number.isSafeInteger(pid)||pid<1||pid>0x7fffffff)return;
  const ps=join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const script='$ErrorActionPreference="Stop";$p=Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'";if(!$p){exit 1};'+
    '$ports=@(Get-NetTCPConnection -State Listen -OwningProcess '+pid+' -ErrorAction Stop);'+
    'if($ports.Count -ne 1 -or $ports[0].LocalAddress -ne "127.0.0.1"){exit 1};'+
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[pscustomobject]@{cmd=$p.CommandLine;exe=$p.ExecutablePath;created=$p.CreationDate.ToUniversalTime().ToString("o");port=$ports[0].LocalPort}|ConvertTo-Json -Compress';
  try {
    const {stdout}=await promisify(execFile)(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:5000,maxBuffer:16*1024});
    const row=z.object({cmd:z.string().max(12000),exe:z.string(),created:z.string(),port:z.number().int().min(1024).max(65535)}).parse(JSON.parse(stdout.trim()));
    const args=Array.from(row.cmd.matchAll(/"([^"]*)"|([^\s"]+)/g),m=>m[1]??m[2]!);
    if(!same(args.shift()??'',row.exe)||!/^python(?:3(?:\.\d+)?)?\.exe$/i.test(basename(row.exe)))return;
    while(['-B','-I','-u','-P'].includes(args[0]??''))args.shift();
    if(!args.length||!same(args.shift()!,join(dir,entry)))return;
    const expected=['--app-root',dir,'--db',join(dir,'data/library.db'),...(entry==='showcase_start.py'?[]:['--host','127.0.0.1']),'--port',String(row.port)];
    if(args.length!==expected.length+1||args.at(-1)!=='--no-browser'||
      expected.some((v,i)=>i===1||i===3?!same(args[i]??'',v):args[i]!==v))return;
    return {pid,port:row.port,created:row.created};
  }catch{return;}
}
async function posixIdentity(pid:number,dir:string,entry:string=launcher):Promise<Identity|undefined>{
  if(process.platform==='win32' || !Number.isSafeInteger(pid)||pid<1||pid>0x7fffffff)return;
  const psBin=process.platform==='darwin'?'/bin/ps':'ps';
  const lsofBin=process.platform==='darwin'?'/usr/sbin/lsof':'lsof';
  try{
    const [{stdout:startedRaw},{stdout:argsRaw},{stdout:lsofRaw}]=await Promise.all([
      promisify(execFile)(psBin,['-ww','-o','lstart=','-p',String(pid)],{timeout:5000,maxBuffer:4096}),
      promisify(execFile)(psBin,['-ww','-o','args=','-p',String(pid)],{timeout:5000,maxBuffer:16*1024}),
      promisify(execFile)(lsofBin,['-nP','-a','-p',String(pid),'-iTCP','-sTCP:LISTEN','-Fn'],{timeout:5000,maxBuffer:16*1024}),
    ]);
    const created=startedRaw.trim(), cmd=argsRaw.trim();
    if(!created||!cmd)return;
    const ports=lsofRaw.split(/\r?\n/).filter(l=>l.startsWith('n')).map(l=>l.slice(1).trim());
    if(ports.length!==1)return;
    const match=/^127\.0\.0\.1:(\d{4,5})$/.exec(ports[0]!);
    if(!match)return;
    const port=Number(match[1]);
    if(!Number.isInteger(port)||port<1024||port>65535)return;
    const scriptPath=join(dir,entry);
    const expected=['--app-root',dir,'--db',join(dir,'data/library.db'),...(entry==='showcase_start.py'?[]:['--host','127.0.0.1']),'--port',String(port),'--no-browser'].join(' ');
    const idx=cmd.indexOf(scriptPath+' '+expected);
    if(idx<0 || idx+scriptPath.length+1+expected.length!==cmd.length)return;
    const head=cmd.slice(0,idx).trim().split(/\s+/);
    while(head.length>1 && ['-B','-I','-u','-P'].includes(head.at(-1)??''))head.pop();
    const exe=head.join(' ');
    if(!/^python(?:3(?:\.\d+)?)?$/i.test(basename(exe)))return;
    return {pid,port,created};
  }catch{return;}
}
export async function findPreparedProcess(dir:string,entry:string=launcher) {
  try{
    const p=(await regular(dir,'logs/app.pid',24)).toString().trim();
    if(!/^[1-9]\d{0,9}$/.test(p))return;
    const probe=process.platform==='win32'?windowsIdentity:posixIdentity;
    return probe(Number(p),dir,entry);
  }catch{return;}
}
export function guardPreparedProcess(dir:string,id:Identity, hooks={probe:process.platform==='win32'?windowsIdentity:posixIdentity,alive:(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}},now:Date.now},entry:string=launcher){
  // id was acquired from the OS immediately before this gate. Do not place
  // a slow Windows CIM query on the latency-critical API request path. Hold
  // only a short-lived identity, refresh it in the background, and fail
  // closed on any death, ownership drift, probe error or expired receipt.
  let pending:Promise<void>|undefined,checked=hooks.now(),valid=true;
  return async()=>{
    if(!hooks.alive(id.pid))valid=false;
    if(!valid || hooks.now()-checked>10_000)return false;
    if(!pending && hooks.now()-checked>4000) {
      pending=hooks.probe(id.pid,dir,entry).then(now=>{
        if(now?.created!==id.created||now.port!==id.port){valid=false;return;}
        checked=hooks.now();
      }).catch(()=>{valid=false;}).finally(()=>{pending=undefined;});
    }
    return valid;
  };
}
