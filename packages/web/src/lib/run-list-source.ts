import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { seedRuns } from '../data/seed';
import type { WorkflowRunSummary } from '../types/workflow';
import { fetchRuns } from './api';
import { useLiveRefresh } from './use-api';

type Snapshot = { runs: WorkflowRunSummary[]; at: number };
let lastLocalSnapshot: Snapshot | undefined;

export function useRunListSource() {
  const [params] = useSearchParams();
  const demo = params.get('demo') === '1';
  const [snapshot, setSnapshot] = useState(lastLocalSnapshot);
  const [state, setState] = useState<'checking' | 'live' | 'offline'>('checking');
  const generation = useRef(0);
  const reload = useCallback(async () => {
    if (demo) return;
    const version = ++generation.current;
    const runs = await fetchRuns();
    if (version !== generation.current) return;
    if (!Array.isArray(runs)) {
      setState('offline');
      return;
    }
    const next = { runs, at: Date.now() };
    lastLocalSnapshot = next;
    setSnapshot(next);
    setState('live');
  }, [demo]);

  useEffect(() => {
    if (!demo) {
      setState('checking');
      setSnapshot(lastLocalSnapshot);
      void reload();
      // Poll even while offline, so recovery does not depend on an established SSE connection.
      const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, 15_000);
      return () => { generation.current++; window.clearInterval(timer); };
    }
  }, [demo, reload]);
  useLiveRefresh(!demo && state !== 'checking', reload);
  return {
    runs: demo ? seedRuns : snapshot?.runs ?? [],
    source: demo ? 'demo' as const : state,
    lastReadAt: demo ? undefined : snapshot?.at,
    reload,
    path: (path: string) => demo ? path + (path.includes('?') ? '&' : '?') + 'demo=1' : path,
  };
}
