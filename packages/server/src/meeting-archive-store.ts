import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { MeetingArchivePublication, MeetingArchiveView } from '../../core/src/meeting-archive.js';
import { archiveKinds,archiveNames,sha,type ArchiveCandidate } from './meeting-archive-content.js';
import { ownedPath,isMissing } from './project-files.js';
import { sealHumanBrief } from './meeting-brief-file.js';

const directoryName='publication',manifestName='publication-manifest.json',transactionName='publication-transaction.json';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const publicationSchema=z.object({revision:z.number().int().nonnegative(),round:z.number().int().nonnegative(),outcome:z.enum(['formal','conditional']),reportSha256:digest,publishedAt:z.string().min(1).max(50)}).strict();
const fileSchema=z.object({bytes:z.number().int().nonnegative().max(32*1024*1024),sha256:digest}).strict();
const manifestSchema=z.object({version:z.literal(1),meetingId:z.string().regex(/^meeting-[a-f0-9-]+$/i),publication:publicationSchema,files:z.object({plan:fileSchema,spec:fileSchema,review:fileSchema,handoff:fileSchema}).strict()}).strict();
const txSchema=z.object({version:z.literal(1),token:z.string().uuid(),previous:manifestSchema.optional(),next:manifestSchema}).strict();
type Manifest=z.infer<typeof manifestSchema>;type Transaction=z.infer<typeof txSchema>;
const serialized=(value:unknown)=>JSON.stringify(value,null,2)+'\n';
const samePin=(a:MeetingArchivePublication,b:MeetingArchivePublication)=>a.round===b.round&&a.revision===b.revision&&a.reportSha256===b.reportSha256&&a.outcome===b.outcome;
const sameManifest=(a:Manifest|undefined,b:Manifest|undefined)=>!!a&&!!b&&a.meetingId===b.meetingId&&samePin(a.publication,b.publication)&&archiveKinds.every(k=>a.files[k].bytes===b.files[k].bytes&&a.files[k].sha256===b.files[k].sha256);
const manifestFor=(c:ArchiveCandidate):Manifest=>({version:1,meetingId:c.meetingId,publication:c.publication,files:Object.fromEntries(archiveKinds.map(k=>[k,{bytes:Buffer.byteLength(c.contents[k]),sha256:sha(c.contents[k])}])) as Manifest['files']});
const older=(a:MeetingArchivePublication,b:MeetingArchivePublication)=>a.revision<b.revision||a.revision===b.revision&&a.round<b.round;
const fail=(message:string):never=>{throw new Error(message);};
async function entry(path:string){try{return await lstat(path);}catch(e){if(isMissing(e))return;throw e;}}
async function regular(path:string,max=32*1024*1024){
 const info=await entry(path);if(!info)return;
 if(!info.isFile()||info.isSymbolicLink()||info.size>max)fail('归档路径不是受管普通文件。');
 return await readFile(path);
}
async function contentsMatch(path:string,expected:{bytes:number;sha256:string}){
 try{const bytes=await regular(path,expected.bytes);return bytes?bytes.length===expected.bytes&&sha(bytes)===expected.sha256?'saved':'conflict':'missing';}
 catch{return 'conflict' as const;}
}
async function parseManifest(dir:string,id:string){
 const raw=await regular(await ownedPath(dir,manifestName),128*1024);if(!raw)return;
 const m=manifestSchema.parse(JSON.parse(raw.toString('utf8')));if(m.meetingId!==id)fail('归档不属于当前会议。');return m;
}
interface Inspection{exists:boolean;intact:boolean;manifest?:Manifest;directory?:string;files:MeetingArchiveView['files'];extra:boolean}
async function inspect(base:string,name:string,id:string):Promise<Inspection>{
 const missing=archiveKinds.map(kind=>({kind,name:archiveNames[kind],state:'missing' as const}));
 try{
  const dir=await ownedPath(base,name),info=await entry(dir);if(!info)return {exists:false,intact:false,files:missing,extra:false};
  if(!info.isDirectory()||info.isSymbolicLink())return {exists:true,intact:false,files:missing.map(f=>({...f,state:'conflict'})),extra:true};
  let manifest:Manifest|undefined;try{manifest=await parseManifest(dir,id);}catch{/* Untrusted/modified receipt. */}
  if(!manifest)return {exists:true,intact:false,files:missing.map(f=>({...f,state:'conflict'})),extra:true};
  const allowed=new Set([manifestName,...Object.values(archiveNames)]),extra=(await readdir(dir)).some(s=>!allowed.has(s));
  const files=await Promise.all(archiveKinds.map(async kind=>{
   const name=archiveNames[kind];let state:MeetingArchiveView['files'][number]['state'];
   try{state=await contentsMatch(await ownedPath(dir,name),manifest!.files[kind]);}catch{state='conflict';}
   return {kind,name,path:join(dir,name),state};
  }));
  return {exists:true,intact:!extra&&files.every(f=>f.state==='saved'),manifest,directory:dir,files,extra};
 }catch{return {exists:true,intact:false,files:missing.map(f=>({...f,state:'failed'})),extra:true};}
}
const stageName=(t:Transaction)=>'publication-stage-'+t.token;
const previousName=(t:Transaction)=>'publication-previous-'+t.token;
async function journal(base:string,id:string){
 const path=await ownedPath(base,transactionName),raw=await regular(path,256*1024);if(!raw)return;
 const t=txSchema.parse(JSON.parse(raw.toString('utf8')));if(t.next.meetingId!==id||t.previous&&t.previous.meetingId!==id)fail('归档事务不属于此会议。');
 return t;
}
async function removeJournal(base:string,t:Transaction){
 const path=await ownedPath(base,transactionName),existing=await regular(path,256*1024);
 if(!existing||serialized(txSchema.parse(JSON.parse(existing.toString('utf8'))))!==serialized(txSchema.parse(t)))fail('归档事务记录发生变化。');
 await unlink(path);
}
/** Delete only a transaction-specific folder proven to contain our exact expected files.
 * No recursive removal of unknown contents; a user modification preserves the folder. */
