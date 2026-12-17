import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { confirmedDecisionRehearsal, decisionRehearsalLink, MeetingDecisionRehearsal } from '../src/components/meetings/MeetingDecisionRehearsal';
import type { MeetingTrace } from '../src/lib/meeting-trace';
import type { FocusedMeetingReview, MeetingTask, MeetingView } from '../src/types/operations';

const ready = (id: string, title: string, acceptance: MeetingTask['acceptance'], issueIds: string[] = []): MeetingTask => ({
  id, title, acceptance, issueIds, owner: '实现', stage: '开发', objective: '', steps: [], dependsOn: [], artifacts: [], state: 'ready',
});
const criteria = { procedure: '两人同时提交同一设备和时段', expected: '只接受一条预约；另一条返回冲突。' };
const task = ready('API', '预约服务', [criteria], ['race', 'open']);
const review: FocusedMeetingReview = {
  number: 3, phase: 'delivered', outcome: 'converged', reviewers: [], reviews: [], warnings: [],
  evidence: [
    { id: 'source', kind: 'human', label: '本轮人工补充', excerpt: '同一设备、同一时段只能有一个预约。' },
    { id: 'other', kind: 'agent', label: '无关意见', excerpt: '改一下颜色。' },
  ],
  issues: [
    { id: 'race', title: '同时提交', question: '并发怎么办？', kind: 'design', impact: 'material',
      sources: [{ author: '审查', criterion: '同一时段只有一条记录', evidenceIds: ['source', 'missing'] }] },
    { id: 'open', title: '未关闭的一般事项', question: '编号怎么显示？', kind: 'design', impact: 'minor',
      sources: [{ author: '审查', criterion: '编号可读', evidenceIds: ['other'] }] },
  ],
  checks: [
    { issueId: 'race', by: '审查', verdict: 'addressed', explanation: '计划包含复核要求', taskIds: ['API'] },
    { issueId: 'open', by: '审查', verdict: 'open', explanation: '待定', taskIds: ['API'] },
  ],
  openIssueIds: ['open'],
  investigations: [],
  plan: { summary: '实验室设备预约', tasks: [
    ready('UI', '列表界面', [{ procedure: '打开预约页', expected: '显示可预约设备。' }]),
    task,
    { ...ready('FUTURE', '待确认工作', [{ procedure: '无关操作', expected: '无关结果' }]), state: 'conditional' },
  ] },
};

const room: MeetingView = {
  id: 'meeting-1', title: '预约会议', agenda: '实验室设备预约', mode: 'manual', host: { agentId: 'host' }, roles: [], turns: [],
  status: 'complete', updatedAt: '2026-12-17T09:00:00.000Z', round: 3, revision: 5, workspaceRoot: 'demo', messages: [],
  linkedRunId: 'run-1', focused: review, report: '保存后的开发计划书', reportOutcome: 'converged', runHandoff: 'confirmed',
};
const trace: MeetingTrace = { runId: 'run-1', mode: 'formal', unavailable: false, meetings: [{
  meetingId: room.id, title: room.title, round: 3, checkedAt: room.updatedAt, issues: [], current: 'same',
  tasks: [{ id: task.id, title: task.title, owner: task.owner, state: task.state, issueIds: task.issueIds,
    acceptance: task.acceptance, artifacts: [], links: [] }],
}] };

const render = (value = room, stale = false) => renderToStaticMarkup(<StaticRouter>
  <MeetingDecisionRehearsal room={value} stale={stale} />
</StaticRouter>);

describe('会议决议试演', () => {
  it('首选和本轮已复核争议明确关联的例子，其他就绪任务仍可选，材料仅显示真实引用', () => {
    const rehearsal = confirmedDecisionRehearsal(room)!;
    expect(rehearsal.defaultCase.task.id).toBe('API');
    expect(rehearsal.cases.map(({task}) => task.id)).toEqual(['UI', 'API']);
    expect(rehearsal.defaultCase.sources.map(({id}) => id)).toEqual(['source']);
    const html = render();
    expect(html).toContain('决议试演');
    expect(html).toContain('待验收');
    expect(html).toContain('不执行测试');
    expect(html).toContain('预期结果');
    expect(html).toContain(criteria.procedure);
    expect(html).toContain(criteria.expected);
    expect(html).toContain('同一设备、同一时段只能有一个预约。');
    expect(html).toContain('选择验收例子');
    expect(html).not.toContain('改一下颜色。');
    expect(html).not.toContain('未关闭的一般事项');
    expect(html).not.toContain('无关操作');
    expect(html).not.toContain('已通过');
  });

  it('未保存、未达共识、有条件试运行、旧规格、离线快照不显示为待验收', () => {
    expect(render(room, true)).toBe('');
    expect(render({ ...room, reportStale: true })).toBe('');
    expect(render({ ...room, report: undefined })).toBe('');
    expect(render({ ...room, status: 'running' })).toBe('');
    expect(render({ ...room, runHandoff: 'trial' })).toBe('');
    expect(render({ ...room, needsAdjudication: true })).toBe('');
    expect(render({ ...room, focused: { ...review, phase: 'verification' } })).toBe('');
    expect(render({ ...room, focused: { ...review, outcome: 'unresolved' } })).toBe('');
    expect(render({ ...room, focused: { ...review, plan: undefined } })).toBe('');
  });

  it('只有本次正式运行、当前轮次和完全匹配的验收例子才能导航', () => {
    const { round, defaultCase, cases } = confirmedDecisionRehearsal(room)!;
    const link = (data: MeetingTrace | null, item = defaultCase) => decisionRehearsalLink(room, round, item, data);
    const snapshot = trace.meetings[0]!;
    expect(link(trace)).toBe('/preview?runId=run-1&meetingId=meeting-1&decisionCase=API%3A0#meeting-decision-trace');
    expect(link(trace, cases[0])).toBeUndefined();
    expect(link(null)).toBeUndefined();
    expect(link({ ...trace, runId: 'other' })).toBeUndefined();
    expect(link({ ...trace, mode: 'trial' })).toBeUndefined();
    expect(link({ ...trace, mode: 'early' })).toBeUndefined();
    expect(link({ ...trace, unavailable: true })).toBeUndefined();
    expect(link({ ...trace, meetings: [{ ...snapshot, meetingId: 'other' }] })).toBeUndefined();
    expect(link({ ...trace, meetings: [{ ...snapshot, round: 2 }] })).toBeUndefined();
    expect(link({ ...trace, meetings: [{ ...snapshot, current: 'changed' }] })).toBeUndefined();
    expect(link({ ...trace, meetings: [{ ...snapshot, tasks: [{ ...snapshot.tasks[0]!, acceptance: [{ ...criteria, expected: '不一致' }] }] }] })).toBeUndefined();
    const exact = { ...room, decisionRunId: 'exact-run' };
    expect(decisionRehearsalLink(exact, round, defaultCase, trace)).toBeUndefined();
    expect(decisionRehearsalLink(exact, round, defaultCase, { ...trace, runId: 'exact-run' }))
      .toBe('/preview?runId=exact-run&meetingId=meeting-1&decisionCase=API%3A0#meeting-decision-trace');
    expect(link({ ...trace, meetings: [null] } as unknown as MeetingTrace)).toBeUndefined();
    expect(link({ ...trace, meetings: [{ ...snapshot, tasks: null }] } as unknown as MeetingTrace)).toBeUndefined();
    expect(render({ ...room, linkedRunId: undefined })).toContain('本轮还没有可核对的运行记录。');
  });
});
