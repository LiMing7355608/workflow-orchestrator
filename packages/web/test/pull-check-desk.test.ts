import { describe, expect, it } from 'vitest';
import { pullSignals, samePullBinding } from '../src/components/home/PullCheckDesk';
import type { PullChecks } from '../src/lib/api';

const snapshot: PullChecks = {
  repository: 'owner/repo', url: 'https://github.com/owner/repo/pull/25', number: 25,
  headSha: 'a'.repeat(40), state: 'open', checkedAt: '2026-12-10T00:00:00Z',
  partial: false, checks: [{ id: 'ci', name: 'build', state: 'failed', detail: 'failure' }],
};

describe('PR routing desk', () => {
  it('reports each known signal independently, not unavailable review and merge results', () => {
    expect(pullSignals({ ...snapshot, reviewChanges: null, mergeability: 'unknown' })).toEqual(['ci']);
    expect(pullSignals({ ...snapshot, reviewChanges: 1, mergeability: 'conflict' })).toEqual(['ci', 'review', 'conflict']);
    expect(pullSignals({ ...snapshot, checks: [], reviewChanges: 0, mergeability: 'mergeable' })).toEqual([]);
  });

  it('never enables a saved mapping for a changed pull, head, local node, or run', () => {
    const binding = { url: snapshot.url, headSha: snapshot.headSha, runId: 'run-1', nodeId: 'review', savedAt: snapshot.checkedAt };
    expect(samePullBinding(binding, snapshot, 'run-1', 'review')).toBe(true);
    expect(samePullBinding(binding, { ...snapshot, headSha: 'c'.repeat(40) }, 'run-1', 'review')).toBe(false);
    expect(samePullBinding(binding, { ...snapshot, url: snapshot.url + '0' }, 'run-1', 'review')).toBe(false);
    expect(samePullBinding(binding, snapshot, 'run-2', 'review')).toBe(false);
    expect(samePullBinding(binding, snapshot, 'run-1', 'implement')).toBe(false);
  });
});
