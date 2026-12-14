import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConfirmDialog } from '../src/components/ui/Workspace';
import { MeetingAdjudication } from '../src/components/meetings/MeetingAdjudication';
import { adjudicationRecords } from '../src/components/meetings/decision-desk';
import type { FocusedMeetingReview, MeetingAdjudication as Batch, MeetingView } from '../src/types/operations';

const question = { id: 'q', title: '选择离线范围', question: '哪些内容支持离线？', evidenceIds: ['agenda'], sourceIds: ['R1-1'] };
const batch: Batch = { id: 'b', round: 1, reason: '等待裁决', createdAt: '', questions: [question] };
const focused: FocusedMeetingReview = {
  number: 1, phase: 'delivered', reviewers: [], reviews: [], warnings: [],
  evidence: [
    { id: 'agenda', kind: 'agenda', label: '会议议题', excerpt: '构建桌面端' },
    { id: 'user-note', kind: 'human', label: '新增约束', excerpt: '至少要保留专辑草稿' },
    { id: 'unrelated-note', kind: 'human', label: '无关输入', excerpt: '侧栏配色' },
  ],
  issues: [
    { id: 'offline', title: '离线范围', question: '范围？', impact: 'blocking', kind: 'human', sources: [
      { id: 'R1-1', author: '产品', criterion: '明确离线导出条件', evidenceIds: ['agenda'] },
    ] },
    { id: 'appearance', title: '主题颜色', question: '颜色？', impact: 'material', kind: 'design', sources: [
      { id: 'R1-2', author: '产品', criterion: '挑选配色', evidenceIds: ['unrelated-note'] },
    ] },
  ],
  investigations: [
    { issueId: 'offline', by: '工程', analysis: '离线模式依赖持久化', revision: '先保存草稿', evidenceIds: ['user-note', 'fabricated'] },
    { issueId: 'appearance', by: '工程', analysis: '主题不相关', revision: '先不处理' },
  ],
  checks: [{ issueId: 'offline', by: '审查', verdict: 'open', explanation: '方案缺少导出步骤', taskIds: ['T-1'] }],
};

function render(room: Pick<MeetingView, 'focused' | 'focusedHistory' | 'reviewRounds'>) {
  return renderToStaticMarkup(<MeetingAdjudication room={{ ...room, adjudications: [batch] } as MeetingView}
    busy={false} clarifying={false} onClarify={() => {}} onSaved={() => {}} />);
}

describe('人工裁决的依据入口', () => {
  it('显示同一争议的角色评审、核查、复核与已引用的人工材料；原题只作为背景', () => {
    const records = adjudicationRecords({ focused }, batch, question);
    expect(records.map(({ kind, label }) => [kind, label])).toEqual([
      ['review', '产品 · 角色评审'], ['review', '工程 · 争议核查'], ['review', '审查 · 方案复核'],
      ['context', '原始议题 · 背景'], ['material', '新增约束'],
    ]);
    const html = render({ focused });
    expect(html).toContain('查看依据 · 4 项');
    expect(html).toContain('明确离线导出条件');
    expect(html).toContain('至少要保留专辑草稿');
    expect(html).not.toContain('侧栏配色');
    expect(html).not.toContain('主题不相关');
    expect(html).not.toContain('fabricated');
  });

  it('旧轮裁决不混用新轮材料；只有原题时不显示为一项证据', () => {
    const current = { ...focused, number: 2 };
    const old = { ...focused, evidence: focused.evidence.slice(0, 1), issues: [], investigations: [], checks: [] };
    const html = render({ focused: current, focusedHistory: [old] });
    expect(html).toContain('查看议题背景');
    expect(html).toContain('仅有原始议题，尚无补充材料。');
    expect(html).not.toContain('查看依据 ·');
    expect(html).not.toContain('至少要保留专辑草稿');
  });
});

describe('会议中的操作层级', () => {
  it('只在多题时提供未答定位，并保留每个输入框的题名', () => {
    expect(render({ focused })).not.toContain('定位未答题');
    const questions = [question, { ...question, id: 'q2', title: '下一项' }];
    const html = renderToStaticMarkup(<MeetingAdjudication room={{ focused, adjudications: [{ ...batch, questions }] } as MeetingView}
      busy={false} clarifying={false} onClarify={() => {}} onSaved={() => {}} />);
    expect(html).toContain('定位未答题');
    expect(html).toContain('aria-controls="adjudication-q"');
    expect(html).toContain('for="adjudication-q2"');
    expect(html).toContain('id="adjudication-q2"');
    expect(html).toContain('下一项');
  });

  it('草案确认使用主色，删除确认保留危险色', () => {
    const dialog = (confirmVariant?: 'primary') => renderToStaticMarkup(
      <ConfirmDialog open title="核对" action="确认" onCancel={() => {}} onConfirm={() => {}} confirmVariant={confirmVariant}>内容</ConfirmDialog>);
    expect(dialog()).toContain('bg-danger');
    expect(dialog('primary')).toContain('bg-primary');
    expect(dialog('primary')).not.toContain('bg-danger');
  });
});
