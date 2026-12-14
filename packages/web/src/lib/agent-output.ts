import type { WorkflowEvent } from '../types/workflow';
import { eventToolLabel } from './tool-evidence';
import type { RunRole } from '../types/operations';

/** Scope observable process events to one conversation, never stream raw reasoning/tool payloads. */
export function progressFor(events: readonly WorkflowEvent[], scope: RunRole | 'control', limit = 8) {
  return compactOutput(events.filter(e => (scope === 'control' ? !e.nodeId : e.nodeId?.startsWith('role-' + scope + '-'))
    && (e.kind === 'tool' || e.kind === 'status' || e.kind === 'error' || e.kind === 'summary' || e.kind === 'text' || e.kind === 'result')), 'message').slice(-limit)
    .map(e => ({id: e.id, at: e.at, label: e.kind === 'tool' ? '调用工具：' + eventToolLabel(e) : e.kind === 'summary' ? '公开摘要：' + e.message : e.message}));
}

type Fragment<Body extends 'text' | 'message'> = {
  at: string;
  kind?: string;
  agent?: string;
  nodeId?: string;
  callId?: string;
} & Record<Body, string>;

/** Preserve the token stream, including whitespace supplied by the model. */
export function compactOutput<Body extends 'text' | 'message', Item extends Fragment<Body>>(
  items: readonly Item[], body: Body,
): Item[] {
  const output: Item[] = [];
  for (const item of items) {
    const previous = output.at(-1);
    const sameSpeaker = previous && previous.agent === item.agent && previous.nodeId === item.nodeId && previous.callId === item.callId;
    if (sameSpeaker && previous.kind === item.kind && (item.kind === 'text' || item.kind === 'thinking')) {
      output[output.length - 1] = { ...previous, at: item.at, [body]: previous[body] + item[body] };
    } else if (sameSpeaker && item.kind === 'result' && previous.kind === 'text' &&
        previous[body].trim() === item[body].trim()) {
      output[output.length - 1] = item;
    } else {
      output.push(item);
    }
  }
  return output;
}

export function replyFromOutput(items: readonly Fragment<'message'>[]): string {
  const text = items.filter((entry) => entry.kind === 'text').map((entry) => entry.message).join('');
  const final = items.filter((entry) => entry.kind === 'result').at(-1)?.message;
  return final && !text.trim().startsWith(final.trim()) ? final : text || final || '';
}
