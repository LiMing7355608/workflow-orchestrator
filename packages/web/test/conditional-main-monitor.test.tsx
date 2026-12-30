import { renderToStaticMarkup } from 'react-dom/server';
import { expect,it } from 'vitest';
import { RunStatusBadge } from '../src/components/run/RunStatusBadge';
import { displayNodeStatus,nodeStatusMeta } from '../src/lib/workflow-meta';
import { buildTasks,buildAgents } from '../src/components/monitor/monitor-data';
import type { WorkflowRunDetail,WorkflowNode,ConditionalDeliveryView } from '../src/types/workflow';
const base={id:'review',type:'review',title:'独立审查',description:'',files:[],dependsOn:[],agentId:'opencode',agent:'OpenCode',attempts:4,status:'completed'} as WorkflowNode;
const waived={...base,conditionalDisposition:'waived' as const};const deferred={...base,id:'clean',type:'approval' as const,conditionalDisposition:'deferred' as const};
it('distinguishes waiver and deferred from completed formal checks in normal task and agent views',()=>{
 expect(nodeStatusMeta[displayNodeStatus(waived)].label).toBe('有条件放行');expect(nodeStatusMeta[displayNodeStatus(deferred)].label).toBe('延期 · 未验证');expect(nodeStatusMeta[displayNodeStatus({...deferred,conditionalDeferredApprovedAt:'2026-12-30T15:46:42.405Z'})].label).toBe('延期审批通过');expect(nodeStatusMeta[displayNodeStatus(base)].label).toBe('已完成');
 const run={id:'run',nodes:[waived,deferred],status:'completed',stage:'execute'} as WorkflowRunDetail;const tasks=buildTasks(run);expect(tasks.map(t=>t.statusLabel)).toEqual(['有条件放行','延期 · 未验证']);expect(tasks.every(t=>t.state==='completed')).toBe(true);expect(buildAgents(tasks,[]).some(a=>a.stageLabel==='有条件放行')).toBe(true);
 const conditional={status:'conditional-completed'} as ConditionalDeliveryView;const markup=renderToStaticMarkup(<RunStatusBadge status="completed" conditional={conditional}/>);expect(markup).toContain('条件交付完成');expect(renderToStaticMarkup(<RunStatusBadge status="completed"/>)).toContain('已完成');
});
