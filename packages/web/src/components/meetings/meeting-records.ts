type Attention = { needsAdjudication?: boolean; reportStale?: boolean };
export type MeetingQueue = 'all' | 'decision' | 'stale';

export function inMeetingQueue(room: Attention, queue: MeetingQueue) {
  return queue === 'decision' ? Boolean(room.needsAdjudication) : queue === 'stale' ? Boolean(room.reportStale) : true;
}

/** Pin the historical window while arrivals accumulate, without rendering an unbounded feed. */
export function meetingWindow(total: number, limit: number, seen: number | null) {
  const end = seen === null ? total : Math.min(seen, total);
  return { start: Math.max(0, end - limit), end, unread: total - end };
}
