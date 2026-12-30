import { callSubject } from '../src/components/meetings/MeetingFlow';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentInterval, MeetingView } from '../src/types/operations';
import { MeetingActivity, MeetingConnection, MeetingMessage } from '../src/components/meetings/MeetingChat';
import { MeetingMembers } from '../src/components/meetings/MeetingWorkspacePanels';
import { meetingTab, meetingTabs } from '../src/components/meetings/meeting-records';

const time = '2026-12-01T13:34:11Z';
const running: AgentInterval = {
  id: 'first', runId: 'r', runTitle: '方案讨论', role: 'meeting', lane: '架构师', agentId: 'codex',
  agentLabel: 'Codex', title: '独立评审', description: '', startedAt: time, status: 'running', progress: '不显示局部输出',
};
const queued: AgentInterval = { ...running, id: 'second', lane: '质检员', queue: { queuedAt: time, reason: 'model' } };
const room = {
  host: { agentId: 'codex' }, status: 'running', roles: ['架构师', '质检员'].map(name => ({ name, agentId: 'codex', responsibility: '核验草稿', prompt: '' })),
} as MeetingView;

describe('会议工作区', () => {
  it('按工作顺序排列，角色未分配或未确认时先引导配置，保留用户指定入口', () => {
    expect(meetingTabs.map(tab => tab.id)).toEqual(['roles', 'discussion', 'flow', 'review']);
    expect(meetingTab(null, null, { status: 'draft', roles: [] })).toBe('roles');
    expect(meetingTab(null, null, { status: 'failed', roles: [] })).toBe('roles');
    expect(meetingTab(null, null, { status: 'paused', roles: [] })).toBe('discussion');
    expect(meetingTab(null, null, { ...room, status: 'failed' })).toBe('discussion');
    expect(meetingTab(null, null, { ...room, status: 'organizing' })).toBe('roles');
    expect(meetingTab(null, null, { ...room, rosterNeedsReview: true })).toBe('roles');
    expect(meetingTab(null, null, room)).toBe('discussion');
    expect(meetingTab('adjudication', null, room)).toBe('review');
    expect(meetingTab('delivery', null, room)).toBe('review');
    expect(meetingTab('plan', null, room)).toBe('review');
    expect(meetingTab('review', 'report', room)).toBe('review');
    for (const tab of meetingTabs) expect(meetingTab(tab.id, null, { ...room, rosterNeedsReview: true })).toBe(tab.id);
  });

  it('压缩任务行仅去掉已显示的角色名，不截短真正的任务或相似后缀', () => {
    expect(callSubject('独立评审 · 交付负责人', '交付负责人')).toBe('独立评审');
    expect(callSubject('交付负责人复核验收记录', '交付负责人')).toBe('交付负责人复核验收记录');
    expect(callSubject('核对 · 其他负责人', '交付负责人')).toBe('核对 · 其他负责人');
  });

  it('长发言直接显示到末尾，阅读不依赖手动展开', () => {
    const html = renderToStaticMarkup(<MeetingMessage divider={false} message={{
      id: 'long', at: time, kind: 'agent', author: '架构师', speaker: 'role:架构师',
      text: '会议正文'.repeat(300) + '\\n\\n最后一条验收标准',
    }} />);
    expect(html).toContain('最后一条验收标准');
    expect(html).not.toContain('reply-disclosure');
  });

  it('只展示真实活跃、排队和主持活动，不推测未开始的主持调用', () => {
    const host = { ...running, id: 'host', lane: '主席', speakerKind: 'host' as const };
    const html = renderToStaticMarkup(<MeetingActivity visible organizing={false} intervals={[
      host, queued, running, { ...running, id: 'bad', lane: '跳过', skipped: true },
      { ...running, id: 'old', lane: '结束', finishedAt: time },
    ]} onMonitor={() => {}} />);
    expect(html).toContain('2 项处理中 · 1 项排队');
    expect(html).not.toMatch(/agent-mood|data-lop-/);
    expect(html).toContain('主持人');
    expect(html).toContain('等待模型名额');
    expect(html).toContain('已收到输出片段');
    expect(html).not.toMatch(/不显示局部输出|跳过|结束/);
    const pending = renderToStaticMarkup(<MeetingActivity visible organizing={false} intervals={[]} onMonitor={() => {}} />);
    expect(pending).toContain('等待下一项活动');
    expect(pending).not.toContain('主持人');
  });

  it('区分客户端明确上报和静默等待，不从经过时间推断思考进度', () => {
    const html = renderToStaticMarkup(<MeetingActivity visible organizing={false} intervals={[
      { ...running, id:'tool', observedAt:time, progress:'读取文件 已返回' },
      { ...running, id:'silent', observedAt:undefined, progress:undefined },
    ]} onMonitor={() => {}} />);
    expect(html).toContain('读取文件 已返回');
    expect(html).toContain('等待客户端回传');
    expect(html).toContain('上次反馈');
    expect(html).not.toContain('正在思考');
  });

  it('排队在成员卡和状态栏单独显示，快照中断时不继续显示活动', () => {
    const render = (stale: boolean) => renderToStaticMarkup(<MeetingMembers room={room} intervals={[running, queued]}
      agents={[]} selected={null} stale={stale} onSelect={() => {}} />);
    const roster = render(false);
    expect(roster).toContain('1 项处理中 · 1 项排队');
    expect(roster).toContain('data-queued="true" data-active="false"');
    expect(roster).toContain('等待模型名额');
    expect(roster).toContain('data-member-state="reviewing"');
    expect(roster).toContain('data-member-state="queued"');
    const frozen = render(true);
    expect(frozen).toContain('状态待同步');
    expect(frozen).not.toMatch(/data-queued="true"|data-active="true"|独立评审中|等待模型名额/);
    const connection = renderToStaticMarkup(<MeetingConnection stale lastSuccessAt={Date.parse(time)} reload={() => {}} />);
    expect(connection).toContain('会议更新中断');
    expect(connection).toContain('上次读取');
    expect(connection).not.toContain('事件流已连接');
  });


  it('三张已返回的卡保持同一业务状态，但按职责区分；失败不会被待裁决盖住', () => {
    const finish = (call: AgentInterval): AgentInterval => ({ ...call, status: 'completed', finishedAt: time, queue: undefined });
    const calls = [finish({ ...running, id: 'host', lane: '主持人', speakerKind: 'host' }), finish(running), finish(queued)];
    const render = (result: AgentInterval[], adjudication = false, stale = false) =>
      renderToStaticMarkup(<MeetingMembers room={{ ...room, needsAdjudication: adjudication }} intervals={result}
        agents={[]} selected={null} stale={stale} onSelect={() => {}} />);
    for (const output of [render(calls), render(calls, false, true)]) {
      expect(output.match(/data-member-state="completed"/g)).toHaveLength(3);
      expect(output.match(/>已返回</g)).toHaveLength(3);
      for (const job of ['host', 'architecture', 'verification']) expect(output).toContain('data-member-role="' + job + '"');
      if (!output.includes('上次读取的成员信息')) expect(output).toContain('3 位成员（含主持人）');
      expect(output).not.toMatch(/class="agent-mood"|data-lop-|meeting-lop-avatar/);
      expect(output.match(/class="meeting-seat-status"/g)).toHaveLength(3);
      expect(output.match(/class="meeting-seat-client"/g)).toHaveLength(3);
      expect(output.match(/class="meeting-role-mark"/g)).toHaveLength(3);
    }
    const adjudication = render([calls[0]!, { ...calls[1]!, status: 'failed' }, { ...calls[2]!, skipped: true }], true);
    expect(adjudication).toMatch(/data-member-state="waiting"[\s\S]*?>等待裁决</);
    expect(adjudication).toMatch(/data-member-state="failed"[\s\S]*?>调用失败</);
    expect(adjudication).toMatch(/data-member-state="skipped"[\s\S]*?>已跳过</);
  });

  it('同一客户端的主持与成员仍可辨别，人工发言使用独立的人物标记', () => {
    const line = (kind: 'host' | 'agent' | 'human') => renderToStaticMarkup(<MeetingMessage divider={false}
      message={{ id: kind, at: time, text: '先核对变更', kind,
        author: kind === 'host' ? '主持人' : kind === 'agent' ? '架构师' : '负责人',
        speaker: kind === 'host' ? 'host' : kind === 'agent' ? 'role:架构师' : null,
        agentId: kind === 'human' ? undefined : 'codex' }} />);
    expect(line('host')).toContain('chat-host-mark');
    expect(line('agent')).not.toContain('chat-host-mark');
    for (const kind of ['host', 'agent'] as const) expect(line(kind)).toContain('/logos/codex.svg');
    expect(line('human')).toContain('data-chat-face="user"');
    expect(line('human')).not.toContain('agent-brand-avatar');
  });

  it('保留角色、提案和复核证据，人工发言不冒充模型', () => {
    const html = renderToStaticMarkup(<MeetingMessage divider message={{ id: 'm', kind: 'agent', at: time, speaker: 'role:架构师',
      author: '架构师', text: '**先保存**，再同步。', phase: '复核', stance: '有异议', attempts: 2, requestId: 'req-1', round: 2 }} />);
    expect(html).toContain('第 2 轮');
    expect(html).toContain('<strong>先保存</strong>');
    expect(html).toContain('有异议');
    expect(html).toContain('本阶段调用 2 次');
    expect(html).toContain('req-1');
    const mine = renderToStaticMarkup(<MeetingMessage divider={false} message={{
      id: 'h', kind: 'human', at: time, speaker: null, author: '负责人', text: '补充条件',
    }} />);
    expect(mine).toContain('data-author="human"');
    expect(mine).not.toMatch(/调用明细|agent-brand-avatar|meeting-round-divider/);
  });
});