async function discard(base:string,name:string,m:Manifest,partial=false){
 const dir=await ownedPath(base,name),info=await entry(dir);if(!info)return;
 if(!info.isDirectory()||info.isSymbolicLink())fail('归档暂存目录无法安全清理。');
 const files=await readdir(dir),allowed=new Set([manifestName,...Object.values(archiveNames)]);
 if(files.some(f=>!allowed.has(f)))fail('暂存目录含未知文件，已保留。');
 if(!partial&&!((await inspect(base,name,m.meetingId)).intact))fail('旧归档内容已变化，已保留。');
 for(const file of files){
  const path=await ownedPath(dir,file);
  if(file===manifestName){const stored=await parseManifest(dir,m.meetingId);if(!sameManifest(stored,m))fail('暂存清单已变化，已保留。');}
  else{const kind=archiveKinds.find(k=>archiveNames[k]===file)!;if(await contentsMatch(path,m.files[kind])!=='saved')fail('暂存文件已被修改，已保留。');}
 }
 for(const file of files){
  const path=await ownedPath(dir,file);
  if(file===manifestName){if(!sameManifest(await parseManifest(dir,m.meetingId),m))fail('暂存清单已变化，已保留。');}
  else{const kind=archiveKinds.find(k=>archiveNames[k]===file)!;if(await contentsMatch(path,m.files[kind])!=='saved')fail('暂存文件已变化，已保留。');}
  await unlink(path);
 }
 await rmdir(dir); // fails closed if anything else appeared
}
async function prepareStage(base:string,t:Transaction,c:ArchiveCandidate){
 if(!sameManifest(manifestFor(c),t.next))fail('出版源发生变化，不能重建此归档。');
 const dir=await ownedPath(base,stageName(t));const info=await entry(dir);
 if(!info)await mkdir(dir);
 else if(!info.isDirectory()||info.isSymbolicLink())fail('归档暂存目录冲突。');
 const allowed=new Set([manifestName,...Object.values(archiveNames)]);
 if((await readdir(dir)).some(f=>!allowed.has(f)))fail('归档暂存目录含未知文件。');
 for(const kind of archiveKinds)if(await sealHumanBrief(await ownedPath(dir,archiveNames[kind]),c.contents[kind])!=='sealed')fail('归档文件无法安全落盘。');
 if(await sealHumanBrief(await ownedPath(dir,manifestName),serialized(t.next))!=='sealed')fail('归档清单无法安全落盘。');
 const prepared=await inspect(base,stageName(t),t.next.meetingId);
 if(!prepared.intact||!sameManifest(prepared.manifest,t.next))fail('暂存归档校验不一致。');
}
async function restorePrevious(base:string,t:Transaction){
 const prior=await inspect(base,previousName(t),t.next.meetingId);
 if(!prior.exists)return;
 // If somebody created the final path in the meantime, preserve the previous directory
 // and never replace an unowned entry.
 const current=await ownedPath(base,directoryName);
 if(await entry(current))fail('当前目录已被其他文件占用，上一出版件保留在受管暂存目录。');
 await rename(await ownedPath(base,previousName(t)),current);
}
async function cancel(base:string,t:Transaction){
 const current=await inspect(base,directoryName,t.next.meetingId);
 if(t.previous){
  const prior=await inspect(base,previousName(t),t.next.meetingId);
  if(!current.exists&&prior.exists)await restorePrevious(base,t);
  else if(!current.intact||!sameManifest(current.manifest,t.previous)||prior.exists)fail('已有出版文件发生变化，未覆盖。');
 }else if(current.exists)fail('目标目录存在未知内容，未覆盖。');
 await discard(base,stageName(t),t.next,true);
 await removeJournal(base,t);
}
async function finish(base:string,t:Transaction,c:ArchiveCandidate|undefined,stillCurrent:()=>boolean){
 let current=await inspect(base,directoryName,t.next.meetingId);
 if(current.intact&&sameManifest(current.manifest,t.next)){
  if(t.previous)await discard(base,previousName(t),t.previous,true);
  await discard(base,stageName(t),t.next,true);await removeJournal(base,t);return;
 }
 if(!c||!samePin(c.publication,t.next.publication)||!stillCurrent()){await cancel(base,t);return;}
 let staged=await inspect(base,stageName(t),t.next.meetingId);
 if(!staged.intact||!sameManifest(staged.manifest,t.next)){
  if(!sameManifest(manifestFor(c),t.next)){await cancel(base,t);return;}
  await prepareStage(base,t,c);staged=await inspect(base,stageName(t),t.next.meetingId);
 }
 if(!stillCurrent()){await cancel(base,t);return;}
 const old=await inspect(base,previousName(t),t.next.meetingId);
 if(t.previous){
  if(current.exists){
   if(!current.intact||!sameManifest(current.manifest,t.previous)||old.exists)fail('上一出版件已被修改或目录冲突，未覆盖。');
   await rename(await ownedPath(base,directoryName),await ownedPath(base,previousName(t)));
   const moved=await inspect(base,previousName(t),t.next.meetingId);
   if(!moved.intact||!sameManifest(moved.manifest,t.previous)){await restorePrevious(base,t);fail('上一出版件在替换前发生变化，未覆盖。');}
  }else if(!old.intact||!sameManifest(old.manifest,t.previous)){if(old.exists)await restorePrevious(base,t);fail('上一出版件无法核对，未覆盖。');}
 }else if(current.exists||old.exists)fail('目标目录已存在未知内容，未覆盖。');
 if(!stillCurrent()){await cancel(base,t);return;}
 try{
  const destination=await ownedPath(base,directoryName);
  if(await entry(destination))fail('目标目录已被占用，未覆盖。');
  await rename(await ownedPath(base,stageName(t)),destination);
 }catch(error){
  if(t.previous&&!await entry(await ownedPath(base,directoryName)))await restorePrevious(base,t);
  throw error;
 }
 current=await inspect(base,directoryName,t.next.meetingId);
 if(!current.intact||!sameManifest(current.manifest,t.next))fail('出版后归档校验失败，旧版暂存文件保留。');
 if(t.previous)await discard(base,previousName(t),t.previous,true);
 await removeJournal(base,t);
}
/** Existing current publication gets its fixed directory and filenames replaced as a checked
 * directory transaction. Pending/conditional iterations never replace a prior formal edition. */
