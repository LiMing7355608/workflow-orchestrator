import Fastify, {type FastifyRequest,type FastifyReply} from 'fastify';
import fastifyStatic from '@fastify/static';
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {resolve,join,dirname,sep,extname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {queryTokenUsage} from './token-usage.js';
import type {OrchestratorEvent} from '@orchestrator/core';
import {localWorkbench} from './published-files.js';
import {archiveSafePath} from './project-zip.js';
import {registerShowcaseDelivery,readPortableShowcase} from './showcase-delivery.js';

/**
 * Portable, opt-in *read-only* history service. No buildApp(), RunStore,
 * meeting engine, credentials, models, CLI sessions, import into live journals
 * or workspace directory registration. The public archive is the data source.
 */
// The shared ZIP guard blocks token-like filenames to protect secrets.
 // These three exact public historical *usage statistics* documents are not credentials.
 const safeArchivePath=(p:string)=>archiveSafePath(/^(?:runs\/(?:run-my70krft-bf30d492|run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420)|meetings\/meeting-[a-f0-9-]+)\/token-usage\.json$/i.test(p)?p.replace(/token-usage\.json$/i,'usage-metrics.json'):p);
 const safePath=z.string().min(1).max(700).refine(p=>safeArchivePath(p)&&
 !p.split('/').some(s=>(s.startsWith('.')&&s!=='.gitignore'&&s!=='.gitattributes')||/[. ]$/.test(s)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(s))&&
 !/(?:^|\/)(?:node_modules|__pycache__|credentials|secrets)(?:\/|$)|\.(?:db|sqlite3?|wal|shm|pem|key|pyc)$/i.test(p));
const fileRow=z.object({path:safePath,bytes:z.number().int().nonnegative().max(96*1024*1024),sha256:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
const runIds=['run-my70krft-bf30d492','run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420'] as const;
const manifestSchema=z.object({
 schema:z.literal('workflow-portable-showcase-v1'),
 files:z.array(fileRow).min(5).max(3500),
 runs:z.array(z.object({id:z.enum(runIds),version:z.enum(['V1','V2']),showcase:safePath.optional()}).strict()).length(2),
 meetings:z.array(z.object({id:z.string().regex(/^meeting-[A-Za-z0-9-]{1,100}$/)}).strict()).length(1),
 responses:z.record(z.string().max(2200),safePath),
 artifacts:z.array(z.object({runId:z.enum(runIds).optional(),meetingId:z.string().optional(),path:safePath,title:z.string().min(1).max(240),kind:z.string().max(80).optional(),nodeId:z.string().max(160).optional(),originalSha256:z.string().regex(/^[0-9a-f]{64}$/).optional()}).strict()).max(150)
}).passthrough();
type Manifest=z.infer<typeof manifestSchema>;
const h=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
async function actualDir(p:string){
 const s=await lstat(p);if(!s.isDirectory()||s.isSymbolicLink()||resolve(await realpath(p))!==resolve(p))throw Error('展示档案目录不是独立实体目录。');return p;
}
async function owned(root:string,path:string,max:number){
 if(!safePath.safeParse(path).success)throw Error('未允许的展示路径。');
 const parts=path.split('/');let d=root;
 for(const segment of parts.slice(0,-1))d=await actualDir(join(d,segment));
 const p=join(d,parts.at(-1)!);const s=await lstat(p);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>max||resolve(await realpath(p))!==resolve(p)||!resolve(p).startsWith(root+sep))throw Error('无法核验展示文件。');
 const bytes=await readFile(p);if(bytes.length!==s.size)throw Error('展示文件核验期间变化。');return bytes;
}
function apiKey(raw:string){
 const u=new URL(raw,'http://127.0.0.1');u.searchParams.sort();return u.pathname+u.search;
}
function mappedRoute(raw:string,manifest:Manifest){
 const u=new URL(raw,'http://127.0.0.1');
 if(!raw.startsWith('/api/')||raw.startsWith('//')||u.origin!=='http://127.0.0.1'||u.hash||/[\x00-\x1f\\]/.test(raw))return false;
 const pieces=u.pathname.split('/').filter(Boolean);
 if(pieces.length===2)return ['runs','meetings','deliveries','specs','unavailable-runs','workflow-templates'].includes(pieces[1]!);
 // Only paths for the explicitly declared historical archives. No targets for
 // callbacks, provider checks, launch/credentials/PM execution.
 if(pieces[1]==='runs')return manifest.runs.some(r=>r.id===pieces[2])&&!/\/(?:runtime|showcase)(?:\/|$)/.test(u.pathname);
 if(pieces[1]==='meetings')return manifest.meetings.some(m=>m.id===pieces[2]);
 return false;
}
const contentType=(p:string)=>({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.zip':'application/zip','.pdf':'application/pdf','.json':'application/json','.jsonl':'application/x-ndjson','.md':'text/plain; charset=utf-8','.txt':'text/plain; charset=utf-8','.csv':'text/plain; charset=utf-8','.py':'text/plain; charset=utf-8','.html':'text/plain; charset=utf-8'}[extname(p).toLowerCase()]??'application/octet-stream');
export async function openPortableArchive(directory:string){
 const root=await actualDir(resolve(directory)),raw=await owned(root,'manifest.json',3*1024*1024),m=manifestSchema.parse(JSON.parse(raw.toString('utf8')));
 if(new Set(m.runs.map(r=>r.id)).size!==2||
    m.runs.some(r=>r.version!==(r.id===runIds[0]?'V1':'V2')))throw Error('版本与原运行标识不匹配。');
 const files=new Map<string,z.infer<typeof fileRow>>(),folds=new Set<string>();let size=0;
 for(const row of m.files){
  const key=row.path.normalize('NFC').toLowerCase();
  if(folds.has(key)||row.path==='manifest.json'||(size+=row.bytes)>768*1024*1024)throw Error('重复路径或展示档案过大。');
  files.set(row.path,row);folds.add(key);
 }
 async function get(path:string){
  const row=files.get(path);if(!row)throw Error('文件未列入发布清单。');
  const b=await owned(root,row.path,row.bytes);if(b.length!==row.bytes||h(b)!==row.sha256)throw Error('已发布文件摘要不匹配：'+row.path);return b;
 }
 // Exact allowlist; map complete URL with canonical query order. Unknown
 // query-sensitive requests fail closed rather than show unrelated evidence.
 const responses=new Map<string,string>();
 for(const [route,path] of Object.entries(m.responses)){
  if(!mappedRoute(route,m)||!files.has(path)||responses.has(apiKey(route)))throw Error('非法公开响应清单。');
  responses.set(apiKey(route),path);
 }
 for(const route of ['/api/runs','/api/meetings',...m.runs.map(r=>'/api/runs/'+r.id),...m.meetings.map(r=>'/api/meetings/'+r.id)]){
  const file=responses.get(route);if(!file||!file.endsWith('.json'))throw Error('缺少真实历史详情：'+route);
  const v=JSON.parse((await get(file)).toString('utf8'));
  if(route==='/api/runs'||route==='/api/meetings'){
   const ids=route.endsWith('runs')?m.runs:m.meetings;
   if(!Array.isArray(v)||v.length!==ids.length||ids.some(x=>!v.some(r=>r.id===x.id)))throw Error('历史列表和公开清单不一致。');
  }else if(!v||v.id!==route.split('/').at(-1))throw Error('历史详情和原始标识不一致。');
 }
 for(const a of m.artifacts){
  if(!files.has(a.path)||a.path==='manifest.json'||!(a.runId?m.runs.some(r=>r.id===a.runId):a.meetingId&&m.meetings.some(r=>r.id===a.meetingId)))throw Error('无归属的公开产物。');
 }
 // Verify each file once before showing any archive. Recheck bytes on read.
 for(const p of files.keys())await get(p);
 const artifactPaths=new Set(m.artifacts.map(a=>a.path));
 for(const run of m.runs){
  if(!run.showcase)continue;
  const prefix=run.showcase+'/';const raw=await get(prefix+'manifest.json');
  const sub=JSON.parse(raw.toString('utf8'));
  for(const f of [...(sub.files??[]).map((x:any)=>({...x,path:prefix+sub.sourcePath+'/'+x.path})),...(sub.screenshots??[]).map((x:any)=>({...x,path:prefix+x.path}))]){
   const allowed=files.get(f.path);if(!allowed||allowed.bytes!==f.bytes||allowed.sha256!==f.sha256)throw Error('展示优化版子清单未绑定到公开档案。');
  }
 }
 return {root,m,files,get,responses,artifactPaths};
}
function portal(m:Manifest){
 const runMarkup=[...m.runs].sort((a,b)=>b.version.localeCompare(a.version)).map(r=>{const artifacts=m.artifacts.filter(a=>a.runId===r.id).map(a=>'<a class="file" href="/api/portable-demo/file?path='+encodeURIComponent(a.path)+'">'+esc(a.title)+'</a>').join('');
 return '<section><h2>Smart Library OS '+r.version+'</h2><p>原运行标识：<code>'+esc(r.id)+'</code></p><div class="links"><a href="/runs/'+r.id+'">运行记录 / Agent 监控</a><a href="/preview?runId='+r.id+'&amp;showcase=1">实时预览</a><a href="/preview?runId='+r.id+'&amp;showcase=1&amp;files=1">源码</a><a href="/preview?runId='+r.id+'&amp;showcase=1&amp;visual=1">实际视觉交付</a></div><details><summary>查看计划与交付文件</summary>'+artifacts+'</details></section>'}).join('');
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Workflow Orchestrator · 展示档案</title><style>body{font-family:system-ui,sans-serif;background:#f2f6fb;color:#17283b;max-width:1000px;margin:auto;padding:38px 22px}h1{font-size:32px;margin:8px 0}section{background:white;border:1px solid #d6e1ee;border-radius:16px;margin:18px 0;padding:22px}a{color:#284c83}p{color:#53667c;overflow-wrap:anywhere}.links{display:flex;gap:18px;flex-wrap:wrap}.file{display:inline-block;margin:12px 15px 0 0}summary{cursor:pointer;margin-top:18px;color:#53667c}.links a{padding:8px 12px;background:#eaf2ff;border-radius:8px;text-decoration:none}.links a:hover{background:#dbeaff}small{color:#59697c}</style><h1>智慧图书馆 Smart Library OS · 历史展示档案</h1><p>两轮真实运行和一场真实会议的脱敏快照。只读历史，非本机模型执行；V2 保留正式未验项。点击「实时预览」，再选「运行展示版」启动本机模拟数据。</p>'+runMarkup+
 m.meetings.map(a=>'<section><h2>原始协作会议</h2><p><code>'+esc(a.id)+'</code></p><a href="/meetings/'+encodeURIComponent(a.id)+'">查看会议和公开回执</a>'+m.artifacts.filter(f=>f.meetingId===a.id).map(f=>'<a class="file" href="/api/portable-demo/file?path='+encodeURIComponent(f.path)+'">'+esc(f.title)+'</a>').join('')+'</section>').join('')+
 '<small>所有公开文件均核对相对路径和 SHA-256。预览需要本机 Python 3.11+ 及锁定依赖（支持 Windows 与 macOS 展示预览）。不会启动或恢复原 Agent 会话。</small></html>';
}
export async function portableApp(directory:string,webRoot:string,outputBase?:string){
 const archive=await openPortableArchive(directory),web=await actualDir(resolve(webRoot));
 const index=(await readFile(join(web,'index.html'),'utf8')).replace('</head>','<meta name="workflow-portable-showcase" content="readonly"></head>');
 const app=Fastify({logger:false,trustProxy:false,bodyLimit:64*1024});
 app.addHook('onRequest',async(req,reply)=>{
  reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer');
  if(!localWorkbench(req))return reply.code(403).send({message:'展示档案仅本机工作台可读取。'});
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  if(req.method!=='GET'&&req.method!=='HEAD'&&
   !(req.method==='POST'&&archive.m.runs.some(r=>path==='/api/runs/'+r.id+'/showcase/runtime/start'||path==='/api/runs/'+r.id+'/showcase/runtime/stop'||path==='/api/runs/'+r.id+'/showcase/desktop'||path==='/api/runs/'+r.id+'/showcase/desktop/open')))
   return reply.code(403).send({error:'portable_read_only',message:'历史档案只读，不恢复原运行或调用模型。'});
 });
 app.get('/showcase',(_req,reply)=>reply.type('text/html; charset=utf-8').send(portal(archive.m)));
 app.get('/',(_req,reply)=>reply.redirect('/showcase'));
 app.get('/api/portable-demo',()=>({readOnly:true,scope:'historical-public-copy',runs:archive.m.runs,meetings:archive.m.meetings}));
 app.get<{Querystring:{path?:string}}>('/api/portable-demo/file',async(req,reply)=>{
  const p=req.query.path;if(!p||!archive.artifactPaths.has(p))return reply.code(404).send({message:'不是已发布产物。'});
  try{const bytes=await archive.get(p);return reply.header('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(p.split('/').at(-1)!)).type(contentType(p)).send(bytes);}
  catch{return reply.code(409).send({message:'产物发生变化，未提供。'});}
 });
 app.get('/api/runtime',()=>({runner:'mock',workspace:'temp',concurrency:1,plannerAgentId:null,defaultWorkspaceRoot:null,canPickDirectory:false,readOnly:true,archiveSource:'public-history-not-executed'}));
 app.get('/api/identity',()=>({actor:'portable-readonly'}));
 app.get('/api/health',()=>({ok:true,scope:'public-archive'}));
 app.get('/api/unavailable-runs',()=>[]);
 app.get('/api/agents',()=>[]);app.get('/api/model-providers',()=>[]);app.get('/api/agents/recent-failures',()=>({failures:[]}));
 const usageQuery=z.object({agentId:z.string().min(1).max(160).optional(),nodeId:z.string().min(1).max(160).optional(),
  status:z.enum(['pending','completed','failed','interrupted']).optional(),after:z.string().min(1).max(256).optional(),limit:z.coerce.number().int().min(1).max(100).default(50)}).strict();
 app.get<{Params:{id:string}}>('/api/runs/:id/token-usage',async(req,reply)=>{
  const id=req.params.id,path=archive.responses.get('/api/runs/'+id+'/token-usage'),query=usageQuery.safeParse(req.query);
  if(!query.success||!path||!archive.m.runs.some(r=>r.id===id))return reply.code(404).send({message:'未归档该用量记录。'});
  try{
   const original=JSON.parse((await archive.get(path)).toString('utf8'));
   if(!Array.isArray(original.rows)||original.rows.length!==original.tracked)throw Error();
   // Each exported row is the actual terminal/pending native usage receipt;
   // preserve the original row order. Aggregation never calls a provider.
   const events=original.rows.slice().reverse().map((record:any)=>({type:'agent.usage',runId:id,at:record.startedAt,record}) as OrchestratorEvent);
   const result=queryTokenUsage(events,query.data);if(!result)return reply.code(409).send({message:'用量记录游标已失效。'});
   const label=(id:string)=>original.agents?.find((a:any)=>a.id===id)?.label??id;
   return {...result,agents:result.agents.map(id=>({id,label:label(id)})),rows:result.rows.map(row=>({...row,agentLabel:label(row.agentId)}))};
  }catch{return reply.code(409).send({message:'未取得完整、已核验的公开用量记录。'});}
 });
 const before=new Map(archive.m.runs.map(r=>[r.id,r]));
 registerShowcaseDelivery(app,undefined,{outputRoot:join(outputBase ?? dirname(dirname(archive.root)),'demo-output','smart-library-os'),load:async(id)=>{
  const r=before.get(id as typeof runIds[number]);if(!r?.showcase)return;
  try{
   const prefix=r.showcase+'/';
   for(const path of archive.files.keys())if(path.startsWith(prefix))await archive.get(path);
   return await readPortableShowcase(id,join(archive.root,...r.showcase.split('/')));
  }catch{return;}
 }});
 // Only compiled frontend assets are served statically; public archive files
 // are never opportunistically exposed from the filesystem.
 // Web bundle uses an /assets prefix. Fastify root is the actual assets folder.
 await app.register(fastifyStatic,{root:join(web,'assets'),prefix:'/assets/',decorateReply:false});
 app.setNotFoundHandler(async(req,reply)=>{
  const key=apiKey(req.url),pathname=new URL(req.url,'http://127.0.0.1').pathname;
  if(pathname.startsWith('/api/')){
   const file=archive.responses.get(key)??(key===pathname?undefined:(pathname==='/api/runs'||pathname==='/api/meetings'?archive.responses.get(pathname):undefined));
   if(!file)return reply.code(404).send({error:'not_archived',message:'此公开历史响应没有归档，不从当前电脑补造。'});
   try{const b=await archive.get(file);if(file.endsWith('.json'))return reply.send(JSON.parse(b.toString('utf8')));return reply.type(contentType(file)).send(b);}
   catch{return reply.code(409).send({message:'公开响应摘要不符，未提供。'});}
  }
  if((req.method==='GET'||req.method==='HEAD')&&!/\.[A-Za-z0-9]{1,8}$/.test(pathname))return reply.type('text/html; charset=utf-8').send(index);
  return reply.code(404).send('not found');
 });
 return {app,archive};
}
async function start(){
 const checkout=resolve(process.cwd()),directory=join(checkout,'demo-projects','smart-library-os');
 const desktop = process.send && process.env.ORCHESTRATOR_ARCHIVE_OUTPUT;
 const web = desktop ? join(checkout,'..','web') : join(checkout,'packages','web','dist');
 const {app}=await portableApp(directory,web,desktop || undefined);
 const url=await app.listen({host:'127.0.0.1',port:0});console.log('只读展示入口：'+url+'/showcase（Ctrl+C 停止）');
 const stop=()=>{void app.close().then(()=>process.exit(0));};process.once('SIGINT',stop);process.once('SIGTERM',stop);
 if(process.send){
  process.once('disconnect',stop);
  if(process.connected) process.send?.({port:Number(new URL(url).port)});
  else stop();
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await start();
