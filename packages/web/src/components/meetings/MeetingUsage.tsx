import { useEffect, useRef } from 'react';
import { fetchMeetingTokenUsage } from '../../lib/api';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { TokenUsageMeter } from '../run/TokenUsageMeter';

/** Dedicated read-only meeting accounting. Never query the run ledger: a
 * meeting may hand off to a run, but the two consumption scopes are distinct. */
export function MeetingUsage({ id, updated, readAt, active }: {
  id: string; updated: string; readAt?: number; active: boolean;
}) {
  const { data, loading, connected, refresh } = useLiveSnapshot(() => fetchMeetingTokenUsage(id));
  const last = useRef({ updated, readAt });
  useEffect(() => {
    const previous = last.current;
    last.current = { updated, readAt };
    if (previous.updated !== updated || (!data && !loading && previous.readAt !== readAt)) refresh();
  }, [updated, readAt, data, loading, refresh]);
  // Current meeting changes only; SSE reconnect also refreshes the snapshot.
  useLiveRefresh(connected, refresh, {
    runId: id, refreshIntervalMs: 650,
    accepts: ({ raw }) => !raw?.type || raw.type === 'meeting.updated',
  });
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);
  return <TokenUsageMeter scope="meeting" data={data} loading={loading} />;
}
