import {z} from 'zod';
import type {ExternalRework,NodeFacts,RunFacts} from '@orchestrator/core';
import {digest,HandoffError} from './external-review.js';
import {resolve} from 'node:path';
import {openSingleFile} from './single-file.js';
import {editProjectFile} from './supervisor-edit.js';
const hash=z.string().regex(/^[a-f0-9]{64}$/), commit=z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/);
const file=z.object({path:z.string().max(240),beforeSha256:hash.nullable(),sha256:hash,text:z.string().min(1).max(512*1024)}).strict();
export const implementationBundle=z.object({format:z.literal('external-rework-v1'),executor:z.string().min(6).max(100).regex(/^Dot[ ·:：/-]子代理[^<>\r\n]*$/),
 runId:id,reviewId:id,priorReceipt:hash,previousHead:commit,reason:z.string().trim().min(12).max(2000),
 targets:z.array(z.object({id,priorCommit:commit,files:z.array(file).min(1).max(24)}).strict()).min(1).max(12),
 evidence:z.object({text:z.string().min(20).max(16384),sha256:hash}).strict()}).strict();
export type RepairBundle=z.infer<typeof implementationBundle>;
export type RepairFile=RepairBundle['targets'][number]['files'][number];
export const canonicalText=(text:string)=>text.replace(/\r\n/g,'\n');
const allowedPath=(p:string)=>p.length<=240 && !p.includes('\\') && p.split('/').every(x=>/^[A-Za-z0-9_\-\u3400-\u9fff][A-Za-z0-9_\-.\u3400-\u9fff]*$/.test(x)&&!/[. ]$/.test(x)&&!/^(?:aux|con|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(x))&&/\.(?:py|sql|vue|js|mjs|ts|tsx|json|csv|md|html|css|txt)$/i.test(p);
export function inPatchScope(n:NodeFacts,p:string) {
 if(!allowedPath(p))return false;
 return n.files.some(s=>s===p || (s.endsWith('/**')&&!s.slice(0,-3).includes('*')&&p.startsWith(s.slice(0,-2)))) ||
   !!n.deliverables?.some(d=>d.path===p);
}
export function bundlePlan(r:RunFacts,b:RepairBundle,now:string):ExternalRework{
 if(b.runId!==r.id || !r.frozenAt || r.pausedAt || r.completedAt || !r.supervisor || r.supervisor.awaitingConfirmation) throw new HandoffError('运行不可返工');
 const prior=r.nodes[b.reviewId]?.externalReview, bundleId=digest(JSON.stringify(b));
 if(r.externalRework){if(r.externalRework.bundleId===bundleId)return r.externalRework;throw new HandoffError('另一次外部返工尚未完成');}
 if(prior?.verdict!=='changes_requested' || prior.receiptId!==b.priorReceipt || prior.reviewHead!==b.previousHead)throw new HandoffError('缺少本轮具名不通过收据，或版本已变化');
 if(digest(b.evidence.text)!==b.evidence.sha256 || Buffer.byteLength(JSON.stringify(b))>2*1024*1024)throw new HandoffError('修订证据摘要不符或体积过大',422);
 const ids=new Set<string>(),paths=new Set<string>();
 for(const t of b.targets){const n=Object.hasOwn(r.nodes,t.id)?r.nodes[t.id]:undefined;
  if(!n||ids.has(t.id)||n.type!=='implement'||n.publishedCommit!==t.priorCommit||!n.finishedAt||n.failureReason||r.supervisor.holds[t.id]||n.controlHold)throw new HandoffError('修订节点或原发布版本已变化');
  ids.add(t.id);
  for(const f of t.files){const key=f.path.toLowerCase();if(!inPatchScope(n,f.path)||paths.has(key)||f.text.includes('\0')||f.text!==canonicalText(f.text)||digest(f.text)!==f.sha256||f.beforeSha256===f.sha256)
     throw new HandoffError('只接收原节点范围内的明确、完整、可校验的 UTF-8 修订',422);
    paths.add(key);}
 }
 return {bundleId,priorReceipt:b.priorReceipt,previousHead:b.previousHead,reviewId:b.reviewId,at:now,targets:b.targets.map(t=>({id:t.id,priorCommit:t.priorCommit,paths:t.files.map(f=>f.path)}))};
}
async function inspect(root:string,f:RepairFile){const p=resolve(root,...f.path.split('/'));let previous:string|null=null;
 try{const fd=await openSingleFile(p,undefined,2*1024*1024);try{const bytes=await fd.readFile();const text=bytes.toString('utf8');if(text.includes('\0')||!bytes.equals(Buffer.from(text)))throw new Error('not UTF8');previous=text;}finally{await fd.close();}}
 catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw new HandoffError('修订目标不是可核实的普通文件');}
 if((previous===null?null:digest(canonicalText(previous)))!==f.beforeSha256)throw new HandoffError('原文件内容已经变化：'+f.path);
 return previous;
}
export async function preflightRepairFiles(root:string,n:NodeFacts,files:RepairFile[]){
 for(const f of files){if(!inPatchScope(n,f.path))throw new HandoffError('文件不属于当前节点');await inspect(root,f);}
}
export async function applyRepairFiles(root:string,n:NodeFacts,files:RepairFile[],active:()=>boolean){
 const edits=[];for(const f of files){if(!active()||!inPatchScope(n,f.path))throw new HandoffError('修订已停止或超出范围');
 edits.push({path:f.path,before:await inspect(root,f),after:f.text});} // preflight entire node before touching it
 for(const e of edits){await editProjectFile(root,e,active);}
}
