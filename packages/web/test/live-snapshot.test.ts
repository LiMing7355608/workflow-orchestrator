import { afterEach, expect, it, vi } from 'vitest';
import { createSnapshotReader } from '../src/lib/use-live-snapshot';

afterEach(() => vi.useRealTimers());

it('does not poll an offline initial read; after success it recovers even without a new SSE frame', async () => {
  vi.useFakeTimers();
  const get = vi.fn<() => Promise<string | null>>()
    .mockResolvedValueOnce(null).mockResolvedValueOnce('before')
    .mockResolvedValueOnce(null).mockResolvedValueOnce('after');
  const publish = vi.fn();
  const reader = createSnapshotReader(get, publish);
  await reader.reload();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(get).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenLastCalledWith(null, false);
  await reader.reload();
  await reader.refresh();
  expect(publish).toHaveBeenLastCalledWith(null, true);
  await vi.advanceTimersByTimeAsync(999);
  expect(get).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1);
  expect(publish).toHaveBeenLastCalledWith('after', true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(get).toHaveBeenCalledTimes(4);
});

it('bounds failed reads at 1, 2 and 4 seconds, then allows event recovery; unmount cancels retry', async () => {
  vi.useFakeTimers();
  const get = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce('ok').mockResolvedValue(null);
  const reader = createSnapshotReader(get, vi.fn());
  await reader.reload();
  await reader.refresh();
  for (const [index, delay] of [1000, 2000, 4000].entries()) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(get).toHaveBeenCalledTimes(index + 2);
    await vi.advanceTimersByTimeAsync(1);
  }
  await vi.advanceTimersByTimeAsync(60_000);
  expect(get).toHaveBeenCalledTimes(5);
  get.mockResolvedValueOnce('fresh');
  await reader.refresh();
  await reader.refresh();
  expect(vi.getTimerCount()).toBe(1);
  reader.invalidate();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(get).toHaveBeenCalledTimes(7);
});

it('coalesces event bursts, cancels pending backoff on recovery and ignores late unmounted reads', async () => {
  vi.useFakeTimers();
  let resolve!: (value: string) => void;
  const slow = new Promise<string>(done => { resolve = done; });
  const get = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce('first')
    .mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(slow).mockResolvedValue('fresh');
  const publish = vi.fn();
  const reader = createSnapshotReader(get, publish);
  await reader.reload();
  await reader.refresh();
  const pending = reader.refresh();
  for (let n = 0; n < 10; n++) void reader.refresh();
  await vi.advanceTimersByTimeAsync(3000);
  expect(get).toHaveBeenCalledTimes(3);
  resolve('slow');
  await pending;
  await vi.advanceTimersByTimeAsync(1);
  expect(get).toHaveBeenCalledTimes(4);
  expect(publish).toHaveBeenLastCalledWith('fresh', true);
  const last = reader.reload();
  reader.invalidate();
  await last;
  await reader.refresh();
  await reader.reload();
  expect(get).toHaveBeenCalledTimes(5);
  expect(publish).toHaveBeenCalledTimes(4);
});

it('a superseding read wins even if a previous response arrives later; effect restart is safe', async () => {
  vi.useFakeTimers();
  let rejectOld!: (reason: Error) => void;
  const old = new Promise<string>((_, reject) => { rejectOld = reject; });
  const get = vi.fn<() => Promise<string | null>>().mockReturnValueOnce(old).mockResolvedValue('new');
  const publish = vi.fn();
  const reader = createSnapshotReader(get, publish);
  const first = reader.start();
  await reader.reload();
  rejectOld(new Error('stale failure'));
  await first;
  expect(publish).toHaveBeenCalledExactlyOnceWith('new', true);
  expect(vi.getTimerCount()).toBe(0);
  reader.invalidate();
  await reader.start();
  expect(publish).toHaveBeenCalledTimes(2);
});

it('keeps the last good snapshot read-only after a failure until a new read succeeds', async () => {
  vi.useFakeTimers();
  const get = vi.fn<() => Promise<string | null>>()
    .mockResolvedValueOnce(null).mockResolvedValueOnce('meeting revision 1')
    .mockResolvedValueOnce(null).mockResolvedValueOnce('meeting revision 2')
    .mockResolvedValueOnce(null);
  const publish = vi.fn();
  const reader = createSnapshotReader(get, publish, { retainOnError: true });
  await reader.start();
  expect(publish).toHaveBeenLastCalledWith(null, false, false);
  await reader.reload();
  expect(publish).toHaveBeenLastCalledWith('meeting revision 1', true, false);
  await reader.refresh();
  expect(publish).toHaveBeenLastCalledWith('meeting revision 1', true, true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(publish).toHaveBeenLastCalledWith('meeting revision 2', true, false);
  reader.invalidate();
  await reader.start();
  expect(publish).toHaveBeenLastCalledWith(null, false, false);
});
