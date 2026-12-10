import { expect,it } from 'vitest';
import { inboxEntries } from '../src/components/home/WorkbenchInbox';
import type { WorkflowRunDetail, WorkflowNode } from '../src/types/workflow';
import type { MeetingSummary } from '../src/types/operations';
const at='2026-01-01T00:00:00Z';
const run={id:'run A',title:'工作流',status:'waiting_for_boss',updatedAt:at,artifactGate:'nonempty-files-v1'} as WorkflowRunDetail;
const meeting={id:'m A',title:'讨论',needsAdjudication:true,round:2,updatedAt:at} as MeetingSummary;
const receipt={at,status:'failed',commit:'one',checks:[{path:'calc.json',status:'failed',reason:'结果不符'}]};
const approval={id:'a',title:'放行',type:'approval',status:'waiting_approval'};
const broken={id:'b',title:'计算',type:'implement',status:'failed',publishedCommit:'one',verification:receipt};
it('links exact pending approvals, current checks and meeting adjudications, never arbitrary run failures',()=>{
 const nodes=[approval,broken,{...broken,id:'c',verification:undefined},{...broken,id:'d',status:'running'},{...broken,id:'e',publishedCommit:'new'}] as WorkflowNode[];
 const rows=inboxEntries([run],{[run.id]:{...run,nodes}},[meeting,{...meeting,id:'stale',needsAdjudication:false}]);
 expect(rows.map(i=>i.href).sort()).toEqual(['/runs/run%20A?view=graph&node=a','/runs/run%20A?view=graph&node=b','/meetings/m%20A?tab=adjudication'].sort());
 expect(rows.find(i=>i.kind==='acceptance')?.evidence).toContain('calc.json：结果不符');
});
it('missing detail does not invent nodes and completed or already handled work is dropped',()=>{
 expect(inboxEntries([run],{},[])[0]?.href).toBe('/runs/run%20A?view=graph');
 expect(inboxEntries([{...run,status:'completed'}],{},[{...meeting,needsAdjudication:false}])).toEqual([]);
});