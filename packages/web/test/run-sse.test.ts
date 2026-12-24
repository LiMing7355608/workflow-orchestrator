import { expect, it, vi } from 'vitest';
import { getRunEventConnection, subscribeRunEvents, watchRunEventConnection } from '../src/lib/api';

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

it('exposes transport readiness only after a cursor checkpoint and ignores callbacks from old connections', () => {
  const sources: Source[] = [];
  class Source {
    readyState = 0;
    close = vi.fn();
    onopen?: () => void;
    onerror?: () => void;
    onmessage?: (message: {data:string}) => void;
    constructor() { sources.push(this); }
  }
  vi.stubGlobal('EventSource', Source);
  const states: string[] = [];
  const unwatch = watchRunEventConnection(() => states.push(getRunEventConnection()));
  const stop = subscribeRunEvents(vi.fn());
  let stop2: (() => void) | undefined;
  try {
    const first = sources[0]!;
    first.onopen?.();
    first.onmessage?.({data: JSON.stringify({runId:'run-a',checkpoint:true,rolePreview:{}})});
    expect(states).toEqual(['connecting','syncing']);
    first.onmessage?.({data: '{"runId":"","checkpoint":true}'});
    first.onerror?.();
    first.onopen?.();
    first.onmessage?.({data: '{"runId":"","checkpoint":true}'});
    first.readyState = 2;
    first.onerror?.();
    stop();
    stop2 = subscribeRunEvents(vi.fn());
    first.onmessage?.({data: '{"runId":"","checkpoint":true}'});
    expect(states).toEqual(['connecting','syncing','live','reconnecting','syncing','live','unavailable','idle','connecting']);
  } finally { stop2?.(); unwatch(); vi.unstubAllGlobals(); }
});

it('recreates a closed stream once and cancels pending recovery on unmount', () => {
  vi.useFakeTimers();
  const sources: Source[] = [];
  class Source {
    readyState = 2;
    close = vi.fn();
    onopen?: () => void;
    onerror?: () => void;
    constructor() { sources.push(this); }
  }
  vi.stubGlobal('EventSource', Source);
  const callback = vi.fn();
  const stop = subscribeRunEvents(callback);
  try {
    sources[0]!.onerror?.();
    sources[0]!.onerror?.();
    vi.advanceTimersByTime(1000);
    expect(sources).toHaveLength(2);
    sources[1]!.onopen?.();
    expect(callback).toHaveBeenCalledWith({runId:'', reconnected:true});
    sources[1]!.onerror?.();
    stop();
    vi.advanceTimersByTime(60000);
    expect(sources).toHaveLength(2);
  } finally { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
