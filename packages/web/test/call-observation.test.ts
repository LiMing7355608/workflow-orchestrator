import { expect, it } from 'vitest';
import { callObservation } from '../src/lib/call-observation';
import type { WorkflowEvent } from '../src/types/workflow';

const make = (kind: WorkflowEvent['kind'], at: string, extra: Partial<WorkflowEvent> = {}): WorkflowEvent =>
  ({ id: at, at, type: 'agent', kind, message: '已记录', ...extra });

it('keeps process reports, usage, thinking and terminal results separate from visible progress', () => {
  const rows = [make('status', '1', { processPhase: 'cli_started' }),
    make('thinking', '2'), make('text', '3', { message: '  ' }), make('tool','4', {toolPhase:'tool_completed'}),
    make('text', '5'), make('status','6', {processPhase:'cli_quiet'}), make('usage','7'), make('result','8')];
  expect(callObservation({status:'running'}, rows, true)).toEqual({
    status:'调用中', firstProgress:'4', lastProgress:'5', process:{label:'暂未收到新输出',at:'6'},
  });
});

it('does not infer completion, success or failure from process activity or missing progress', () => {
  const rows = [make('status','1', {processPhase:'cli_active'}), make('error','2')];
  expect(callObservation({status:'running'}, rows, false)).toMatchObject({status:'上次记录：调用中', lastProgress:undefined});
  expect(callObservation({status:'running',finishedAt:'2'}, rows, true).status).toBe('结束状态未确认');
  expect(callObservation({status:'completed'}, rows, true).status).toBe('调用已返回');
  expect(callObservation({status:'failed',diagnostic:{kind:'timeout'}}, rows, true).status).toBe('调用超时');
});
