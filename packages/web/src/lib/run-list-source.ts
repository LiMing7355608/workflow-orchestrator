import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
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
  const reader = useMemo(() => createRunListReader(fetchRuns, (runs) => {
    if (!Array.isArray(runs)) {
      setState('offline');
      return;
    }
    const next = { runs, at: Date.now() };
    lastLocalSnapshot = next;
    setSnapshot(next);
    setState('live');
  }), []);
  const reload = useCallback(async () => {
    if (!demo && !shared) await reader.reload();
  }, [demo, shared, reader]);

  useEffect(() => {
    if (!demo && !shared) {
      setState('checking');
      setSnapshot(lastLocalSnapshot);
      void reload();
      // Poll even while offline, so recovery does not depend on an established SSE connection.
      const timer = window.setInterval(() => { if (!document.hidden) reader.refresh(); }, 15_000);
      return () => { reader.invalidate(); window.clearInterval(timer); };
    }
  }, [demo, reload, shared, reader]);
  useLiveRefresh(!shared && !demo && state !== 'checking', reader.refresh);
  return shared ?? {
    runs: demo ? seedRuns : snapshot?.runs ?? [],
    source: demo ? 'demo' as const : state,
    lastReadAt: demo ? undefined : snapshot?.at,
    reload,
    path: (path: string) => demo ? path + (path.includes('?') ? '&' : '?') + 'demo=1' : path,
  };
}

// A new SSE burst must not supersede every slow GET. Deliver the current read,
// then catch up once. Explicit reads (e.g. after deletion) supersede old data.
export function createRunListReader(load: typeof fetchRuns, publish: (rows: WorkflowRunSummary[] | null) => void) {
  let generation = 0;
  let pending = false;
  let queued = false;
  async function reload(): Promise<void> {
    const version = ++generation;
    pending = true;
    queued = false;
    const rows = await load().catch(() => null);
    if (version !== generation) return;
    pending = false;
    publish(rows);
    if (queued) void reload();
  }
  return {
    reload,
    refresh() {
      if (pending) queued = true;
      else void reload();
    },
    invalidate() {
      generation++;
      pending = queued = false;
    },
  };
}
