import type { AgentInterval } from '../types/operations';

export function summarizeOperations(calls: readonly AgentInterval[]) {
  const recorded = calls.filter(call => !call.skipped);
  const settled = recorded.filter(call => call.status === 'completed' || call.status === 'failed');
  const durations = recorded.flatMap(call => {
    if (call.status === 'running' || !call.finishedAt) return [];
    const delta = Date.parse(call.finishedAt) - Date.parse(call.startedAt);
    return Number.isFinite(delta) && delta >= 0 ? [delta] : [];
  }).sort((a, b) => a - b);
  const middle = Math.floor(durations.length / 2);
  return {
    active: recorded.filter(call => call.status === 'running').length,
    settled: settled.length,
    completed: settled.filter(call => call.status === 'completed').length,
    timed: durations.length,
    median: durations.length ? (durations[middle]! + durations[Math.floor((durations.length - 1) / 2)]!) / 2 : null,
  };
}
