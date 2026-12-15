import { describe, expect, it } from 'vitest';
import { RunEventReplay } from '../src/run-event-replay';

const id = (frame: string) => frame.split('\n')[0]!.slice(4);
describe('bounded SSE cursor', () => {
  it('returns only unseen data and tells stale cursors to refresh', () => {
    const stream = new RunEventReplay(2, 1000);
    const a = stream.append({ a: 1 });
    const b = stream.append({ b: 2 });
    const c = stream.append({ c: 3 });
    expect(stream.resume(id(a))).toEqual([b, c]);
    expect(stream.resume(id(c))).toEqual([]);
    stream.append({ d: 4 });
    expect(stream.resume(id(a))[0]).toContain('"reset":true');
    expect(new RunEventReplay().resume(id(c))[0]).toContain('"reset":true');
    expect(stream.resume(id(stream.checkpoint()))).toEqual([]);
  });
  it('emits a bounded reset live and on replay, then continues from that cursor', () => {
    const stream = new RunEventReplay(1000, 240);
    const start = id(stream.append('before', 'a'));
    const oversized = 'x'.repeat(600);
    const live = stream.append(oversized, 'a');
    expect(Buffer.byteLength(live)).toBeLessThan(240);
    expect(live).toContain('"reset":true');
    expect(live).not.toContain(oversized);
    expect(stream.resume(start)).toEqual([live]);
    const next = stream.append('after', 'b');
    expect(stream.resume(id(live))).toEqual([next]);
    expect(id(live)).not.toBe(start);
    expect(id(next)).not.toBe(id(live));
  });
  it('reclaims the retired bytes, keeps unrelated IDs and still resets genuinely evicted cursors', () => {
    const stream = new RunEventReplay(3, 320);
    const start = id(stream.checkpoint());
    const removed = stream.append('a'.repeat(140), 'a');
    const kept = stream.append('b', 'b');
    stream.forgetRun('a');
    stream.forgetRun('a');
    const tombstone = stream.append('deleted', 'a');
    const next = stream.append('c', 'c');
    expect(stream.resume(start)).toEqual([kept,tombstone,next]);
    expect(stream.resume(id(removed))).toEqual([kept,tombstone,next]);
    stream.append('d', 'd');
    stream.forgetRun('c');
    expect(stream.resume(start)[0]).toContain('"reset":true');
    expect(stream.resume(id(kept))[0]).toBe(tombstone);
  });
});
