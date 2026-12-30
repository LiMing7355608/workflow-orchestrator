import { trialReception } from './trial-reception.js';
import type { RunStore } from './store.js';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { archiveSafePath } from './project-zip.js';
import { staticAssets,preflightPage } from './app-runtime-http.js';
import { inspectPython } from './app-runtime-environment.js';
import type { Recipe } from './app-runtime-plan.js';
import { z } from 'zod';
export async function verifiedConditionalPreview(store:RunStore,id:string){
 if(store.isUnavailable(id)||store.recoveryIssue(id)||store.wasDeleted(id))return;
 const candidate=await trialReception({run:id=>store.snapshot.runs[id],root:id=>store.projectWorkspace(id),events:id=>store.eventsForRun(id),busy:id=>Boolean(store.recoveryIssue(id)||store.isUnavailable(id)),now:()=>new Date().toISOString()},id).catch(()=>null);
 if(!candidate?.sourceRun||!candidate.view.branch||candidate.view.mergeStatus!=='conditional-trial-merged'||candidate.view.formalStatus!=='not-accepted'||!candidate.run.pausedAt)return;
 return candidate;
}
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const MiB=1024*1024;
const manifest=z.object({schema:z.literal('smart-library-os-v2/candidate-package-manifest/v1'),package:z.literal('Smart-Library-OS-V2'),fileCount:z.number().int().min(8).max(500),totalBytes:z.number().int().max(64*MiB),startupEntry:z.string(),files:z.array(z.object({path:z.string().max(512).refine(archiveSafePath),bytes:z.number().int().min(0).max(8*MiB),sha256:z.string().regex(/^[a-f0-9]{64}$/)})).max(500)});
const prefix='Smart-Library-OS-V2/';
const invalid=()=>new Error('条件试运行包清单或 ZIP 不一致');
// Accept the original Python-authored regular-file ZIP only; no path traversal,
// extra records, junctions, symlinks, unchecked decompression or mutable source.
export function unpackConditionalCandidate(bytes:Buffer,sha256:string){
 if(bytes.length>32*MiB||digest(bytes)!==sha256)throw invalid();
 const end=bytes.length-22;if(end<0||bytes.readUInt32LE(end)!==0x06054b50||bytes.readUInt32LE(end+4)!==0||bytes.readUInt16LE(end+20)!==0)throw invalid();
 const count=bytes.readUInt16LE(end+10),central=bytes.readUInt32LE(end+16),centralSize=bytes.readUInt32LE(end+12);
 if(!count||count>501||count!==bytes.readUInt16LE(end+8)||central+centralSize!==end)throw invalid();
 let at=central,total=0,localEnd=0;const files=new Map<string,Buffer>(),names=new Set<string>();
 for(let i=0;i<count;i++){
  if(at+46>end||bytes.readUInt32LE(at)!==0x02014b50)throw invalid();
  const flag=bytes.readUInt16LE(at+8),method=bytes.readUInt16LE(at+10),crc=bytes.readUInt32LE(at+16),packed=bytes.readUInt32LE(at+20),size=bytes.readUInt32LE(at+24),n=bytes.readUInt16LE(at+28),extra=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32),disk=bytes.readUInt16LE(at+34),mode=bytes.readUInt32LE(at+38)>>>16,offset=bytes.readUInt32LE(at+42);
  const next=at+46+n;if((flag!==0&&flag!==0x800)||method!==8||extra||comment||disk||(mode&0xf000)!==0x8000||next>end||size>8*MiB||(total+=size)>64*MiB||offset!==localEnd)throw invalid();
  const rawName=bytes.subarray(at+46,next),name=new TextDecoder('utf8',{fatal:true}).decode(rawName);
  if(!name.startsWith(prefix)||!rawName.equals(Buffer.from(name)))throw invalid();
  const path=name.slice(prefix.length),key=path.normalize('NFC').toLowerCase();if(!archiveSafePath(path)||names.has(key)||path.length>512)throw invalid();names.add(key);
  const start=offset+30+n;if(start+packed>central||bytes.readUInt32LE(offset)!==0x04034b50||bytes.readUInt16LE(offset+6)!==flag||bytes.readUInt16LE(offset+8)!==method||bytes.readUInt32LE(offset+14)!==crc||bytes.readUInt32LE(offset+18)!==packed||bytes.readUInt32LE(offset+22)!==size||bytes.readUInt16LE(offset+26)!==n||bytes.readUInt16LE(offset+28)!==0||!bytes.subarray(offset+30,start).equals(rawName))throw invalid();
  const data=inflateRawSync(bytes.subarray(start,start+packed),{maxOutputLength:Math.max(1,size)});if(data.length!==size)throw invalid();files.set(path,data);localEnd=start+packed;at=next;
 }
 if(at!==end||localEnd!==central)throw invalid();
 const m=manifest.parse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(files.get('PACKAGE-MANIFEST.json'))));
 if(m.fileCount!==m.files.length||m.fileCount!==files.size-1||m.totalBytes!==total-files.get('PACKAGE-MANIFEST.json')!.length)throw invalid();
 const accounted=new Set<string>();for(const f of m.files){const data=files.get(f.path);if(accounted.has(f.path)||f.path==='PACKAGE-MANIFEST.json'||!data||data.length!==f.bytes||digest(data)!==f.sha256)throw invalid();accounted.add(f.path);}
 if(!m.startupEntry.includes('deployment/candidate/launch.py')||!['start.bat','stop.bat','deployment/candidate/launch.py','app/main.py','backend/requirements.txt','dist/index.html','dist/v2/ui/app.mjs'].every(p=>files.has(p)))throw invalid();
 const launcher=files.get('deployment/candidate/launch.py')!.toString('utf8');if(!['--app-root','--db','--host','--port','--no-browser'].every(x=>launcher.includes(x)))throw invalid();
 return files;
}
export async function planConditionalCandidate(bytes:Buffer,sha256:string){
 const files=unpackConditionalCandidate(bytes,sha256),assets=staticAssets(files,'dist/');const issue=preflightPage(assets);
 const {python,tool}=await inspectPython();
 const plan:Recipe['plan']={kind:'fullstack',requirements:['已人工签收的独立条件试用包 · SHA-256 与146项清单已核对 · 原应用启动入口 · 不联网安装'],blockers:[],commands:['deployment/candidate/launch.py · 独立临时数据库 · 仅回环动态端口 · no-browser'],environment:{platform:process.platform==='win32'?'Windows':process.platform,tools:[tool,{id:'static',status:'ready',detail:'原 V2 dist/ 及本机包清单已核对。'}]}};
 if(issue)plan.blockers.push(issue);if(!python)plan.blockers.push('缺少本机可用 Python 3.11+；安装原候选包要求的锁定依赖后刷新。');
 if(process.platform!=='win32')plan.blockers.push('此候选包已验证的启动平台为 Windows。');
 const fingerprint=digest(Buffer.from('conditional-v2-offline:'+sha256));plan.preparedFingerprint=fingerprint;
 const recipe:Recipe={plan,native:{dir:'',files,assets,python,fingerprint,launcher:'deployment/candidate/launch.py',isolateOnly:true}};
 return {files,recipe};
}
