import { describe, expect, it } from 'vitest';
import type { AgentInterval, MeetingView } from '../src/types/operations';
import { meetingTimeline } from '../src/components/meetings/meeting-timeline';
import { inMeetingQueue, meetingQueueLink, meetingWindow } from '../src/components/meetings/meeting-records';

describe('meeting room queues and timeline', () => {
  it('does not use failed, skipped or ambiguous attempts to describe a speaker’s reply', () => {
    const at = '2026-12-01T10:00:00Z';
    const room = { messages: [{ id: 'reply', author: '研发', kind: 'agent', round: 1, at, text: '有条件通过' }] } as MeetingView;
    const ok: AgentInterval = { id: 'ok', runId: 'r', runTitle: '讨论', role: 'meeting', round: 1, lane: '研发',
      agentId: 'a', agentLabel: 'A', title: '发言', description: '', startedAt: at, finishedAt: at, status: 'completed', model: 'Alpha', attempts: 2 };
    const skipped = { ...ok, id: 'skip', status: 'failed' as const, skipped: true, attempts: 6, model: 'Beta' };
    const rows = meetingTimeline(room, [skipped, ok]);
    expect(rows.find(row => row.id === 'skip')).toMatchObject({ phase: '已跳过', tone: 'neutral' });
    expect(rows.find(row => row.id === 'reply')).toMatchObject({ model: 'Alpha', attempts: 2, agentId: 'a' });
    const [uncertain] = meetingTimeline(room, [ok, { ...ok, id: 'other', attempts: 3, agentId: 'b' }]);
    expect(uncertain.attempts).toBeUndefined();
    expect(uncertain.agentId).toBeUndefined();
    expect(meetingTimeline(room, [skipped]).find(row => row.id === 'reply')?.model).toBeUndefined();
  });
  it('keeps independent work queues and does not infer pending actions from room status', () => {
    const both = { needsAdjudication: true, reportStale: true };
    expect(inMeetingQueue(both, 'decision')).toBe(true);
    expect(inMeetingQueue(both, 'stale')).toBe(true);
    expect(inMeetingQueue({}, 'all')).toBe(true);
    expect(inMeetingQueue({}, 'decision')).toBe(false);
  });
  it('opens the selected work queue directly without inferring actions for the default list', () => {
    expect(meetingQueueLink('room/1', 'all')).toBe('/meetings/room%2F1');
    expect(meetingQueueLink('m', 'decision')).toBe('/meetings/m?tab=adjudication');
    expect(meetingQueueLink('m', 'stale')).toBe('/meetings/m?tab=review&section=report');
  });
  it('pins history when new events arrive, then loads earlier pages without moving the end', () => {
    expect(meetingWindow(120, 80, null)).toEqual({ start:40, end:120, unread:0 });
    expect(meetingWindow(123, 80, 120)).toEqual({ start:40, end:120, unread:3 });
    expect(meetingWindow(123, 160, 120)).toEqual({ start:0, end:120, unread:3 });
    expect(meetingWindow(123, 80, null)).toEqual({ start:43, end:123, unread:0 });
  });
  it('clamps to available events when a refreshed roster timeline shrinks', () => {
    expect(meetingWindow(9, 80, 20)).toEqual({ start:0, end:9, unread:0 });
  });
});
