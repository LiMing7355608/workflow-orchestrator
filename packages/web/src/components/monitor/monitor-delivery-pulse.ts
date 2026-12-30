import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getRunEventConnection, subscribeRunEvents, watchRunEventConnection, type RunEventPayload } from '../../lib/api';
import type { BlackboardView } from '../../types/operations';
import type { WorkflowNode } from '../../types/workflow';

export type DeliveryPulseKind = 'files' | 'reports';
export type DeliverySignalEvidence = Record<DeliveryPulseKind, string[]>;
const kinds: DeliveryPulseKind[] = ['files', 'reports'];
const signalWindow = 10_000;
export const deliveryPulseDuration = 2300;

/** Read only actual published manifests and persisted agent report entries;
 * expected deliverables, queued reviews and merge-running alone are not writes. */
export function deliverySignalEvidence(nodes: readonly WorkflowNode[], board: BlackboardView): DeliverySignalEvidence {
  const files = new Set<string>();
  for (const node of nodes) {
    const delivery = node.delivery;
    if (!delivery?.revision || (!delivery.fileCount && !delivery.files.length)) continue;
    files.add(JSON.stringify(node.action === 'merge'
      ? ['integration', delivery.revision] : ['delivery', node.id, delivery.revision]));
  }
  if (board.resultDirectory || board.hasOutput) {
    const merged = nodes.filter(node => node.action === 'merge' && node.delivery?.revision)
      .sort((a,b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
    const revision = board.outputRevision ?? merged?.delivery?.revision;
    // A manifest and the subsequently indexed result directory share one receipt.
    files.add(JSON.stringify(revision ? ['integration', revision] : ['legacy-output', board.resultDirectory ?? 'archive']));
  }
  const reports = new Set(board.entries.filter(entry => entry.source === 'agent' && entry.id && entry.text.trim())
    .map(entry => JSON.stringify([entry.id, entry.at])));
  return { files: [...files], reports: [...reports] };
}

const publicationEvents = new Set(['node.artifact','node.published','node.completed','node.merged','run.completed','node.recovery.saved','blackboard.updated']);
export function isDeliverySignalEvent(payload: RunEventPayload, runId: string) {
  return payload.runId === runId && !payload.reconnected && !payload.reset && !payload.checkpoint &&
    publicationEvents.has(payload.raw?.type ?? payload.event?.lifecycle ?? '');
}

/** Observe live incremental evidence, not a loading animation. A pulse needs
 * both a new durable key and a recently observed live publication event.
 * Replay, repeated snapshots, removed/reappearing keys and initial history
 * cannot create another pulse. An unavailable connection clears all arms. */
export class DeliveryPulseTracker {
  private readonly seen: Record<DeliveryPulseKind, Set<string>> = {files:new Set(),reports:new Set()};
  private readonly armedUntil: Record<DeliveryPulseKind, number> = {files:-1,reports:-1};
  private ready = false;

  suspend() { this.ready = false; for (const kind of kinds) this.armedUntil[kind] = -1; }
  arm(now: number) { if (this.ready) for (const kind of kinds) this.armedUntil[kind] = now + signalWindow; }

  observe(evidence: DeliverySignalEvidence | null, live: boolean, now: number): DeliveryPulseKind[] {
    if (!live || !evidence) { this.suspend(); return []; }
    const alreadyReady = this.ready;
    this.ready = true;
    return kinds.filter(kind => {
      let fresh = false;
      for (const key of evidence[kind]) {
        if (!this.seen[kind].has(key)) fresh = true;
        this.seen[kind].add(key);
      }
      if (!alreadyReady || !fresh || this.armedUntil[kind] < now) return false;
      this.armedUntil[kind] = -1;
      return true;
    });
  }
}

type ActivePulses = Partial<Record<DeliveryPulseKind, number>>;
const serverConnection = () => 'idle' as const;
export function useDeliveryPulses(runId: string, evidence: DeliverySignalEvidence | null): ActivePulses {
  const transport = useSyncExternalStore(watchRunEventConnection,getRunEventConnection,serverConnection);
  const tracker = useMemo(() => new DeliveryPulseTracker(), [runId]);
  const timer = useRef<Partial<Record<DeliveryPulseKind, number>>>({});
  const sequence = useRef(0);
  const [active,setActive] = useState<ActivePulses>({});
  function cancel() {
    for (const kind of kinds) { window.clearTimeout(timer.current[kind]); delete timer.current[kind]; }
    setActive(previous => Object.keys(previous).length ? {} : previous);
  }
  useEffect(() => {
    const unsubscribe = subscribeRunEvents(payload => {
      if (payload.reconnected || payload.reset) { tracker.suspend(); cancel(); return; }
      if (getRunEventConnection() === 'live' && isDeliverySignalEvent(payload,runId)) tracker.arm(performance.now());
    });
    return () => { unsubscribe(); for (const kind of kinds) window.clearTimeout(timer.current[kind]); };
  }, [tracker,runId]);
  useEffect(() => {
    const live = transport === 'live';
    const changes = tracker.observe(evidence,live,performance.now());
    if (!live || !evidence) { cancel(); return; }
    if (!changes.length || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const next: ActivePulses = {};
    for (const kind of changes) {
      const ticket = ++sequence.current;
      next[kind] = ticket;
      window.clearTimeout(timer.current[kind]);
      timer.current[kind] = window.setTimeout(() => {
        delete timer.current[kind];
        setActive(previous => {
          if (previous[kind] !== ticket) return previous;
          const remaining = {...previous}; delete remaining[kind]; return remaining;
        });
      },deliveryPulseDuration);
    }
    setActive(previous => ({...previous,...next}));
  }, [evidence,transport,tracker]);
  return active;
}
