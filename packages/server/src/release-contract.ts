import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import type { AcceptanceCase, SavedTaskFiles } from '@orchestrator/core';
import { archiveSafePath } from './project-zip.js';
import {openSingleFile} from './single-file.js';
import { compareExpectedJson, decodeEvidence } from './field-check.js';

const archiveLimit = 16 * 1024 * 1024;
const jsonLimit = 64 * 1024;
type Stamp = NonNullable<SavedTaskFiles['archive']>;
type Entry = { offset: number; packed: number; size: number; name: Buffer };
const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const invalid = () => new Error('unsupported archive');

async function snapshot(path:string, bytes:number) {
  const handle=await open(path,'r');
  try {
    const stat=await handle.stat();
    if(!stat.isFile() || stat.size!==bytes) return null;
    const result=Buffer.alloc(bytes+1);
    let offset=0;
    while(offset<result.length){
      const {bytesRead}=await handle.read(result,offset,result.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    return offset===bytes?result.subarray(0,offset):null;
  } finally { await handle.close(); }
}

// Accept only the classic archive layout emitted by writeProjectZip. These contract checks never
// unpack to disk or execute project scripts. The hash check precedes indexing.
function indexedEntries(bytes:Buffer,wanted?:Set<string>){
  const end=bytes.length-22;
  if(end<0 || bytes.readUInt32LE(end)!==0x06054b50 || bytes.readUInt32LE(end+4)!==0 || bytes.readUInt16LE(end+20)!==0)throw invalid();
  const count=bytes.readUInt16LE(end+10), central=bytes.readUInt32LE(end+16), size=bytes.readUInt32LE(end+12);
  if(count!==bytes.readUInt16LE(end+8) || central+size!==end || count>10000)throw invalid();
  const entries=new Map<string,Entry>();
  let cursor=central;
  for(let i=0;i<count;i++){
    if(cursor+46>end || bytes.readUInt32LE(cursor)!==0x02014b50 ||
      bytes.readUInt16LE(cursor+8)!==0x808 || bytes.readUInt16LE(cursor+10)!==8 ||
      bytes.readUInt16LE(cursor+30)!==0 || bytes.readUInt16LE(cursor+32)!==0 || bytes.readUInt16LE(cursor+34)!==0)throw invalid();
    const next=cursor+46+bytes.readUInt16LE(cursor+28);
    if(next>end)throw invalid();
    const name=bytes.subarray(cursor+46,next), path=name.toString('utf8');
    if(!wanted || wanted.has(path)){
      if(entries.has(path))throw invalid();
      entries.set(path,{name,offset:bytes.readUInt32LE(cursor+42),packed:bytes.readUInt32LE(cursor+20),size:bytes.readUInt32LE(cursor+24)});
    }
    cursor=next;
  }
  if(cursor!==end)throw invalid();
  return {entries,central};
}

function zipEntry(bytes:Buffer, entry:Entry, central:number, limit=jsonLimit) {
  const {offset,packed,size,name}=entry;
  const start=offset+30+name.length;
  if(size>limit || start+packed+16>central || bytes.readUInt32LE(offset)!==0x04034b50 ||
    bytes.readUInt16LE(offset+6)!==0x808 || bytes.readUInt16LE(offset+8)!==8 ||
    bytes.readUInt16LE(offset+26)!==name.length || bytes.readUInt16LE(offset+28)!==0 ||
    !bytes.subarray(offset+30,start).equals(name) || bytes.readUInt32LE(start+packed)!==0x08074b50 ||
    bytes.readUInt32LE(start+packed+8)!==packed || bytes.readUInt32LE(start+packed+12)!==size)throw invalid();
  const raw=inflateRawSync(bytes.subarray(start,start+packed),{maxOutputLength:limit});
  if(raw.length!==size)throw invalid();
  return raw;
}

// Fixed-profile callers must authenticate the ZIP before reading any runnable entry.
export function readFixedArchiveFiles(bytes: Buffer, names: readonly string[]) {
  const { entries, central } = indexedEntries(bytes, new Set(names));
  return new Map(names.map(name => {
    const entry = entries.get(name);
    if (!entry) throw invalid();
    return [name, zipEntry(bytes, entry, central)] as const;
  }));
}

export function releaseRuleDigest(cases:readonly AcceptanceCase[]) {
  const recipe = cases.map(c=>[c.check??null,c.path,c.field,c.equals,c.scenario,c.blocking]);
  return createHash('sha256').update(JSON.stringify(['archive-json-check/v1',recipe])).digest('hex');
}

export async function verifyReleaseContract(path:string,stamp:Stamp,commit:string,cases:readonly AcceptanceCase[]) {
  if(stamp.algorithm!=='sha256' || !sha.test(commit) || stamp.commit!==commit || !/^[a-f0-9]{64}$/.test(stamp.digest) ||
      !Number.isInteger(stamp.bytes) || stamp.bytes<22 || stamp.bytes>archiveLimit ||
      cases.length<1 || cases.length>9 || cases.some(c=>!archiveSafePath(c.path) || !/\.json$/i.test(c.path)))
    return {status:'unavailable' as const};
  try{
    const bytes=await snapshot(path,stamp.bytes);
    if(!bytes || createHash('sha256').update(bytes).digest('hex')!==stamp.digest)return {status:'mismatch' as const};
    const {entries,central}=indexedEntries(bytes,new Set(cases.map(c=>c.path)));
    const documents=new Map<string,string|null>();
    for(const [name,entry] of entries){
      try{documents.set(name,decodeEvidence(zipEntry(bytes,entry,central)));}
      catch{documents.set(name,null);}
    }
    const checks=cases.map(c=>{
      const raw=documents.get(c.path);
      const meta={...(c.check?{check:c.check}:{}),path:c.path,field:c.field,expected:c.equals,scenario:c.scenario,blocking:c.blocking};
      if(raw===undefined)return {...meta,status:'failed' as const,reason:'最终 ZIP 缺少该文件。'};
      if(raw===null)return {...meta,status:'unavailable' as const,reason:'文件格式不受支持或超过 64 KiB。'};
      return {...compareExpectedJson(raw,c),...meta};
    });
    const required=checks.filter(c=>c.blocking);
    const status=required.some(c=>c.status==='failed')?'failed' as const:required.length===0 || required.some(c=>c.status==='unavailable')
      ?'unavailable' as const:'passed' as const;
    const counts = { passed:0, failed:0, unavailable:0 };
    for (const check of checks) counts[check.status]++;
    // This receipt attests a calculation on these bytes, not executable behavior.
    const evidence = { schema:'workflow-archive-evidence/v1' as const, scope:'archive-json' as const,
      archiveSha256:stamp.digest, rulesSha256:releaseRuleDigest(cases), commit,
      outcome:status, counts, required:required.length, behavior:'not-executed' as const,
      humanApproval:'unchanged' as const, signed:false as const };
    return {status,checks,digest:stamp.digest,commit,evidence};
  }catch{return {status:'unavailable' as const};}
}

/** Only the original journaled archive may become a runnable project. Authenticate
 * the same bounded bytes we unpack. Never reuse or follow the mutable output tree. */
export async function runtimeArchive(path: string, stamp: Stamp, commit: string) {
  const MiB = 1024 * 1024;
  if (!sha.test(commit) || stamp.algorithm !== 'sha256' || stamp.commit !== commit ||
      !/^[a-f0-9]{64}$/.test(stamp.digest) || !Number.isSafeInteger(stamp.bytes) ||
      stamp.bytes < 22 || stamp.bytes > 32 * MiB) throw invalid();
  const bytes = await snapshot(path, stamp.bytes);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== stamp.digest) throw invalid();
  return unpackRuntimeArchive(bytes);
}

/** Read bounded authenticated bytes through one no-link descriptor. The
 * independent reviewer never extracts a file or opens a mutable worktree. */
export async function iterationReviewArchive(path:string,stamp:Stamp,commit:string){
  const MiB=1024*1024;
  if(!sha.test(commit)||stamp.algorithm!=='sha256'||stamp.commit!==commit||! /^[a-f0-9]{64}$/.test(stamp.digest)||
    !Number.isSafeInteger(stamp.bytes)||stamp.bytes<22||stamp.bytes>32*MiB)throw invalid();
  const handle=await openSingleFile(path,stamp.bytes,32*MiB);
  try{
    const bytes=Buffer.alloc(stamp.bytes+1);let at=0;
    while(at<bytes.length){const {bytesRead}=await handle.read(bytes,at,bytes.length-at,at);if(!bytesRead)break;at+=bytesRead;}
    const actual=bytes.subarray(0,at);
    if(at!==stamp.bytes||createHash('sha256').update(actual).digest('hex')!==stamp.digest)throw invalid();
    return unpackRuntimeArchive(actual);
  }finally{await handle.close();}
}
function unpackRuntimeArchive(bytes:Buffer){
  const MiB=1024*1024;
  const { entries, central } = indexedEntries(bytes);
  const keys = new Set<string>();
  const files = new Map<string, Buffer>();
  let total = 0;
  for (const [name, entry] of entries) {
    const key = name.normalize('NFC').toLowerCase();
    total += entry.size;
    if (!archiveSafePath(name) || keys.has(key) || !entry.name.equals(Buffer.from(name)) ||
        entries.size > 4096 || total > 64 * MiB || entry.size > 8 * MiB) throw invalid();
    keys.add(key);
    files.set(name, zipEntry(bytes, entry, central, 8 * MiB));
  }
  return files;
}
