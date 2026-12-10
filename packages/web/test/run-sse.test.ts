import { expect, it, vi } from 'vitest';
import { subscribeRunEvents } from '../src/lib/api';

it('shares one connection, isolates subscribers and closes when the last panel leaves', () => {
  const connections: FakeSource[] = [];
  class FakeSource {
    close = vi.fn();
    onmessage?: (message: { data: string }) => void;
    onopen?: () => void;
    constructor(readonly url: string) { connections.push(this); }
  }
  vi.stubGlobal('EventSource', FakeSource);
  const first = vi.fn();
  const second = vi.fn();
  const stop1 = subscribeRunEvents(first);
  const stop2 = subscribeRunEvents(second);
  const stop3 = subscribeRunEvents(() => { throw new Error('panel callback'); });
  try {
    expect(connections).toHaveLength(1);
    expect(connections[0]?.url).toBe('/events');
    connections[0]?.onmessage?.({ data: '{invalid' });
    connections[0]?.onmessage?.({ data: 'null' });
    const result = { runId: 'run-a', raw: { type: 'agent.activity' } };
    connections[0]?.onmessage?.({ data: JSON.stringify(result) });
    expect(first).toHaveBeenCalledExactlyOnceWith(result);
    expect(second).toHaveBeenCalledExactlyOnceWith(result);
    stop1();
    expect(connections[0]?.close).not.toHaveBeenCalled();
    connections[0]?.onmessage?.({ data: JSON.stringify(result) });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    connections[0]?.onopen?.();
    expect(second).toHaveBeenCalledTimes(2);
    connections[0]?.onopen?.();
    expect(second).toHaveBeenLastCalledWith({ runId: '', reconnected: true });
    stop2();
    stop3();
    expect(connections[0]?.close).toHaveBeenCalledOnce();
  } finally {
    stop1(); stop2(); stop3();
    vi.unstubAllGlobals();
  }
});
