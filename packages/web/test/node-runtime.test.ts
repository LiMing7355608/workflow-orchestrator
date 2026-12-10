import { describe, expect, it } from 'vitest';
import { observedActivity } from '../src/components/run/observed-activity';
import type { WorkflowEvent, WorkflowNode } from '../src/types/workflow';
const node = { id: 'a', status: 'running', startedAt: '02' } as WorkflowNode;
const event = (at: string, message: string, kind: WorkflowEvent['kind'] = 'status'): WorkflowEvent => ({ id: at, at, type: 'agent', nodeId: 'a', kind, message });
describe('node live indicator', () => {
  const quiet = event('03','CLI 进程仍在运行，暂未观察到新进展；不会自动停止。');
  it('rests when silent or awaiting final CLI result, then resumes on new output', () => {
    expect(observedActivity(node,[quiet])).toBe('quiet');
    expect(observedActivity(node,[event('05','CLI 已有输出；此接口仅在结束时提供可展示的结果。'), quiet])).toBe('waiting');
    expect(observedActivity(node,[event('04','real output','text'), quiet])).toBe('active');
  });
  it('uses the typed runtime phase independent of display language', () => {
    expect(observedActivity(node, [{ ...event('04', 'localized status'), processPhase: 'cli_quiet' }])).toBe('quiet');
    expect(observedActivity(node, [{ ...quiet, nodeId: undefined }])).toBe('active');
  });
  it('ignores stale attempts, other nodes and status-looking prose', () => {
    expect(observedActivity(node,[{...quiet,at:'01'},{...quiet,nodeId:'b'},{...quiet,kind:'text'}])).toBe('active');
  });
  it.each(['completed','failed','waiting_approval','interrupted'] as const)('never animates %s',status=>{
    expect(observedActivity({...node,status},[quiet])).toBe('inactive');
  });
});
