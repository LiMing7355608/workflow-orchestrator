import { describe, expect, it } from 'vitest';
import { priorityRun, runCue } from '../src/lib/run-focus';
import type { WorkflowNode, WorkflowRunSummary } from '../src/types/workflow';

const summary: WorkflowRunSummary = { id:'a', title:'a', summary:'', goal:'', stage:'execute', status:'running',
  progress:0, nodeCount:0, specVersion:'1', updatedAt:'2026-01-01' };
const node = (id: string, status: WorkflowNode['status']): WorkflowNode => ({
  id, title:id, status, type:'implement', description:'', agent:'', dependsOn:[], files:[], attempts:0,
});
describe('workbench focus', () => {
  it('routes a human decision to its node even while others run', () => {
    const c = runCue({ status:'waiting_for_boss', nodes:[node('worker','running'),node('gate','waiting_approval')] });
    expect(c).toMatchObject({ target:'node', nodeId:'gate' });
  });
  it('never prompts to approve a paused or completed run', () => {
    for (const status of ['paused', 'completed'] as const)
      expect(runCue({status,nodes:[node('old','waiting_approval')]}).target).not.toBe('node');
  });
  it('distinguishes an unfrozen draft from frozen execution', () => {
    const d = { revision:'r1', at:'' };
    expect(runCue({status:'draft',nodes:[],planDraft:d}).target).toBe('plan');
    expect(runCue({status:'running',nodes:[node('work','running')],planDraft:d}).target).toBe('monitor');
    expect(runCue({status:'failed',nodes:[],planFailure:{at:'',message:'bad'}}).target).toBe('events');
  });
  it('prioritises human input without mutating the run list or treating paused runs as blockers', () => {
    const runs = [summary,{...summary,id:'failed',status:'failed' as const},{...summary,id:'gate',status:'waiting_for_boss' as const}];
    expect(priorityRun(runs)?.id).toBe('gate');
    expect(runs[0]).toBe(summary);
    expect(priorityRun([{...summary,status:'paused'}])).toBeUndefined();
  });
});
