import { z } from 'zod';
import { InvalidTurnOutput, readTurnJson } from './text-turn.js';

function replyObject(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Parse only the adapter's public answer channel. Never recover an answer from provider logs/diagnostics. */
export function readChairAnswer(answers:string[],diagnostic:string):{text:string} {
  for (let value of answers) {
    value=value.trim().replace(/^\x60{3}(?:json|markdown|md)?\s*\n([\s\S]*?)\n\x60{3}$/i,'$1').trim();
    if (!value || /<\/?(?:think(?:ing)?|analysis|reasoning|tool(?:_call)?|system|assistant)\b/i.test(value) || value.includes('WORKFLOW_MEETING_CHAT_REPLY')) continue;
    if (/^[\[{]/.test(value)) {
      try {const parsed=JSON.parse(value) as {text?:unknown}; if(!parsed || typeof parsed.text!=='string')continue; value=parsed.text.trim();}
      catch{continue;}
    }
    if (value && value.length<=9000 && !/<\/?(?:think(?:ing)?|analysis|reasoning|tool(?:_call)?|system|assistant)\b/i.test(value))return {text:value};
  }
  throw new InvalidTurnOutput(diagnostic);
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
