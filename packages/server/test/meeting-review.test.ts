import { expect, it } from 'vitest';
import { applyModeration, decideRound, type DiscussionRound, type Objection, type ReviewVote } from '../src/meeting-review.js';

const base: DiscussionRound = {
  number: 2, revision: 0, phase: 'review', members: ['产品', '工程', '审查'],
  evidence: [{ id: 'agenda', kind: 'agenda', label: '议题', excerpt: '核对首期需求' }],
  proposal: { id: 'new', text: '实现离线功能并演练恢复。', evidenceIds: ['agenda'] }, votes: [],
};
const controls = { limit: true, missingOpinions: [], humanChanged: false };

function vote(role: string, change: Partial<ReviewVote> = {}): ReviewVote {
  return {
    role, proposalId: 'new', stance: 'support', reasoning: '符合议题',
    evidenceIds: ['agenda'], blockers: [], gaps: [], resolvedIds: [], ...change,
  };
}

it('不重复计票，只计算当前提案及在册成员', () => {
  const round = { ...base, votes: [vote('产品'), vote('产品'), vote('工程', { proposalId: 'old' }), vote('外部角色')] };
  expect(decideRound(round, [], controls)).toMatchObject({ outcome: 'unresolved', support: 1, required: 2, missing: ['工程', '审查'] });
});

it('达到票数时仍要求清除阻断异议，并逐项核对真实引用', () => {
  const prior: Objection = { id: 'from-last-round', role: '审查', text: '恢复用例缺失' };
  const accepted = { ...base, votes: [vote('产品'), vote('工程'), vote('审查', { resolvedIds: [prior.id] })] };
  expect(decideRound(accepted, [prior], controls).outcome).toBe('converged');
  expect(decideRound({ ...accepted, votes: [vote('产品', { resolvedIds: [prior.id] }), vote('工程'), vote('审查')] }, [prior], controls).objections)
    .toEqual([prior]);
  expect(decideRound({ ...accepted, votes: [vote('产品', { evidenceIds: ['无法定位的来源'] }), ...accepted.votes.slice(1)] }, [prior], controls))
    .toMatchObject({ outcome: 'unresolved', support: 3, gaps: expect.arrayContaining(['有引用无法对应到本轮保留的材料。']) });
  expect(decideRound(accepted, [prior], { ...controls, humanChanged: true }).outcome).toBe('unresolved');
});

it('保留主持的预算判断，人工补充后旧提案不能直接收敛', () => {
  const assessment = decideRound({ ...base, votes: base.members.map((role) => vote(role)) }, [], controls);
  const choice = { action: 'stop_budget' as const, reason: '再次复核的收益不足以覆盖剩余预算。' };
  expect(applyModeration(assessment, choice, { nextRoundAffordable: true, humanChanged: false }))
    .toMatchObject({ outcome: 'needs_human', moderation: choice, reason: choice.reason });
  expect(applyModeration(assessment, { action: 'converge', reason: '上一版达到共识。' }, {
    nextRoundAffordable: true, humanChanged: true,
  })).toMatchObject({ outcome: 'continue', nextFocus: '纳入最新人工约束并重新复核提案。' });
});
