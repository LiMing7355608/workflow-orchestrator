import { z } from 'zod';
import { questionsSchema } from './meeting-adjudication.js';

const evidenceIds = z.array(z.string().trim().min(1).max(128)).max(24);
export const proposalSchema = z.object({
  text: z.string().trim().min(8).max(12_000),
  evidenceIds,
  question: z.string().trim().max(800).nullish().transform((value) => value || undefined),
});
export const reviewSchema = z.object({
  proposalId: z.string().trim().min(1).max(128),
  stance: z.enum(['support', 'object', 'abstain']),
  reasoning: z.string().trim().min(1).max(3600),
  evidenceIds,
  blockers: z.array(z.string().trim().min(1).max(800)).max(16),
  gaps: z.array(z.string().trim().min(1).max(800)).max(16),
  resolvedIds: evidenceIds,
});

export const moderatorSchema = z.object({
  action: z.enum(['converge', 'iterate', 'ask_human', 'stop_budget']),
  reason: z.string().trim().min(1).max(4500),
  nextFocus: z.string().trim().max(1000).nullish().transform((value) => value || undefined),
  questions: z.preprocess((value) => {
    const parsed = questionsSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }, questionsSchema.optional()),
}).refine((choice) => choice.action !== 'iterate' || Boolean(choice.nextFocus), { path: ['nextFocus'] });

export const defaultMeetingBudget = { maxCalls: 42, maxMinutes: 12 };

export interface DiscussionBudget {
  maxCalls: number;
  maxMinutes: number;
  calls: number;
  startedAt: string;
  finishedAt?: string;
  stopReason?: string;
}

export interface EvidenceReference {
  id: string;
  kind: 'agenda' | 'human' | 'agent' | 'host';
  label: string;
  excerpt: string;
}

export type Proposal = z.infer<typeof proposalSchema> & { id: string };
export type ReviewVote = z.infer<typeof reviewSchema> & { role: string };
export type Moderation = z.infer<typeof moderatorSchema>;
export interface Objection {
  id: string;
  role: string;
  text: string;
}
export interface DiscussionDecision {
  outcome: 'converged' | 'continue' | 'needs_human' | 'unresolved';
  reason: string;
  support: number;
  required: number;
  missing: string[];
  gaps: string[];
  objections: Objection[];
  moderation?: Moderation;
  nextFocus?: string;
}
export interface DiscussionRound {
  number: number;
  revision: number;
  humanNoteId?: string;
  phase: 'opinions' | 'proposal' | 'review' | 'moderating' | 'decided';
  members: string[];
  evidence: EvidenceReference[];
  proposal?: Proposal;
  votes: ReviewVote[];
  decision?: DiscussionDecision;
}

export function decideRound(round: DiscussionRound, carried: Objection[], controls: {
  missingOpinions: string[];
  limit: boolean;
  humanChanged: boolean;
}): DiscussionDecision {
  const proposal = round.proposal!;
  const votes = new Map<string, ReviewVote>();
  for (const vote of round.votes) {
    if (vote.proposalId === proposal.id && round.members.includes(vote.role) && !votes.has(vote.role)) votes.set(vote.role, vote);
  }
  const refs = new Map(round.evidence.map((item) => [item.id, item]));
  const used = new Set([...proposal.evidenceIds, ...[...votes.values()].flatMap((vote) => vote.evidenceIds)]);
  const gaps = [...votes.values()].flatMap((vote) => vote.gaps.map((gap) => vote.role + ' · ' + gap));
  for (const vote of votes.values()) {
    if (vote.stance === 'support' && !vote.evidenceIds.some((id) => refs.has(id))) {
      gaps.push(vote.role + ' · 支持意见缺少可核对的引用。');
    }
  }
  if ([...used].some((id) => !refs.has(id))) gaps.push('有引用无法对应到本轮保留的材料。');
  if (!proposal.evidenceIds.some((id) => refs.get(id)?.kind === 'agenda' || refs.get(id)?.kind === 'human')) {
    gaps.push('提案缺少议题或人工约束的可追溯依据。');
  }

  const missing = round.members.filter((role) => controls.missingOpinions.includes(role) || !votes.has(role));
  const objections = carried.filter((item) => {
    const vote = votes.get(item.role);
    return vote?.stance !== 'support' || !vote.resolvedIds.includes(item.id);
  });
  for (const vote of votes.values()) {
    const blockers = vote.blockers.length || vote.stance !== 'object' ? vote.blockers : [vote.reasoning];
    for (const [index, text] of blockers.entries()) {
      if (!objections.some((item) => item.role === vote.role && item.text === text)) {
        objections.push({ id: proposal.id + ':' + round.members.indexOf(vote.role) + ':' + index, role: vote.role, text });
      }
    }
  }
  const support = [...votes.values()].filter((vote) => vote.stance === 'support').length;
  const required = Math.max(1, Math.ceil(round.members.length * 2 / 3));
  const passed = support >= required && !missing.length && !gaps.length && !objections.length &&
    !proposal.question && !controls.humanChanged;
  const reasons = [
    proposal.question,
    controls.humanChanged ? '本轮收到新的人工约束，需要按最新要求重审。' : undefined,
    support < required ? '支持票未达门槛。' : undefined,
    missing.length ? missing.length + ' 个角色缺少有效发言或复核。' : undefined,
    gaps.length ? gaps.length + ' 项证据缺口待核对。' : undefined,
    objections.length ? objections.length + ' 项阻断异议待解决。' : undefined,
  ].filter(Boolean);
  return {
    outcome: passed ? 'converged' : controls.limit ? 'unresolved' : 'continue',
    reason: passed ? '本轮提案已满足支持门槛，阻断异议与决定性证据缺口均已处理。' : reasons.join(' '),
    support, required, missing, gaps: [...new Set(gaps)], objections,
  };
}

