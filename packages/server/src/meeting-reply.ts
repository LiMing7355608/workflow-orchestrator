import { z } from 'zod';
import { InvalidTurnOutput, readTurnJson } from './text-turn.js';

function replyObject(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Text-only opinions can be recovered without making up a vote, evidence ID, or decision.
export const contributionSchema = z.preprocess((value) => {
  const object = replyObject(value);
  if (typeof object.text === 'string') return value;
  const alias = [object.markdown, object.content, object.answer].find((item) => typeof item === 'string' && item.trim());
  return alias === undefined ? value : { text: alias };
}, z.object({ text: z.string().trim().min(1).max(9000) }));

export function readContribution(replies: string[], diagnostic: string): { text: string } {
  try { return readTurnJson(replies, contributionSchema, diagnostic); }
  catch (error) {
    if (!(error instanceof InvalidTurnOutput)) throw error;
    const text = replies.map((part) => part.trim()).find((part) => part.length >= 12 && part.length <= 9000 &&
      !/^(?:[\[{<]|\x1b|```(?!m(?:arkdown|d)\b))/i.test(part) &&
      !/WORKFLOW_REASONING_|["'](?:proposalId|action|roles)["']\s*:/.test(part));
    if (!text) throw error;
    return { text };
  }
}
