import { expect, it, vi } from 'vitest';
import { createRunListReader } from '../src/lib/run-list-source';
import type { WorkflowRunSummary } from '../src/types/workflow';

function fixture() {
  const reads: Array<(rows: WorkflowRunSummary[] | null) => void> = [];
  const publish = vi.fn();
  const reader = createRunListReader(
    () => new Promise<WorkflowRunSummary[] | null>(resolve => reads.push(resolve)),
    publish,
  );
  return { ...reader, reads, publish };
}

it('publishes a slow snapshot during sustained events, then issues just one catch-up GET', async () => {
  const { reload, refresh, reads, publish } = fixture();
  const initial = reload();
  for (let i = 0; i < 20; i++) refresh();
  expect(reads).toHaveLength(1);
  const rows: WorkflowRunSummary[] = [];
  reads[0]!(rows);
  await initial;
  expect(publish).toHaveBeenCalledExactlyOnceWith(rows);
  expect(reads).toHaveLength(2);
  reads[1]!(null);
  await Promise.resolve();
  await Promise.resolve();
  expect(publish).toHaveBeenLastCalledWith(null);
  expect(reads).toHaveLength(2);
});

it('an explicit reload supersedes both stale data and its queued background read', async () => {
  const { reload, refresh, reads, publish } = fixture();
  const stale = reload();
  refresh();
  const afterDelete = reload();
  reads[1]!([]);
  await afterDelete;
  reads[0]!(null);
  await stale;
  expect(publish).toHaveBeenCalledExactlyOnceWith([]);
  expect(reads).toHaveLength(2);
});

it('drops pending reads and catch-up work on leaving live mode, even after remount', async () => {
  const { reload, refresh, invalidate, reads, publish } = fixture();
  const stale = reload();
  refresh();
  invalidate();
  const fresh = reload();
  reads[0]!([]);
  await stale;
  expect(publish).not.toHaveBeenCalled();
  expect(reads).toHaveLength(2);
  reads[1]!(null);
  await fresh;
  expect(publish).toHaveBeenCalledExactlyOnceWith(null);
});