export function applyModeration(assessment: DiscussionDecision, choice: Moderation | undefined, options: {
  nextRoundAffordable: boolean;
  humanChanged: boolean;
}): DiscussionDecision {
  const decision = { ...assessment, moderation: choice };
  if (options.humanChanged || choice?.action === 'iterate') {
    const nextFocus = options.humanChanged ? '纳入最新人工约束并重新复核提案。' : choice?.nextFocus;
    const reason = options.humanChanged ? '本轮收到新的人工约束，需要重审。' : choice!.reason;
    return options.nextRoundAffordable
      ? { ...decision, outcome: 'continue', reason, nextFocus }
      : { ...decision, outcome: 'needs_human', reason: '剩余调用预算不足以复核完整的一轮。' + reason, nextFocus };
  }
  if (!choice) return { ...decision, outcome: 'needs_human', reason: '主持模型未返回有效判断。可以继续讨论或生成待确认方案。' };
  if (choice.action === 'converge') {
    return assessment.outcome === 'converged'
      ? { ...decision, reason: choice.reason }
      : { ...decision, outcome: 'needs_human', reason: '主持模型建议收敛。复核仍有待处理项。' + assessment.reason };
  }
  return { ...decision, outcome: 'needs_human', reason: choice.reason, nextFocus: choice.nextFocus };
}

export function decisionMarkdown(round: DiscussionRound, outcome: 'converged' | 'unresolved') {
  const choice = round.proposal;
  const decision = round.decision;
  if (!choice || !decision) return '> 决策状态 · 阶段方案，当前轮尚未完成复核。\n\n';
  const sources = [...new Set(choice.evidenceIds)].flatMap((id) => {
    const item = round.evidence.find((entry) => entry.id === id);
    return item ? [item.label + '（' + id + '）'] : [];
  });
  return [
    '> 决策状态 · ' + (outcome === 'converged' ? '已达成共识' : '阶段方案，待人工确认'),
    '', '## 本轮复核记录', '',
    '- 轮次与提案编号 · 第 ' + round.number + ' 轮 / ' + choice.id,
    '- 角色支持票 · ' + decision.support + ' / ' + decision.required + '（门槛）',
    ...(decision.moderation ? ['- 主持判断 · ' + decision.moderation.reason] : []),
    ...(decision.nextFocus ? ['- 下轮重点 · ' + decision.nextFocus] : []),
    ...sources.map((source) => '- 提案依据 · ' + source),
    ...decision.missing.map((role) => '- 缺席复核 · ' + role),
    ...decision.gaps.map((gap) => '- 证据缺口 · ' + gap),
    ...decision.objections.map((item) => '- 阻断异议 · ' + item.role + ' · ' + item.text),
    ...(outcome === 'unresolved' ? ['- 待决事项 · ' + (decision.outcome === 'converged'
      ? '收到新的议题设置或人工约束，需要重新复核。' : decision.reason)] : []),
    '', '',
  ].join('\n');
}
