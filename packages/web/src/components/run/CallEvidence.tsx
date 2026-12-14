import { useEffect, useState } from 'react';
import { fetchCallEvidence, type CallEvidence } from '../../lib/api';
import { safeLiveEvent } from '../../lib/live-run-output';
import { ToolEventRow } from './ToolEventRow';

export function useCallEvidence(runId: string, nodeId: string | undefined, id: string, agentId: string, enabled: boolean) {
  const scope = JSON.stringify([runId, nodeId, id, agentId]);
  const [result, setResult] = useState<{ scope: string; data: CallEvidence | null }>();
  useEffect(() => {
    if (!enabled || !nodeId) return;
    const abort = new AbortController();
    void fetchCallEvidence(runId, nodeId, id, agentId, abort.signal).then(data => {
      if (abort.signal.aborted) return;
      // Receipts intentionally omit provider IDs; do not pair them by proximity.
      const events = data?.events.flatMap(event => {
        const row = safeLiveEvent(event);
        return row?.kind && row.kind !== 'usage' ? [row] : [];
      });
      setResult({ scope, data: data && events ? { ...data, events } : null });
    });
    return () => abort.abort();
  }, [runId, nodeId, id, agentId, enabled, scope]);
  return enabled && result?.scope === scope ? result.data : undefined;
}

export function evidenceNotice(data?: CallEvidence | null) {
  if (data === undefined) return '正在读取本次调用…';
  if (!data) return '暂时无法核对本次调用的输出。';
  if (data.binding === 'unassigned') return '历史记录未绑定调用，无法准确归属输出。';
  if (data.truncated) return '仅显示部分公开记录。';
  return data.events.length ? '' : '已核对调用，暂无公开输出。';
}

export function TokenCallEvidence({ runId, nodeId, id, agentId }: {
  runId: string; nodeId: string; id: string; agentId: string;
}) {
  const data = useCallEvidence(runId, nodeId, id, agentId, true);
  return <section tabIndex={0} aria-label="本次调用公开输出" className="mt-2 max-h-60 overflow-auto rounded-lg border border-line bg-subtle/40 p-2 focus-visible:ring-2 focus-visible:ring-accent">
    <p role="status" className="text-muted">{evidenceNotice(data)}</p>
    {data?.events.map(event => event.kind === 'tool' ? <ToolEventRow key={event.id} event={event} />
      : <p key={event.id} className="whitespace-pre-wrap py-1 [overflow-wrap:anywhere]">{event.message}</p>)}
  </section>;
}