export async function publishMeetingArchive(base:string,id:string,c:ArchiveCandidate|undefined,stillCurrent=()=>true):Promise<void>{
 const priorTx=await journal(base,id);
 if(priorTx)await finish(base,priorTx,c,stillCurrent);
 if(!c||!stillCurrent())return;
 const current=await inspect(base,directoryName,id);
 if(current.exists&&!current.intact)fail('现有归档含有修改、缺失或未知文件；未覆盖。');
 const previous=current.manifest;
 if(previous&&(samePin(previous.publication,c.publication)||older(c.publication,previous.publication)||previous.publication.outcome==='formal'&&c.publication.outcome==='conditional'))return;
 const t:Transaction={version:1,token:randomUUID(),...(previous?{previous}:{}),next:manifestFor(c)};
 const path=await ownedPath(base,transactionName);
 if(await sealHumanBrief(path,serialized(t))!=='sealed')fail('无法安全创建归档事务。');
 await finish(base,t,c,stillCurrent);
}
export async function meetingArchiveView(base:string,id:string,currentPin:MeetingArchivePublication|undefined,errorMessage?:string):Promise<MeetingArchiveView>{
 const observed=await inspect(base,directoryName,id);let pending=false;
 try{pending=!!await journal(base,id);}catch{pending=true;}
 const publication=observed.manifest?.publication;
 const common={...(publication?{publication}:{}),...(observed.directory?{directory:observed.directory}:{}),files:observed.files};
 if(pending||observed.exists&&!observed.intact||errorMessage)return {...common,status:'error',message:errorMessage||'归档未通过完整性核对或仍有恢复事务；现有文件未被强制覆盖。'};
 if(!publication)return {...common,status:currentPin?'error':'pending',message:currentPin?'本轮出版件尚未完成自动归档。':'尚未出版可核对的完整计划。'};
 if(currentPin&&samePin(publication,currentPin))return {...common,status:publication.outcome==='formal'?'ready':'conditional'};
 if(publication.outcome==='formal'&&(!currentPin||currentPin.outcome==='conditional'))return {...common,status:'protected',message:'当前迭代待确认，上一正式出版件保留不变。'};
 return {...common,status:'pending',message:'上一已保存的归档仍保留；当前迭代未正式出版。'};
}
