import { expect,it } from 'vitest';
import { inboxCandidate, inboxEntries, WorkbenchInbox } from '../src/components/home/WorkbenchInbox';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import type { WorkflowRunDetail, WorkflowNode } from '../src/types/workflow';
import type { MeetingSummary } from '../src/types/operations';
const at='2026-01-01T00:00:00Z';
const run={id:'run A',title:'工作流',status:'waiting_for_boss',updatedAt:at,artifactGate:'nonempty-files-v1'} as WorkflowRunDetail;
const meeting={id:'m A',title:'讨论',needsAdjudication:true,round:2,updatedAt:at} as MeetingSummary;
const receipt={at,status:'failed',commit:'one',checks:[{path:'calc.json',status:'failed',reason:'结果不符'}]};
const approval={id:'a',title:'放行',type:'approval',status:'waiting_approval'};
it('并行审批不依赖交付门禁，仅取所需详情且旧详情不会复活已审批项目', () => {
 const active = { ...run, status:'running' as const, artifactGate:undefined, pendingApprovalNodeIds:['a'] };
 const cleared = { ...active, pendingApprovalNodeIds:undefined };
 const detail = { ...active, nodes:[approval, {id:'b',type:'implement',status:'running'}] as WorkflowNode[] };
 const details = { [run.id]:detail };
 expect([active, {...cleared,id:'other'}].filter(inboxCandidate)).toEqual([active]);
 expect(inboxEntries([active],details,[])).toMatchObject([{kind:'approval',href:'/runs/run%20A?view=graph&node=a'}]);
 expect(inboxEntries([cleared],details,[])).toEqual([]);
 expect(inboxEntries([{...cleared,artifactGate:run.artifactGate}],details,[])).toEqual([]);
 expect(inboxEntries([{...active,status:'paused'}],details,[])).toEqual([]);
 const html = renderToStaticMarkup(<StaticRouter><WorkbenchInbox runs={[active]} live={false}/></StaticRouter>);
 expect(html).toContain('工作区离线');
 expect(html).not.toMatch(/0 项待处理|暂无待处理事项/);
});
const broken={id:'b',title:'计算',type:'implement',status:'failed',publishedCommit:'one',verification:receipt};
it('links exact pending approvals, current checks and meeting adjudications, never arbitrary run failures',()=>{
 const nodes=[approval,broken,{...broken,id:'c',verification:undefined},{...broken,id:'d',status:'running'},{...broken,id:'e',publishedCommit:'new'}] as WorkflowNode[];
 const rows=inboxEntries([run],{[run.id]:{...run,nodes}},[meeting,{...meeting,id:'stale',needsAdjudication:false}]);
 expect(rows.map(i=>i.href).sort()).toEqual(['/runs/run%20A?view=graph&node=a','/runs/run%20A?view=graph&node=b&section=delivery','/meetings/m%20A?tab=adjudication'].sort());
 expect(rows.find(i=>i.kind==='acceptance')?.evidence).toContain('calc.json：结果不符');
});
it('missing detail does not invent nodes and completed or already handled work is dropped',()=>{
 expect(inboxEntries([run],{},[])[0]?.href).toBe('/runs/run%20A?view=graph');
 expect(inboxEntries([{...run,status:'completed'}],{},[{...meeting,needsAdjudication:false}])).toEqual([]);
});
