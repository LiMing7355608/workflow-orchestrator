import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingDecisionSource } from '../src/components/run/MeetingDecisionTrace';
import { fetchMeetingTrace, type MeetingTraceSource } from '../src/lib/meeting-trace';

const commit = '1'.repeat(40);
const revision = 'e95fe7d7-72a5-42fd-970b-51da934e54ae';
const meeting: MeetingTraceSource = {
  meetingId: 'room-1', title: '设备预约边界', round: 2, checkedAt: '2026-12-17T08:45:00Z', current: 'changed',
  issues: [{ id: 'issue-overlap', title: '两人同时抢同一设备', open: false }],
  tasks: [{
    id: 'case-1', title: '并发预约', owner: '测试', state: 'ready', issueIds: ['issue-overlap'],
    acceptance: [{ procedure: '发出两次同一时段预约', expected: '一次 201，一次 409，只新增一条记录' }],
    artifacts: ['checks/reservations.json'],
    links: [{ nodeId: 'pytest', path: 'checks/reservations.json', evidence: { status: 'passed', commit, revision } }],
  }],
};
function render(source = meeting) {
  return renderToStaticMarkup(<StaticRouter><MeetingDecisionSource meeting={source} runId="run-x" selectedCase="case-1:0" /></StaticRouter>);
}
afterEach(() => vi.unstubAllGlobals());

describe('会议交接成品复验', () => {
  it('renders exact freeze provenance, a real acceptance procedure, and version-pinned evidence without asserting actual behavior', () => {
    const html = render();
    expect(html).toContain('第 2 轮');
    expect(html).toContain('不会自动改派');
    expect(html).toContain('/meetings/room-1?tab=review');
    expect(html).toContain('两人同时抢同一设备');
    expect(html).toContain('只新增一条记录');
    expect(html).toContain('data-picked-decision-case');
    expect(html).toContain('/runs/run-x?view=plan&amp;node=pytest');
    expect(html).toContain('expectedCommit=' + commit);
    expect(html).toContain('expectedRevision=' + revision);
    expect(html).toContain('交付记录符合');
    expect(html).not.toContain('成品实测通过');
  });
  it('never creates evidence or execution links from a title or an unmatched artifact', () => {
    const blank = render({ ...meeting, tasks: [{ ...meeting.tasks[0]!, state: 'conditional', links: [] }] });
    expect(blank).toContain('条件未清');
    expect(blank).toContain('尚未关联');
    expect(blank).not.toContain('任务产物');
    expect(blank).not.toContain('expectedCommit');
    const unchecked = render({ ...meeting, tasks: [{ ...meeting.tasks[0]!, links: [{ nodeId: 'pytest', path: 'a.json' }] }] });
    expect(unchecked).toContain('暂无版本匹配的核对记录');
    expect(unchecked).not.toContain('交付记录符合');
  });
  it('refuses mismatched run responses and never mutates', async () => {
    const fetch = vi.fn(async () => Response.json({ runId: 'other', unavailable: false, meetings: [meeting] }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchMeetingTrace('run-x')).toBeNull();
    expect(fetch).toHaveBeenCalledWith('/api/runs/run-x/meeting-trace', expect.not.objectContaining({ method: expect.any(String) }));
    fetch.mockImplementation(async () => Response.json({ runId: 'run-x', unavailable: false, meetings: [meeting] }));
    expect((await fetchMeetingTrace('run-x'))?.meetings[0]?.meetingId).toBe('room-1');
  });
});
