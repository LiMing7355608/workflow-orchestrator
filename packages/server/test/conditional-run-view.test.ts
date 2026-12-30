import { createHash } from 'node:crypto';
import { readFile,mkdtemp,mkdir,copyFile,rm } from 'node:fs/promises';
import { join,basename } from 'node:path';
import { tmpdir } from 'node:os';
import { describe,expect,it } from 'vitest';
import { emptyState,reduce,deriveRunView,deriveRunDetail,type OrchestratorEvent } from '@orchestrator/core';
import { trialReception } from '../src/trial-reception.js';
import { conditionalSummary,conditionalDetail } from '../src/conditional-run-view.js';
const digest=(v:Buffer)=>createHash('sha256').update(v).digest('hex');
it.skipIf(!process.env.CONDITIONAL_REPLAY_ROOT)('renders real completed condition path without rewriting latest actual journal, receipts or candidate',async()=>{
 const root=process.env.CONDITIONAL_REPLAY_ROOT!,id='run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420',dir=join(root,'.workflow-orchestrator','runs',id);
 const raw=await readFile(join(dir,'events.jsonl')),received=await readFile(join(dir,'trial-reception.json'));
 const d=JSON.parse(await readFile(join(dir,'trial-handover-evidence.json'),'utf8'));
 const zip=join(root,'workflow-output',d.trialFolder,basename(d.candidatePath)),mergedFile=join(root,'workflow-output',d.trialFolder,'conditional-delivery-receipt.json'),merged=await readFile(mergedFile);
 const events=raw.toString('utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x)) as OrchestratorEvent[];
 const run=events.reduce(reduce,emptyState()).runs[id]!;const trial=await trialReception({run:()=>run,events:()=>events,root:()=>root,busy:()=>false,now:()=>new Date().toISOString()},id);
 expect(trial?.view.mergeStatus).toBe('conditional-trial-merged');expect(trial?.sourceRun?.supervisor?.graphVersion).toBe(4);expect(run.supervisor?.graphVersion).toBe(5);
 const actual=deriveRunDetail(run,events,(id?:string)=>id??'');const prior=deriveRunDetail(trial!.sourceRun!,events,(id?:string)=>id??'');
 const projected=conditionalDetail(actual as any,prior as any,trial!) as any;
 expect(projected.status).toBe('completed');expect(projected.progress).toBe(100);expect(projected.nodes).toHaveLength(13);expect(projected.conditionalDelivery).toMatchObject({status:'conditional-completed',formalStatus:'not-accepted',sourceGraph:4,activeGraph:5,completedCount:13,totalCount:13});
 expect(projected.nodes.filter((n:any)=>n.conditionalDisposition==='reused').length).toBe(9);
 expect(projected.nodes.find((n:any)=>n.id==='review-candidate')).toMatchObject({conditionalDisposition:'waived',reviewVerdict:'changes_requested'});
 expect(projected.nodes.find((n:any)=>n.id==='accept-clean-machine')).toMatchObject({conditionalDisposition:'deferred',finishedAt:undefined,verification:undefined,conditionalDeferredApprovedAt:trial!.view.acceptedAt});
 expect(projected.nodes.find((n:any)=>n.id==='approve-release').finishedAt).toBe(trial!.view.acceptedAt);expect(projected.nodes.find((n:any)=>n.id==='merge-release').finishedAt).toBe(trial!.view.mergedAt);
 expect(projected.formalHistory).toMatchObject({status:'paused',graphVersion:5});expect(projected.formalHistory.nodes.find((n:any)=>n.id==='offline-candidate').publishedCommit).toBeUndefined();
 expect((conditionalSummary(deriveRunView(run),trial!) as any).conditionalDelivery.status).toBe('conditional-completed');
 expect(digest(await readFile(join(dir,'events.jsonl')))).toBe(digest(raw));expect(digest(await readFile(join(dir,'trial-reception.json')))).toBe(digest(received));expect(digest(await readFile(mergedFile))).toBe(digest(merged));expect(digest(await readFile(zip))).toBe(d.packageSha256);
 // Before approval, same frozen input and actual graph state, but local temporary copy without receipts.
 const temp=await mkdtemp(join(tmpdir(),'conditional-view-'));try{const td=join(temp,'.workflow-orchestrator','runs',id),to=join(temp,'workflow-output',d.trialFolder);await mkdir(td,{recursive:true});await mkdir(to,{recursive:true});for(const name of ['trial-handover-evidence.json','trial-conditional-branch.json'])await copyFile(join(dir,name),join(td,name));await copyFile(zip,join(to,basename(zip)));
 const pending=await trialReception({run:()=>run,events:()=>events,root:()=>temp,busy:()=>false,now:()=>new Date().toISOString(),blob:async()=>readFile(zip)},id);expect(pending?.view.status).toBe('trial-ready');
 const p=conditionalDetail(actual as any,prior as any,pending!) as any;expect(p.progress).toBe(85);expect(p.conditionalDelivery.status).toBe('awaiting-approval');expect(p.nodes.find((n:any)=>n.id==='approve-release').status).toBe('waiting_approval');expect(p.nodes.find((n:any)=>n.id==='merge-release').status).toBe('pending');
 }finally{await rm(temp,{recursive:true,force:true});}
});
