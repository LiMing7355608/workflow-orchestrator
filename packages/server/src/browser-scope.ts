import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import { promisify } from 'node:util';
import { browserScopePlan, reduce, nodeControlVersion, nodeControlReceipt, type BrowserScopeProof, type BrowserScopePlan, type RunFacts, type OrchestratorEvent } from '@orchestrator/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isMissing, ownedPath } from './project-files.js';
import { openSingleFile } from './single-file.js';
import { originalRecoveryDigest } from './revised-scope.js';
import type { RunStore } from './store.js';

const sha=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const exec=promisify(execFile);
const git=async(cwd:string,args:string[])=>(await exec('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd,windowsHide:true,timeout:6000,maxBuffer:1024*1024,encoding:'utf8'})).stdout;
const inside=(root:string,child:string)=>{const rel=relative(root,child);return Boolean(rel)&&rel!=='..'&&!rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))&&!isAbsolute(rel);};
const same=(a:string,b:string)=>relative(a,b)==='';
const err=()=>new Error('当前失败任务、浏览器安装或留存证据无法完整核验；未调整验收，也未启动任务。');

export type BrowserAvailability={edgePresent:true;chromeAbsent:true};
/** Only standard installed Windows browser locations, PATH and registered App Paths.
 * Absence means no known native Chrome in this local environment, not every portable binary on disk. */
