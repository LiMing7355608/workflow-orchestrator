import { randomUUID } from 'node:crypto';
import { cp,mkdir,mkdtemp,readFile,readdir,realpath,rename,rm,stat,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect,it,afterEach } from 'vitest';
import { archiveHtml,archiveNames,sha,type ArchiveCandidate } from '../src/meeting-archive-content.js';
import { publishMeetingArchive,meetingArchiveView } from '../src/meeting-archive-store.js';
const id='meeting-abc',roots:string[]=[];
async function sandbox(){const root=await realpath(await mkdtemp(join(tmpdir(),'publication-archive-contract-')));roots.push(root);return root;}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true,maxRetries:3});});
function candidate(round:number,outcome:'formal'|'conditional'):ArchiveCandidate{
 const spec='本轮方案 '+round+'\n';
 return {meetingId:id,publication:{round,revision:0,outcome,reportSha256:sha(spec),publishedAt:'2026-01-01T00:00:00Z'},contents:{plan:archiveHtml('标题','# 规划'+round+'\n\n## 前端需求\n\n页面 A',outcome),spec,review:archiveHtml('复核','# 状态\n\n明确风险 '+round,outcome),handoff:JSON.stringify({round})+'\n'}};
}
const manifest=async(dir:string)=>JSON.parse(await readFile(join(dir,'publication-manifest.json'),'utf8'));
const files=async(base:string)=>Object.fromEntries(await Promise.all(Object.entries(archiveNames).map(async([k,name])=>[k,await readFile(join(base,'publication',name),'utf8')])));
it('same fixed current directory, idempotent retry, newer formal replaces once and conditional protects the old formal',async()=>{
 const base=await sandbox(),a=candidate(1,'conditional'),b=candidate(2,'formal'),c=candidate(3,'conditional'),d=candidate(4,'formal');
 expect((await meetingArchiveView(base,id,undefined)).status).toBe('pending');
 await publishMeetingArchive(base,id,a);expect((await meetingArchiveView(base,id,a.publication)).status).toBe('conditional');
 const p=join(base,'publication','project-plan.html'),stamp=(await stat(p)).mtimeMs;
 await publishMeetingArchive(base,id,a);expect((await stat(p)).mtimeMs).toBe(stamp);
 await publishMeetingArchive(base,id,b);expect((await meetingArchiveView(base,id,b.publication)).status).toBe('ready');expect(await files(base)).toEqual(b.contents);
 await publishMeetingArchive(base,id,c);expect((await meetingArchiveView(base,id,c.publication)).status).toBe('protected');expect(await files(base)).toEqual(b.contents);
 await publishMeetingArchive(base,id,d);expect(await files(base)).toEqual(d.contents);expect(await readdir(base)).toEqual(['publication']);
 expect((await meetingArchiveView(base,id,d.publication)).files.every(f=>f.state==='saved')).toBe(true);
});
it('keeps user edits, manually populated directories and conflicting foreign contents untouched',async()=>{
 const base=await sandbox(),a=candidate(1,'formal'),b=candidate(2,'formal');
 await publishMeetingArchive(base,id,a);const file=join(base,'publication','project-plan.html');
 await writeFile(file,'我的手工修订');
 await expect(publishMeetingArchive(base,id,b)).rejects.toThrow('修改');
 const view=await meetingArchiveView(base,id,b.publication);expect(view.status).toBe('error');expect(view.files.find(f=>f.kind==='plan')?.state).toBe('conflict');expect(await readFile(file,'utf8')).toBe('我的手工修订');
 const other=await sandbox();await mkdir(join(other,'publication'));await writeFile(join(other,'publication','notes.txt'),'不属于程序');
 await expect(publishMeetingArchive(other,id,a)).rejects.toThrow();expect(await readFile(join(other,'publication','notes.txt'),'utf8')).toBe('不属于程序');
 const third=await sandbox();await publishMeetingArchive(third,id,a);await writeFile(join(third,'publication','notes.txt'),'用户附注');
 await expect(publishMeetingArchive(third,id,b)).rejects.toThrow();expect(await readFile(join(third,'publication','notes.txt'),'utf8')).toBe('用户附注');
});
async function interrupt(base:string,a:ArchiveCandidate,b:ArchiveCandidate,phase:'moved'|'committed'|'staged'){
 await publishMeetingArchive(base,id,a);const source=await sandbox();await publishMeetingArchive(source,id,b);
 const current=join(base,'publication'),token=randomUUID(),stage=join(base,'publication-stage-'+token),backup=join(base,'publication-previous-'+token);
 await cp(join(source,'publication'),stage,{recursive:true,errorOnExist:true,force:false});
 const previous=await manifest(current),next=await manifest(stage);
 await writeFile(join(base,'publication-transaction.json'),JSON.stringify({version:1,token,previous,next},null,2)+'\n',{flag:'wx'});
 if(phase!=='staged')await rename(current,backup);
 if(phase==='committed')await rename(stage,current);
 return {backup,stage,current};
}
it('recovers interruption after moving old or installing new, plus cancellation of an obsolete pending transaction',async()=>{
 const a=candidate(1,'formal'),b=candidate(2,'formal');
 for(const phase of ['moved','committed','staged'] as const){
  const base=await sandbox();await interrupt(base,a,b,phase);await publishMeetingArchive(base,id,b);
  expect(await files(base)).toEqual(b.contents);expect(await readdir(base)).toEqual(['publication']);
 }
 const cancel=await sandbox();await interrupt(cancel,a,b,'moved');await publishMeetingArchive(cancel,id,undefined);
 expect(await files(cancel)).toEqual(a.contents);expect(await readdir(cancel)).toEqual(['publication']);
});
it('can finish cleanup after crash during removal of verified old copy; unknown backup contents remain',async()=>{
 const a=candidate(1,'formal'),b=candidate(2,'formal'),base=await sandbox();
 const {backup}=await interrupt(base,a,b,'committed');await rm(join(backup,'project-plan.html'));
 await publishMeetingArchive(base,id,b);expect(await readdir(base)).toEqual(['publication']);expect(await files(base)).toEqual(b.contents);
 const conflict=await sandbox(),tx=await interrupt(conflict,a,b,'committed');await writeFile(join(tx.backup,'user.txt'),'保留');
 await expect(publishMeetingArchive(conflict,id,b)).rejects.toThrow();expect(await readFile(join(tx.backup,'user.txt'),'utf8')).toBe('保留');
});
it('offline HTML treats model markup, external URLs and escaped table pipes as text',()=>{
 const page=archiveHtml('<script>alert(1)</script>','# 真实方案\n\n## 用户角色\n\n<script>alert(1)</script> https://example.org\n\n| 事项 | 内容 |\n| --- | --- |\n| 栏目 | a\\|b |','出版');
 expect(page).toContain('Content-Security-Policy');expect(page).toContain('&lt;script&gt;');expect(page).not.toMatch(/<script|href="https?:|src=/iu);expect(page).toContain('<td>a|b</td>');expect(page).toContain('href="#section-2"');
});
