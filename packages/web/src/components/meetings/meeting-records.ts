import type { MeetingView } from '../../types/operations';

// These are work areas, not a completion checklist. Review and arbitration can repeat.
export const meetingTabs = [
  { id: 'roles', label: '分配角色' },
  { id: 'discussion', label: '会议讨论' },
  { id: 'flow', label: '协作监控' },
  { id: 'review', label: '方案与复核' },
  { id: 'adjudication', label: '人工裁决' },
  { id: 'plan', label: '项目计划书' },
  { id: 'delivery', label: '交付与运行' },
] as const;
export type RoomTab = (typeof meetingTabs)[number]['id'];

export function meetingTab(tab: string | null, section: string | null,
  room: Pick<MeetingView, 'rosterNeedsReview' | 'roles' | 'status'> | null): RoomTab {
  if (tab === 'review' && section === 'report') return 'delivery';
  const selected = meetingTabs.find(item => item.id === tab);
  if (selected) return selected.id;
  if (room && (room.rosterNeedsReview || room.status === 'organizing' || (!room.roles.length && (room.status === 'draft' || room.status === 'failed')))) return 'roles';
  return 'discussion';
}

type Attention = { needsAdjudication?: boolean; reportStale?: boolean };
export type MeetingQueue = 'all' | 'decision' | 'stale';

export function inMeetingQueue(room: Attention, queue: MeetingQueue) {
  return queue === 'decision' ? Boolean(room.needsAdjudication) : queue === 'stale' ? Boolean(room.reportStale) : true;
}

/** A filtered queue should open the work it describes, not the generic chat. */
export function meetingQueueLink(id: string, queue: MeetingQueue) {
  const path = '/meetings/' + encodeURIComponent(id);
  if (queue === 'decision') return path + '?tab=adjudication';
  if (queue === 'stale') return path + '?tab=review&section=report';
  return path;
}

/** Pin the historical window while arrivals accumulate, without rendering an unbounded feed. */
export function meetingWindow(total: number, limit: number, seen: number | null) {
  const end = seen === null ? total : Math.min(seen, total);
  return { start: Math.max(0, end - limit), end, unread: total - end };
}
