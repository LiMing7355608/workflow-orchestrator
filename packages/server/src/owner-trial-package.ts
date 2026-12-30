import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,writeFile,rename,rm,lstat} from 'node:fs/promises';
import {dirname,join,resolve,sep} from 'node:path';
import type {ApprovalRecord,RunFacts} from '@orchestrator/core';
import {ownedPath,projectOutputPath,isMissing} from './project-files.js';
import {archiveSafePath,writeProjectZip} from './project-zip.js';
import {publishedBlobs,readConditionalBlob} from './published-snapshot.js';

const hash=(x:Buffer|string)=>createHash('sha256').update(x).digest('hex');
const fileLimit=96*1024*1024, totalLimit=256*1024*1024;
export function ownerTrialBasis(r:RunFacts,a:ApprovalRecord){
 const review=r.nodes[a.nodeId],inputs=a.verifiedInputs??[];
 if(!a.ownerReview||!review||!inputs.length)return;
 const gates=Object.values(r.nodes).filter(n=>n.type==='approval'&&n.dependsOn.includes(review.id)&&!n.startedAt&&!n.finishedAt);
 if(gates.length!==1)return;const gate=gates[0]!;
 const merges=Object.values(r.nodes).filter(n=>n.action==='merge'&&n.dependsOn.includes(gate.id)&&!n.finishedAt&&!n.startedAt);
 if(merges.length!==1)return;const merge=merges[0]!;
 const complete=(id:string)=>!!r.nodes[id]?.finishedAt&&!r.nodes[id]?.failureReason&&!r.nodes[id]?.evidenceStale&&
   (r.nodes[id]?.type!=='review'||r.nodes[id]?.verdict==='approved');
 if(gate.dependsOn.some(id=>id!==review.id&&!complete(id))||merge.dependsOn.some(id=>id!==gate.id&&id!==review.id&&!complete(id))||
    Object.values(r.nodes).some(n=>n.ownerReviewGate&&n.id!==review.id))return;
 const set=new Set(inputs.map(i=>i.nodeId));
 if(Object.values(r.nodes).some(n=>n.type==='implement'&&n.action!=='merge'&&n.delivery?.storage!=='evidence'&&
       (n.files.length||n.deliverables?.length)&&!set.has(n.id)))return;
 const sources=inputs.flatMap(i=>{const n=r.nodes[i.nodeId];if(n?.delivery?.storage==='evidence')return [];
   return [{...i,revision:n?.delivery?.revision,files:n?.delivery?.files??[],removed:n?.delivery?.removed??[]}];});
 if(sources.length===0||sources.some(s=>!s.revision||!r.nodes[s.nodeId]?.finishedAt||r.nodes[s.nodeId]?.failureReason||
   s.commit!==r.nodes[s.nodeId]?.publishedCommit||!s.files.length||s.files.some(f=>!archiveSafePath(f.path)||f.path.startsWith('-')||
     f.path.split('/').some(p=>p.startsWith('.')||/[. ]$/.test(p)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:[.]|$)/i.test(p))||
     !Number.isSafeInteger(f.bytes)||f.bytes<0||f.bytes>fileLimit)))return;
 const files=sources.flatMap(s=>s.files);
 if(files.length>800||files.reduce((v,f)=>v+f.bytes,0)>totalLimit)return;
 const kept=new Set(files.map(f=>f.path.normalize('NFC').toLowerCase()));
 if(sources.some(s=>s.removed.some(p=>kept.has(p.normalize('NFC').toLowerCase()))))return;
 const projection=hash(JSON.stringify(['conditional-published-snapshot-v1',r.id,r.supervisor?.graphVersion,review.id,gate.id,merge.id,a.id,a.ownerReview,sources]));
 return {gateId:gate.id,mergeId:merge.id,projection,sources};
}
export async function conditionalArchivePath(root:string,r:RunFacts,token:string){
 return ownedPath(await projectOutputPath(root,r.id),'conditional-trials',token,'conditional-delivery.zip');
}
export async function mergeConditionalSnapshot(root:string,r:RunFacts,a:ApprovalRecord,b:NonNullable<ReturnType<typeof ownerTrialBasis>>,stillCurrent:()=>boolean){
 const token=a.ownerChoice?.token;
 if(!token||a.ownerChoice?.kind!=='waive'||a.ownerTrial?.stage!=='accepted'||a.ownerTrial.projection!==b.projection||!stillCurrent())throw Error('条件审批已失效。');
 const destination=await conditionalArchivePath(root,r,token),out=dirname(dirname(destination));
 await mkdir(out,{recursive:true});const temp=await mkdtemp(join(out,'conditional-stage-')),tree=join(temp,'payload'),bundle=join(temp,'bundle');
 try{
   await mkdir(tree);await mkdir(bundle);
   const entries=new Map<string,{path:string;hash:string;bytes:number}>(),errors:string[]=[];
   for(const s of b.sources){
     const blobs=await publishedBlobs(root,r.id,s.nodeId,s.commit,s.files.map(f=>f.path));
     for(const f of s.files){
       const blob=blobs.get(f.path),key=f.path.normalize('NFC').toLowerCase(),old=entries.get(key);
       if(!blob||blob.size!==f.bytes||old&&(old.path!==f.path||old.hash!==blob.hash)){errors.push(f.path);continue;}
       if(old)continue;
       const data=await readConditionalBlob(root,blob,fileLimit);
       const path=resolve(tree,...f.path.split('/'));
       if(!path.startsWith(resolve(tree)+sep))throw Error('非法交付路径。');
       await mkdir(dirname(path),{recursive:true});await writeFile(path,data,{flag:'wx'});
       entries.set(key,{path:f.path,hash:blob.hash,bytes:data.length});
     }
   }
   if(errors.length||!entries.size)throw Error('冻结文件缺失或同名内容冲突，未合并，也未重跑。');
   const stamp=await writeProjectZip(tree,join(bundle,'conditional-delivery.zip'));
   const result={digest:stamp.digest,bytes:stamp.bytes,fileCount:entries.size};
   const receipt=JSON.stringify({schema:'conditional-published-snapshot-v1',scope:'conditional-only',formalStatus:'not-accepted',
     runId:r.id,graphVersion:r.supervisor?.graphVersion,sourceInputs:a.verifiedInputs,originalReview:a.ownerReview,ownerApproval:a.ownerTrial,
     package:result,files:[...entries.values()].sort((a,b)=>a.path.localeCompare(b.path))},null,2);
   await writeFile(join(bundle,'conditional-delivery-receipt.json'),receipt,{flag:'wx'});
   for(const s of b.sources)await publishedBlobs(root,r.id,s.nodeId,s.commit,[]);
   if(!stillCurrent())throw Error('发布或审批在合并期间变化，未交付。');
   try{await rename(bundle,dirname(destination));}
   catch(err){if(!['EEXIST','EPERM','ENOTEMPTY','EACCES'].includes((err as NodeJS.ErrnoException).code??''))throw err;
     const meta=await lstat(destination);if(!meta.isFile()||meta.isSymbolicLink()||meta.nlink!==1||meta.size!==result.bytes||
       hash(await readFile(destination))!==result.digest||await readFile(await ownedPath(dirname(destination),'conditional-delivery-receipt.json'),'utf8')!==receipt)
       throw Error('同一审批已有不同交付，未覆盖。');}
   return result;
 }finally{if(dirname(resolve(temp))===resolve(out)&&temp.startsWith(join(out,'conditional-stage-')))await rm(temp,{recursive:true,force:true}).catch(()=>{});}
}
