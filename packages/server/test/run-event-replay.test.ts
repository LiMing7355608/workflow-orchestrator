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
  it('limits retained bytes as well as frame count', () => {
    const stream = new RunEventReplay(1000, 200);
    const start = id(stream.checkpoint());
    stream.append('x'.repeat(220));
    expect(stream.resume(start)[0]).toContain('"reset":true');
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
