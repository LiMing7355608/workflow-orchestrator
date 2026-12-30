import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,readFile,realpath,mkdir,writeFile,open,readdir,rename} from 'node:fs/promises';
import {join,resolve,relative,dirname,sep} from 'node:path';
import {z} from 'zod';
import {execFile,spawn} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {promisify} from 'node:util';
import type {RunStore} from './store.js';
import {deriveRunView} from '@orchestrator/core';
import {archiveSafePath} from './project-zip.js';
import {localWorkbench} from './published-files.js';
import {verifiedConditionalPreview,planConditionalCandidate} from './conditional-preview.js';
import {inspectOfflineDesktop,packageVerifiedDesktop} from './verified-desktop-packager.js';
import {inspectPython,type EnvironmentTool} from './app-runtime-environment.js';
import {resolveDataDir} from './paths.js';
import type {Recipe} from './app-runtime-plan.js';
import {staticAssets,preflightPage} from './app-runtime-http.js';
import {RuntimeSession} from './app-runtime-session.js';
const h=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const sha=z.string().regex(/^[0-9a-f]{64}$/),commit=z.string().regex(/^[0-9a-f]{40}$/);
const path=z.string().max(512).refine(p=>archiveSafePath(p)&&!p.split('/').some(x=>x.startsWith('.')&&x!=='.gitignore'&&x!=='.gitattributes'));
const row=z.object({path,bytes:z.number().int().nonnegative().max(32*1024*1024),sha256:sha});
const manifest=z.object({scope:z.literal('showcase-only'),sourcePath:z.string(),sourceCommit:commit,files:z.array(row).min(6).max(1600),screenshots:z.array(row).min(3).max(80)});
const specs={
 'run-my70krft-bf30d492':{version:'V1',sourcePath:'source',sourceCommit:'9e4436c7449a070970e912cc75a1566fa5f29751',launcher:'showcase_start.py',indexFile:'frontend/dist/index.html',dist:'frontend/dist/'},
 'run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420':{version:'V2',sourcePath:'Smart-Library-OS-V2',sourceCommit:'1115cc482ae0747d1ab3d5f1b98b27df84a2852b',launcher:'deployment/candidate/launch.py',indexFile:'dist/index.html',dist:'dist/'},
} as const;
type RunId=keyof typeof specs;
const specFor=(id:string)=>Object.hasOwn(specs,id)?specs[id as RunId]:undefined;
async function safeDir(p:string){const info=await lstat(p);if(!info.isDirectory()||info.isSymbolicLink()||resolve(await realpath(p))!==resolve(p))throw Error('展示目录不是独立实体目录');return p}
async function ownedFile(root:string,name:string,max:number){
 if(!archiveSafePath(name))throw Error('文件路径未核验');const pieces=name.split('/');let p=root;
 for(const el of pieces.slice(0,-1))p=await safeDir(join(p,el));
 p=join(p,pieces.at(-1)!);const st=await lstat(p);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max||resolve(await realpath(p))!==resolve(p))throw Error('无效快照文件');
 const b=await readFile(p);if(b.length!==st.size)throw Error('文件在核验中变化');return b;
}
async function checkedRows(root:string,rows:z.infer<typeof row>[],image=false){
 const result=new Map<string,Buffer>(),names=new Set<string>();let bytes=0;
 for(const f of rows){const key=f.path.normalize('NFC').toLowerCase();if(names.has(key)|| (bytes+=f.bytes)>144*1024*1024||(!image&&/(?:^|\/)(?:node_modules|\.git|__pycache__|logs)(?:\/|$)|^data\/|\.(?:db|sqlite3?|wal|shm|pyc)$/i.test(f.path)))throw Error('不允许把数据库、日志、依赖缓存或重复路径作为展示源码');
 if(image&&!/^screenshots\/[^/]+\.png$/i.test(f.path))throw Error('仅可展示独立PNG证据');
 const b=await ownedFile(root,f.path,32*1024*1024);if(b.length!==f.bytes||h(b)!==f.sha256||image&&!b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))throw Error('展示清单和实际文件不一致');result.set(f.path,b);names.add(key);
 }return result;
}
async function eligible(store:RunStore,id:string){
 if(!specFor(id)||store.isUnavailable(id)||store.recoveryIssue(id)||store.wasDeleted(id))return;
 const run=store.snapshot.runs[id],root=store.projectWorkspace(id);if(!root||!run||run.id!==id)return;
 const spec=specFor(id)!;
 if(spec.version==='V2'){const t=await verifiedConditionalPreview(store,id);if(!t)return;}
 else if(deriveRunView(run).status!=='completed')return;
 return {run,root:await safeDir(root),spec};
}
export async function readShowcase(store:RunStore,id:string,onInvalid?:(reason:string)=>void){
 const e=await eligible(store,id);if(!e){onInvalid?.('Original run not eligible');return;}
 return checkedShowcase(join(e.root,'workflow-output','Smart-Library-OS-'+e.spec.version+'-展示优化版'),e,onInvalid);
}
/** Read a verified portable directory; callers must first establish the archive's public manifest. */
export async function readPortableShowcase(id:string,outer:string,onInvalid?:(reason:string)=>void){
 const spec=specFor(id);if(!spec)return;
 return checkedShowcase(outer,{run:{id},root:outer,spec},onInvalid);
}
async function resolveShowcasePython():Promise<{python:string;tool:EnvironmentTool}>{
 const candidates=[
  process.env.ORCHESTRATOR_SHOWCASE_PYTHON?.trim(),
  join(resolveDataDir(),'showcase-python',process.platform==='win32'?'Scripts/python.exe':'bin/python'),
 ].filter((item):item is string=>Boolean(item));
 for(const candidate of candidates){
  try{
   const {stdout}=await promisify(execFile)(candidate,['-B','-P','-c','import sys, fastapi, uvicorn, pydantic, yaml; print(".".join(map(str, sys.version_info[:3])))'],{timeout:4000,windowsHide:true});
   const reported=stdout.trim();
   const match=/^(\d+)\.(\d+)\.(\d+)$/.exec(reported);
   if(match && (Number(match[1])>3 || (Number(match[1])===3 && Number(match[2])>=11))){
    return {python:candidate,tool:{id:'python',status:'ready',version:reported,detail:'已验证独立展示 Python 环境（含锁定依赖）。'}};
   }
  }catch{/* fall through */}
 }
 return inspectPython();
}
async function checkedShowcase<T extends {run:{id:string};root:string;spec:NonNullable<ReturnType<typeof specFor>>}>(directory:string,e:T,onInvalid?:(reason:string)=>void){
 try{
 const outer=await safeDir(directory);const bytes=await ownedFile(outer,'manifest.json',3*1024*1024),m=manifest.parse(JSON.parse(bytes.toString('utf8')));
 if(m.sourcePath!==e.spec.sourcePath||m.sourceCommit!==e.spec.sourceCommit)throw Error('不是原版本承接的展示优化版');
 const source=await safeDir(join(outer,m.sourcePath)),files=await checkedRows(source,m.files),images=await checkedRows(outer,m.screenshots,true);
 if(!files.has(e.spec.launcher)||!files.has(e.spec.indexFile)||!files.has('backend/requirements.txt'))throw Error('没有固定启动入口或锁定依赖');
 const assets=staticAssets(files,e.spec.dist),issue=preflightPage(assets);if(issue)throw Error(issue);
 const pin=h(bytes),py=await resolveShowcasePython();
 return {...e,outer,source,m,files,images,assets,pin,python:py.python,pythonTool:py.tool};
 }catch(err){onInvalid?.(err instanceof Error?err.message:String(err));return;}
}
function local(req:FastifyRequest,reply:FastifyReply){reply.header('Cache-Control','no-store');if(localWorkbench(req))return true;reply.code(403).send({message:'仅本机工作台可访问演示和打包。'});return false}
const pinBody=z.object({pin:sha,approved:z.literal(true)}).strict();
const selection=z.object({pin:sha,path}).strict();
export function registerShowcaseDelivery(app:FastifyInstance,store:RunStore|undefined,portable?:{outputRoot:string;load:(id:string)=>Promise<Awaited<ReturnType<typeof readPortableShowcase>>>}){
 const load=(id:string)=>portable?portable.load(id):store?readShowcase(store,id):Promise.resolve(undefined);
 const sessions=new Map<string,RuntimeSession>(),starting=new Set<string>(),packing=new Set<string>(),packages=new Map<string,{pin:string;artifactPath:string;outputDir:string}>();
 app.addHook('onClose',async()=>{await Promise.all([...sessions.values()].map(s=>s.stop()));});
 type Route={Params:{id:string}};
 const route='/api/runs/:id/showcase';
 async function desktopInput(id:string,original=false){
  if(original){
   if(portable||!store)return;
   if(specFor(id)?.version!=='V2')return;
   const verified=await verifiedConditionalPreview(store,id);if(!verified?.view.branch)return;
   const candidate=await planConditionalCandidate(verified.trialZip,verified.view.packageSha256);
   const root=store.projectWorkspace(id);if(!root)return;
   const native=candidate.recipe.native;if(!native)return;
   const checked=await inspectOfflineDesktop(candidate.files,{python:native.python,id:id+'-original-'+verified.view.packageSha256,commit:verified.view.branch.sourceCommit,fingerprint:verified.view.packageSha256,launcher:'deployment/candidate/launch.py',indexFile:'dist/index.html'});
   return {pin:verified.view.packageSha256,root:await safeDir(root),outer:undefined,version:'V2',...checked};
  }
  const d=await load(id);if(!d)return;
  const checked=await inspectOfflineDesktop(d.files,{python:d.python,id:id+'-showcase-'+d.pin,commit:d.m.sourceCommit,fingerprint:d.pin,launcher:d.spec.launcher,indexFile:d.spec.indexFile,reproducibleDemo:true});
  return {pin:d.pin,root:portable?join(portable.outputRoot,id):d.root,outer:portable?undefined:d.outer,version:d.spec.version,...checked};
 }
 function outputRoot(d:{root:string;outer?:string},original:boolean){
   return portable?d.root:d.outer?join(d.outer,'desktop'):join(d.root,'workflow-output','Smart-Library-OS-V2-原候选Windows桌面版');
 }
 const sealRow=z.object({path,bytes:z.number().int().nonnegative(),mtime:z.number(),sha256:sha});
 const packageReceipt=z.object({pin:sha,artifactRelative:path,outputRelative:path,exeBytes:z.number().int().positive(),seal:z.array(sealRow).max(2700).optional()});
 async function digestFile(filename:string){const hash=createHash('sha256');for await(const bytes of createReadStream(filename))hash.update(bytes);return hash.digest('hex');}
 // Never execute a directory which merely claims to be a package. Seal every
 // actual resource at pack time. Status checks compare files and metadata;
 // the launch click recomputes all SHA-256 before starting the exact PE.
 async function walkSeal(base:string,full:boolean,expected?:Map<string,z.infer<typeof sealRow>>){
  const rows:z.infer<typeof sealRow>[]=[];let total=0;
  async function walk(rel:string){
   const dir=await safeDir(rel?join(base,...rel.split('/')):base);
   for(const entry of await readdir(dir,{withFileTypes:true})){
    const f=rel?rel+'/'+entry.name:entry.name;if(!archiveSafePath(f))throw Error('非法打包文件。');
    const name=join(dir,entry.name),info=await lstat(name);
    if(info.isSymbolicLink()||resolve(await realpath(name))!==resolve(name))throw Error('打包目录已变化。');
    if(info.isDirectory()){await walk(f);continue;}
    if(!info.isFile()||info.nlink!==1||rows.length>=2700||(total+=info.size)>1300*1024*1024)throw Error('打包文件异常。');
    const prior=expected?.get(f);
    if(expected&&(!prior||prior.bytes!==info.size||prior.mtime!==info.mtimeMs))throw Error('打包资源已变化。');
    const hash=full?await digestFile(name):prior?.sha256;if(!hash||prior&&prior.sha256!==hash)throw Error('打包资源摘要变化。');
    const after=await lstat(name);if(after.size!==info.size||after.mtimeMs!==info.mtimeMs)throw Error('核验期间资源变化。');
    rows.push({path:f,bytes:info.size,mtime:info.mtimeMs,sha256:hash});if(prior)expected!.delete(f);
   }
  }
  await walk('');if(expected?.size)throw Error('资源缺失。');return rows;
 }
 async function ensurePortableDirectory(dir:string){
  if(!portable)return;
  const base=dirname(dirname(portable.outputRoot));await safeDir(base);
  let current=base;for(const name of relative(base,dir).split(sep)){
   if(!name||name==='..')throw Error('无效本地输出目录。');current=join(current,name);
   await mkdir(current,{recursive:false}).catch(e=>{if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;});await safeDir(current);
  }
 }
 async function priorPackage(d:{root:string;outer?:string;pin:string},original:boolean,full=false){
   try{
    const out=await safeDir(outputRoot(d,original)),receipt=packageReceipt.parse(JSON.parse((await ownedFile(out,'receipt-'+d.pin+'.json',1024*1024)).toString('utf8')));
    if(receipt.pin!==d.pin)return;
    const artifactPath=join(out,...receipt.artifactRelative.split('/')),outputDir=await safeDir(join(out,...receipt.outputRelative.split('/')));
    const info=await lstat(artifactPath);if(!info.isFile()||info.isSymbolicLink()||info.size!==receipt.exeBytes||resolve(await realpath(artifactPath))!==resolve(artifactPath)||!artifactPath.startsWith(outputDir+requireSeparator())||!artifactPath.endsWith('.exe'))return;
    const handle=await open(artifactPath,'r');try{const b=Buffer.alloc(2);await handle.read(b,0,2,0);if(b.toString()!=='MZ')return;}finally{await handle.close();}
    const cfg=JSON.parse((await ownedFile(dirname(artifactPath),'resources/app/release.json',2*1024*1024)).toString('utf8'));if(cfg.packageFingerprint!==d.pin)return;
    if(portable){if(!receipt.seal?.length)return;await walkSeal(outputDir,full,new Map(receipt.seal.map(row=>[row.path,row])));}
    return {pin:d.pin,artifactPath,outputDir};
   }catch{return;}
 }
 async function publicDesktop(id:string,original:boolean){
  const d=await desktopInput(id,original);if(!d)return {available:false,message:'尚无通过摘要核验的对应版本。'};
  const key=id+(original?':original':':showcase'),last=portable?await priorPackage(d,original):packages.get(key)??await priorPackage(d,original);
  return {available:true,pin:d.pin,plan:d.plan,busy:packing.has(key),artifact:last?.pin===d.pin?last:undefined};
 }
 async function build(id:string,original:boolean,req:FastifyRequest,reply:FastifyReply){
  if(!local(req,reply))return;
  const b=pinBody.safeParse(req.body);if(!b.success)return reply.code(400).send({message:'请确认固定版本的桌面打包。'});
  const key=id+(original?':original':':showcase');
  if(packing.has(key))return reply.code(409).send({message:'当前版本正在离线打包。'});
  packing.add(key);try{
    const d=await desktopInput(id,original);if(!d||d.pin!==b.data.pin||!d.native)return reply.code(409).send({message:'展示快照或本机依赖变化，请重新核对。'});
    const out=outputRoot(d,original);
    if(portable)await ensurePortableDirectory(out);
    const parent=portable?await safeDir(d.root):await safeDir(join(d.root,'workflow-output'));
    await mkdir(out,{recursive:true});await safeDir(out);
    const current=portable?await priorPackage(d,original,true):packages.get(key)??await priorPackage(d,original);if(current?.pin===d.pin){try{if((await lstat(current.artifactPath)).isFile())return {available:true,pin:d.pin,plan:d.plan,artifact:current};}catch{}}
    const result=await packageVerifiedDesktop({deliveryDir:d.outer??parent,outputBaseDir:out,title:'Smart Library OS '+d.version+(original?' 原候选试用':' 展示优化版'),revision:d.pin,signal:AbortSignal.timeout(900000),onLog:()=>{}},d.native);
    if(!resolve(result.artifactPath).startsWith(resolve(out)+requireSeparator())||result.artifactKind!=='exe')throw Error('打包结果未核验');
    const artifact={pin:d.pin,artifactPath:result.artifactPath,outputDir:result.outputDir};const exeBytes=(await lstat(artifact.artifactPath)).size;const receipt=packageReceipt.parse({pin:d.pin,artifactRelative:relative(out,artifact.artifactPath).split(requireSeparator()).join('/'),outputRelative:relative(out,artifact.outputDir).split(requireSeparator()).join('/'),exeBytes,...(portable?{seal:await walkSeal(artifact.outputDir,true)}:{})});if(portable){const receiptFile=join(out,'receipt-'+d.pin+'.json'),temp=receiptFile+'.'+randomUUID()+'.tmp';await writeFile(temp,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});await rename(temp,receiptFile);}else await writeFile(join(out,'receipt-'+d.pin+'.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});packages.set(key,artifact);return {available:true,pin:d.pin,plan:d.plan,artifact};
  }catch{return reply.code(422).send({message:'离线 Windows EXE 打包未完成；原交付不变。'});}finally{packing.delete(key);}
 }
 app.get<Route>('/api/runs/:id/conditional-desktop',async(req,reply)=>{if(local(req,reply))return publicDesktop(req.params.id,true)});
 app.post<Route>('/api/runs/:id/conditional-desktop',async(req,reply)=>build(req.params.id,true,req,reply));
 app.get<Route>(route,async(req,reply)=>{
  if(!local(req,reply))return;
  const d=await load(req.params.id);if(!d)return {available:false,message:'展示优化版尚未生成或清单尚未通过校验。'};
  const session=sessions.get(d.run.id),status=session?.key===d.pin?session.status:session?.active?{...session.status,stale:true,url:undefined}:{state:'idle' as const};
  return {available:true,pin:d.pin,version:d.spec.version,sourceCommit:d.m.sourceCommit,scope:'showcase-only',screenshots:d.m.screenshots,files:d.m.files,runtime:status,desktop:await publicDesktop(d.run.id,false)};
 });
 for(const kind of ['image','source'] as const)app.get<Route>(route+'/'+kind,async(req,reply)=>{
  if(!local(req,reply))return;const p=selection.safeParse(req.query),d=await load(req.params.id);
  if(!p.success||!d||d.pin!==p.data.pin)return reply.code(409).send({message:'展示清单已变化'});
  const b=(kind==='image'?d.images:d.files).get(p.data.path);if(!b)return reply.code(404).send({message:'文件不在本展示清单'});
  if(kind==='image')return reply.type('image/png').send(b);
  if(b.length>1024*1024||!/\.(?:json|md|txt|py|js|mjs|ts|tsx|css|html|bat|cmd|sql|yaml|yml)$/i.test(p.data.path))return reply.code(422).send({message:'该格式不提供正文展示。'});
  return {text:b.toString('utf8'),path:p.data.path};
 });
 app.post<Route>(route+'/desktop',async(req,reply)=>build(req.params.id,false,req,reply));
 if(portable)app.post<Route>(route+'/desktop/open',async(req,reply)=>{
  if(!local(req,reply))return;
  const input=pinBody.safeParse(req.body),id=req.params.id;
  if(!input.success||process.platform!=='win32')return reply.code(400).send({message:'请核准已生成的 Windows 桌面应用。'});
  try{
   const d=await desktopInput(id,false),artifact=d&&d.pin===input.data.pin?await priorPackage(d,false,true):undefined;
   if(!artifact||!d?.plan.supported)return reply.code(409).send({message:'本机桌面包或运行环境变化，请重新打包。'});
   const child=spawn(artifact.artifactPath,[],{cwd:dirname(artifact.artifactPath),detached:true,stdio:'ignore',shell:false,windowsHide:false});
   await new Promise<void>((ok,no)=>{child.once('spawn',ok);child.once('error',no);});child.unref();
   return {ok:true,launched:true,pin:d.pin};
  }catch{return reply.code(409).send({message:'未能核验并启动当前本地桌面包。'});}
 });
 app.post<Route>(route+'/runtime/start',async(req,reply)=>{
   if(!local(req,reply))return;const p=pinBody.safeParse(req.body),id=req.params.id;
   if(!p.success||starting.has(id)||sessions.get(id)?.active)return reply.code(409).send({message:'展示预览正在运行或准备中。'});
   starting.add(id);try{
    const d=await load(id);if(!d||d.pin!==p.data.pin||!d.python)return reply.code(409).send({message:'展示快照改变或缺少本机 Python。'});
    if(process.platform!=='win32'&&process.platform!=='darwin')return reply.code(422).send({message:'该展示包固定启动入口仅适配 Windows 与 macOS；其他平台可查看源码和截图。'});
    const plan:Recipe['plan']={kind:'fullstack',requirements:['后续展示优化版 · 已核对独立源码清单 · 独立临时数据库'],blockers:[],commands:['固定启动入口 · 仅回环动态端口 · no-browser'],environment:{platform:process.platform==='win32'?'Windows':'macOS',tools:[d.pythonTool,{id:'static',status:'ready',detail:'展示版实际首页与资源已核验'}]}};
    const recipe:Recipe={plan,native:{dir:'',files:d.files,assets:d.assets,python:d.python,fingerprint:d.pin,launcher:d.spec.launcher,isolateOnly:true,showcase:true}};
    const stamp={...plan,runId:id,revision:d.pin.slice(0,32),commit:d.m.sourceCommit,generation:d.spec.version==='V1'?1:2};
    const session=new RuntimeSession(stamp,d.pin);sessions.set(id,session);session.start(recipe,d.files,req.headers.origin||'http://'+req.headers.host,()=>sessions.get(id)===session);
    return reply.code(202).send(session.status);
   }finally{starting.delete(id);}
 });
 app.post<Route>(route+'/runtime/stop',async(req,reply)=>{if(!local(req,reply))return;const b=z.object({sessionId:z.string().uuid()}).strict().safeParse(req.body),s=sessions.get(req.params.id);if(!b.success||!s||s.status.sessionId!==b.data.sessionId)return reply.code(409).send({message:'展示预览会话已变化'});await s.stop();return s.status});
 return {isRuntimeActive:(id:string)=>starting.has(id)||Boolean(sessions.get(id)?.active)||packing.has(id+':showcase')||packing.has(id+':original')};
}
function requireSeparator(){return process.platform==='win32'?'\\':'/'}