export async function probeBrowserAvailability():Promise<BrowserAvailability|undefined> {
  if(process.platform!=='win32')return;
  const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter((x):x is string=>Boolean(x));
  if(roots.length<2)return;
  async function candidates(relativeName:string){let present=false;for(const root of roots){
    try{const f=await stat(join(root,relativeName));if(!f.isFile())return undefined;present=true;}
    catch(e){if(!isMissing(e))return undefined;}
  }return present;}
  const chrome=await candidates('Google/Chrome/Application/chrome.exe'),edge=await candidates('Microsoft/Edge/Application/msedge.exe');
  if(chrome!==false||edge===undefined)return;
  async function commandExists(cmd:string):Promise<boolean|undefined>{
    try{const o=await exec('where.exe',[cmd],{windowsHide:true,timeout:2000,encoding:'utf8'});return Boolean(o.stdout.trim());}
    catch(e){return (e as {code?:unknown}).code===1?false:undefined;}
  }
  // Positive registry registration, even stale, is deliberately ambiguous and
  // blocks this special operation rather than treating Chrome as absent.
  for(const hive of ['HKCU','HKLM'])for(const view of ['/reg:32','/reg:64']){
    try{await exec('reg.exe',['query',hive+'\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',view],{windowsHide:true,timeout:2000,encoding:'utf8'});return;}
    catch(e){if((e as {code?:unknown}).code!==1)return;}
  }
  if(await commandExists('chrome.exe')!==false)return;
  const edgePath=await commandExists('msedge.exe');
  if(!edge&&edgePath!==true)return;
  return {edgePresent:true,chromeAbsent:true};
}
async function read(root:string,path:string,max:number){
  const parts=path.split('/');
  if(!parts.length||parts.some(x=>!/^[A-Za-z0-9_.-]+$/.test(x)||x==='.'||x==='..'))throw err();
  const located=await ownedPath(root,...parts);
  const physical=await realpath(located);if(!inside(root,physical)||!same(located,physical))throw err();
  const fd=await openSingleFile(located,undefined,max);
  try{const st=await fd.stat();const data=await fd.readFile();if(!st.isFile()||st.size!==data.length||!data.length)throw err();return data;}finally{await fd.close();}
}
async function absent(root:string,path:string){
  try {const located=await ownedPath(root,...path.split('/'));await lstat(located);return false;}
  catch(e){return isMissing(e);}
}
export async function proveBrowserScope(run:RunFacts,plan:BrowserScopePlan,worktreeRoot:string,probe=probeBrowserAvailability):Promise<BrowserScopeProof>{
  const availability=await probe();if(!availability?.chromeAbsent||!availability.edgePresent)throw err();
  const repo=await realpath(run.workspaceRoot),base=await realpath(worktreeRoot);
  const root=await realpath(await ownedPath(worktreeRoot,run.id,plan.node.id));
  if(!inside(base,root))throw err();
  const branch='refs/heads/node/'+run.id+'/'+plan.node.id;
  // Worktree registration, branch and common Git object store must all agree.
  const records=(await git(repo,['-c','core.quotepath=false','worktree','list','--porcelain'])).split(/\r?\n\r?\n/).map(v=>v.split(/\r?\n/));
  const record=records.find(r=>r.includes('branch '+branch));
  if(!record||!record[0]?.startsWith('worktree ')||!same(root,await realpath(record[0].slice(9))))throw err();
  if((await git(root,['symbolic-ref','HEAD'])).trim()!==branch||
     !same(await realpath(resolve(root,(await git(root,['rev-parse','--git-common-dir'])).trim())),await realpath(resolve(repo,(await git(repo,['rev-parse','--git-common-dir'])).trim()))))throw err();
  for(const path of plan.removed)if(!await absent(root,path))throw err();
  const matrices=plan.node.deliverables?.filter(d=>d.kind!=='remove'&&basename(d.path).toLowerCase()==='visual-matrix.json')??[];
  if(matrices.length!==1)throw err();
  const matrixPath=matrices[0]!.path,raw=await read(root,matrixPath,2*1024*1024);
  const matrix=z.object({iterationRunId:z.string(),generatedByNode:z.string(),chromeProbe:z.object({conclusion:z.string().min(4).max(500)}),
    // This checks only explicitly stored captures, never counts a matrix row.
    rows:z.array(z.object({browserKind:z.string(),screenshot:z.object({path:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.number().int().positive(),width:z.number().int().positive(),height:z.number().int().positive()}).nullable().optional()})).max(500)}).safeParse(JSON.parse(raw.toString('utf8')));
  if(!matrix.success||matrix.data.iterationRunId!==run.id||matrix.data.generatedByNode!==plan.node.id||
     !/Chrome.{0,50}(?:not installed|未安装|未检测到)/i.test(matrix.data.chromeProbe.conclusion))throw err();
  const observed:BrowserScopeProof['observed']=[];
  for(const path of plan.existing){
    const items=matrix.data.rows.filter(x=>x.browserKind.toLowerCase()==='edge'&&x.screenshot?.path===path);
    if(items.length!==1)throw err();
    const image=items[0]!.screenshot!,bytes=await read(root,path,4*1024*1024);
    if(bytes.length<24||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.subarray(12,16).toString()!=='IHDR'||
       bytes.readUInt32BE(16)!==image.width||bytes.readUInt32BE(20)!==image.height||
       image.width!==Number(/edge-([0-9]+)-/.exec(path)?.[1])||bytes.length!==image.bytes||sha(bytes)!==image.sha256)throw err();
    observed.push({path,sha256:image.sha256,bytes:image.bytes});
  }
  return {nodeId:plan.node.id,failedAt:plan.node.finishedAt!,...(run.pausedAt!==undefined&&{pausedAt:run.pausedAt}),unavailable:'chrome',selected:'edge',
    matrixPath,matrixSha256:sha(raw),observed,recoveryDigest:await originalRecoveryDigest(run,plan.node,root)};
}
interface ScopeDeps {
  store:RunStore;
  canInspect:(run:RunFacts)=>boolean;
  root:(run:RunFacts)=>string;
  busy:(run:RunFacts)=>boolean;
  acquire:(id:string)=>Promise<()=>void>;
  now:()=>string;
  prove?:typeof proveBrowserScope;
}
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const request=z.object({requestId:z.string().uuid(),expectedGraphVersion:z.number().int().positive(),
  previewToken:z.string().regex(/^[a-f0-9]{64}$/),confirmation:z.literal('EDGE_ONLY_BROWSER_EVIDENCE')}).strict();
