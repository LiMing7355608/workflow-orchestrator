import { describe, expect, it } from 'vitest';
import { inMeetingQueue, meetingQueueLink, meetingWindow } from '../src/components/meetings/meeting-records';

describe('meeting room queues and timeline', () => {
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
