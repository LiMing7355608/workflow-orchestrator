import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { seedRuns } from '../data/seed';
import type { WorkflowRunSummary } from '../types/workflow';
import { fetchRuns } from './api';
import { useLiveRefresh } from './use-api';

type Snapshot = { runs: WorkflowRunSummary[]; at: number };
let lastLocalSnapshot: Snapshot | undefined;

type RunList = {
  runs: WorkflowRunSummary[];
  source: 'live' | 'offline' | 'checking' | 'demo';
  lastReadAt?: number;
  reload: () => Promise<void>;
  path: (path: string) => string;
};

export const RunListContext = createContext<RunList | null>(null);

export function useRunListSource(): RunList {
  const shared = useContext(RunListContext);
  const [params] = useSearchParams();
  const demo = params.get('demo') === '1';
  const [snapshot, setSnapshot] = useState(lastLocalSnapshot);
  const [state, setState] = useState<'checking' | 'live' | 'offline'>('checking');
  const generation = useRef(0);
  const reload = useCallback(async () => {
    if (demo || shared) return;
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
  }, [demo, shared]);

  useEffect(() => {
    if (!demo && !shared) {
      setState('checking');
      setSnapshot(lastLocalSnapshot);
      void reload();
      // Poll even while offline, so recovery does not depend on an established SSE connection.
      const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, 15_000);
      return () => { generation.current++; window.clearInterval(timer); };
    }
  }, [demo, reload, shared]);
  useLiveRefresh(!shared && !demo && state !== 'checking', reload);
  return shared ?? {
    runs: demo ? seedRuns : snapshot?.runs ?? [],
    source: demo ? 'demo' as const : state,
    lastReadAt: demo ? undefined : snapshot?.at,
    reload,
    path: (path: string) => demo ? path + (path.includes('?') ? '&' : '?') + 'demo=1' : path,
  };
}