export function registerBrowserScope(app:FastifyInstance,deps:ScopeDeps){
  const route='/api/runs/:id/nodes/:nodeId/browser-scope';
  const blocked=(run:RunFacts)=>deps.busy(run)||deps.store.snapshot.approvals.some(a=>a.runId===run.id&&a.status==='pending');
  function selected(runId:string,nodeId:string){
    if(!id.safeParse(runId).success||!id.safeParse(nodeId).success)return;
    const run=Object.hasOwn(deps.store.snapshot.runs,runId)?deps.store.snapshot.runs[runId]:undefined;
    if(!run||!deps.canInspect(run)||blocked(run))return;
    const plan=browserScopePlan(run,nodeId);if(!plan)return;
    return {run,plan};
  }
  async function inspect(runId:string,nodeId:string){
    const current=selected(runId,nodeId);if(!current)throw err();
    const {run,plan}=current;
    const proof=await (deps.prove??proveBrowserScope)(run,plan,deps.root(run));
    if(deps.store.snapshot.runs[runId]!==run||blocked(run)||proof.pausedAt!==run.pausedAt)throw err();
    const graphVersion=nodeControlVersion(run);
    const previewToken=sha(JSON.stringify([runId,nodeId,graphVersion,plan.node.finishedAt,plan.node.failureReason,plan.amendment.fields,proof]));
    return {run,plan,proof,graphVersion,previewToken};
  }
  app.get<{Params:{id:string;nodeId:string}}>(route+'/preview',async(req,reply)=>{
    reply.header('Cache-Control','no-store');
    try{const p=await inspect(req.params.id,req.params.nodeId);
      return {graphVersion:p.graphVersion,previewToken:p.previewToken,selected:'edge',removed:p.plan.removed,
        replacementPaths:p.plan.replacements,existingCaptureEvidence:p.proof.observed,failedAt:p.proof.failedAt,...(p.run.pausedAt&&{pausedAt:p.run.pausedAt}),
        previousAcceptance:p.plan.node.acceptance,proposedAcceptance:p.plan.amendment.node!.acceptance,
        retainsFailure:true,autoStart:false,
        message:'仅将 Chrome 矩阵换为 Edge；不批准交付，全部分辨率仍需独立核验。现有失败、证据和其他门禁保留。'};
    }catch{return reply.code(409).send({message:err().message});}
  });
  app.post<{Params:{id:string;nodeId:string}}>(route,async(req,reply)=>{
    const parsed=request.safeParse(req.body);if(!parsed.success)return reply.code(400).send({message:'需明确选择仅 Edge，并提交当前预览版本与确认。'});
    const {id:runId,nodeId}=req.params,body=parsed.data;
    if(!id.safeParse(runId).success||!id.safeParse(nodeId).success)return reply.code(400).send({message:'无效运行编号。'});
    const release=await deps.acquire(runId);
    try{
      const replayRun=deps.store.snapshot.runs[runId];
      const prior=replayRun&&nodeControlReceipt(replayRun,'user',body.requestId);
      if(prior)return prior.kind==='amend'&&prior.fingerprint===body.previewToken&&prior.nodeIds.length===1&&prior.nodeIds[0]===nodeId?
        {ok:true,graphVersion:prior.graphVersion,retainsFailure:true,autoStart:false}:reply.code(409).send({message:'请求编号已被其他操作使用。'});
      const p=await inspect(runId,nodeId);
      if(p.graphVersion!==body.expectedGraphVersion||p.previewToken!==body.previewToken || deps.store.snapshot.runs[runId]!==p.run||blocked(p.run))throw err();
      const at=deps.now(),event:OrchestratorEvent={type:'supervisor.command',runId,at,expectedGraphVersion:p.graphVersion,
        receipt:{kind:'amend',actor:'user',requestId:body.requestId,fingerprint:p.previewToken,at,graphVersion:p.graphVersion+1,
          deliveryVersion:p.run.supervisor!.deliveryVersion,nodeIds:[nodeId],
          reason:'用户明确确认缺少 Chrome 时仅适配 Microsoft Edge；原截图矩阵要求、失败记录和其他门禁保留，不自动重跑。'},
        changes:[p.plan.amendment],preserveHolds:true,browserScope:p.proof};
      const before=deps.store.snapshot;if(reduce(before,event)===before)throw err();
      await deps.store.emit(event);
      const current=deps.store.snapshot.runs[runId];
      if(current?.supervisor?.graphVersion!==p.graphVersion+1||!current.nodes[nodeId]?.failureReason||
         !nodeControlReceipt(current,'user',body.requestId))throw err();
      // No advance(), schedule(), user-message, provider turn or reset here.
      return {ok:true,graphVersion:p.graphVersion+1,retainsFailure:true,autoStart:false};
    }catch{return reply.code(409).send({message:err().message});}
    finally{release();}
  });
}
