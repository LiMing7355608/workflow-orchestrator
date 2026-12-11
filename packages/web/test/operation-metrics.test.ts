import { describe, expect, it } from 'vitest';
import type { AgentInterval } from '../src/types/operations';
import { summarizeOperations } from '../src/lib/operation-metrics';

const t = Date.UTC(2026, 1, 1);
const call = (status: AgentInterval['status'], ms?: number, extra?: Partial<AgentInterval>): AgentInterval => ({
  id: status + ms, runId: 'r', runTitle: 'r', agentId: 'a', agentLabel: 'A', role: 'implement',
  title: 'Task', description: '', status, startedAt: new Date(t).toISOString(),
  ...(ms === undefined ? {} : { finishedAt: new Date(t + ms).toISOString() }), ...extra,
});
describe('monitor metric denominators', () => {
  it('keeps no data distinct from actual zero', () => {
    expect(summarizeOperations([])).toEqual({ active: 0, settled: 0, completed: 0, timed: 0, median: null });
    expect(summarizeOperations([call('completed', 0)]).median).toBe(0);
  });
  it('counts settled calls, tolerates invalid clocks, and skips excluded rows', () => {
    const calls = [call('completed', 1000), call('failed', 2000), call('interrupted', 3000),
      call('failed', -1), call('running'), call('completed', 9000, { skipped: true }),
      call('interrupted', 5000, { finishedAt: 'invalid' }), call('completed', 4000)];
    expect(summarizeOperations(calls)).toEqual({ active: 1, settled: 4, completed: 2, timed: 4, median: 2500 });
  });
});
