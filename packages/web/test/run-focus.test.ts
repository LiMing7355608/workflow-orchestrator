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
  it('routes a held run to readable history, never to resume or approve', () => {
    const c = runCue({status:'paused',nodes:[node('gate','waiting_approval')],
      recoveryIssue:{shard:'events.1.jsonl',line:12,kind:'invalid-record'}});
    expect(c).toMatchObject({title:'恢复待核验',target:'events'});
    expect(c.detail).toContain('第 12 行');
  });
  it('locates a contradictory completion by event ordinal, never by a fictitious file line', () => {
    const cue = runCue({ status: 'paused', nodes: [node('a', 'running')],
      recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 6 } });
    expect(cue).toMatchObject({ title: '恢复待核验', target: 'events', tone: 'warning' });
    expect(cue.detail).toContain('第 6 条运行事件');
    expect(cue.detail).not.toContain('第 6 行');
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
