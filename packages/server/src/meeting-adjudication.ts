import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DiscussionRound } from './meeting-review.js';
import type { FocusedReview } from './meeting-delivery.js';

const optionalText = (length: number) => z.string().trim().max(length).nullish().transform((value) => value || undefined);
const questionSchema = z.object({
  title: z.string().trim().min(1).max(100),
  question: z.string().trim().min(1).max(800),
  context: optionalText(1200),
  recommendation: optionalText(1200),
  evidenceIds: z.array(z.string().trim().min(1).max(128)).max(8).nullish().transform((value) => value ?? []),
});

export const questionsSchema = z.array(questionSchema).min(1).max(8);
export const adjudicationSchema = z.object({ questions: questionsSchema });
export const adjudicationReplySchema = z.object({
  batchId: z.string().uuid(),
  answers: z.array(z.object({ questionId: z.string().uuid(), text: z.string().trim().min(1).max(1500) })).min(1).max(8),
});

export interface Adjudication {
  id: string;
  round: number;
  createdAt: string;
  reason: string;
  questions: Array<z.infer<typeof questionSchema> & { id: string; sourceIds?: string[] }>;
  reply?: { actor: string; at: string; answers: z.infer<typeof adjudicationReplySchema>['answers'] };
}

export function prepareIssueAdjudication(review: FocusedReview, at: string): Adjudication | undefined {
  const issues = (review.issues ?? []).filter((issue) => issue.kind === 'human' && !issue.input && issue.impact !== 'minor').slice(0, 8);
  if (!issues.length) return undefined;
  return { id: randomUUID(), round: review.number, createdAt: at,
    reason: '开发计划已保存。以下决定会改变任务范围、实现或验收条件。提交后只继续核对受影响部分。',
    questions: issues.map((issue) => ({ id: randomUUID(), title: issue.title, question: issue.question,
      context: issue.sources.map(({ criterion }) => criterion).join('；').slice(0, 1200),
      recommendation: issue.recommendation,
      evidenceIds: [...new Set(issue.sources.flatMap((source) => source.evidenceIds))],
      sourceIds: issue.sources.filter((source) => source.kind === 'human').map(({ id }) => id) })),
  };
}

export function prepareAdjudication(round: DiscussionRound, at: string, proposed?: z.infer<typeof questionsSchema>): Adjudication {
  const evidence = new Set(round.evidence.map(({ id }) => id));
  const reason = round.decision?.reason || '根据本轮提案与复核，请确认仍需人工决定的条件。';
  const fallback = [{ title: '确认待决事项', question: round.proposal?.question || '请给出你对本轮待决事项的裁决。',
    context: undefined, recommendation: undefined, evidenceIds: [] }];
  return { id: randomUUID(), round: round.number, createdAt: at, reason,
    questions: (proposed ?? fallback).map((item) => ({ ...item, id: randomUUID(),
      evidenceIds: [...new Set(item.evidenceIds)].filter((id) => evidence.has(id)) })) };
}
