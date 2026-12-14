import { useEffect, useMemo, useRef, useState } from 'react';

// For keyed, read-only detail views only. Never retry an action, pass a sample
// snapshot as live data, or use a failed snapshot to enable mutation controls.
export function createSnapshotReader<T>(load: () => Promise<T | null>, publish: (data: T | null, connected: boolean) => void) {
  let active = true;
  let version = 0;
  let connected = false;
  let reading = false;
  let queued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  async function reload() {
    if (!active) return;
    const current = ++version;
    clearTimeout(timer);
    reading = true;
    queued = false;
    const data = await load().catch(() => null);
    if (current !== version) return;
    reading = false;
    if (data !== null) {
      connected = true;
      failures = 0;
    }
    publish(data, connected);
    if (queued) void reload();
    else if (connected && data === null && failures < 3) {
      timer = setTimeout(reload, 1000 * 2 ** failures++);
    }
  }

  return {
    start() { active = true; return reload(); },
    reload,
    refresh() {
      if (reading) { queued = true; return; }
      return reload();
    },
    invalidate() {
      active = false;
      ++version;
      clearTimeout(timer);
      connected = reading = queued = false;
      failures = 0;
    },
  };
}

export function useLiveSnapshot<T>(loader: () => Promise<T | null>) {
  const ref = useRef(loader);
  ref.current = loader;
  const [state, setState] = useState<{ data: T | null; connected: boolean; loading: boolean }>({
    data: null, connected: false, loading: true,
  });
  const reader = useMemo(() => createSnapshotReader(() => ref.current(), (data, connected) => {
    setState({ data, connected, loading: false });
  }), []);
  useEffect(() => {
    void reader.start();
    return reader.invalidate;
  }, [reader]);
  return { ...state, reload: reader.reload, refresh: reader.refresh };
}
