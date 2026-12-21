import type { WorkflowEvent } from '../types/workflow';
import { safeToolCallId, safeToolName, sanitizeToolEvidence } from '../../../core/src/tool-evidence';

export const publicOutput = (e: WorkflowEvent) => e.kind === 'text' || e.kind === 'summary' || e.kind === 'result';
export function safeLiveEvent(e:WorkflowEvent | undefined): WorkflowEvent | undefined {
  if(!e || typeof e.id!=='string' || !e.id || typeof e.at!=='string' || typeof e.message!=='string') return;
  if(e.kind && !['text','summary','result','tool','status','error','usage'].includes(e.kind)) return;
  // Older histories may contain raw tool arguments in message, never use that body.
  if (e.kind !== 'tool') return e;
  return {
    id: e.id, at: e.at, type: e.type, kind: 'tool', message: '工具调用',
    journalOrder: e.journalOrder, agent: e.agent, nodeId: e.nodeId, callId: e.callId, toolCallId: safeToolCallId(e.toolCallId), toolPhase: e.toolPhase,
    toolName: safeToolName(e.toolName), toolEvidence: sanitizeToolEvidence(e.toolName, e.toolPhase, e.toolEvidence),
  };
}
export function mergeRunEvents(snapshot:readonly WorkflowEvent[], replay:readonly WorkflowEvent[]) {
  const rows=new Map<string,WorkflowEvent>();
  for(const source of [snapshot,replay]) for(const record of source){
    const event=safeLiveEvent(record);if(event && !rows.has(event.id))rows.set(event.id,event);
  }
  // IDs are reusable across calls. If either boundary is missing, duplicated,
  // reversed, or attributed to another actor, leave the records independent.
  type Pair = { start?: WorkflowEvent; end?: WorkflowEvent; ambiguous?: boolean };
  const pairs = new Map<string, Pair>();
  const ordered = [...rows.values()].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0);
  for (const row of ordered) {
    if (row.kind !== 'tool' || !row.toolCallId || !row.callId || !row.agent || !row.toolPhase) continue;
    const key = JSON.stringify([row.nodeId, row.agent, row.callId, row.toolCallId]);
    const pair = pairs.get(key) ?? {};
    if (row.toolPhase === 'tool_started') {
      if (pair.start || pair.end) pair.ambiguous = true;
      pair.start = row;
    } else if (row.toolPhase === 'tool_completed' || row.toolPhase === 'tool_failed') {
      if (pair.end) pair.ambiguous = true;
      pair.end = row;
    }
    pairs.set(key, pair);
  }
  for (const { start, end, ambiguous } of pairs.values()) {
    if (!start || !end || ambiguous ||
        (start.toolName && end.toolName && end.toolName !== 'tool' && start.toolName !== end.toolName) ||
        (start.toolEvidence && end.toolEvidence && start.toolEvidence.source !== end.toolEvidence.source)) continue;
    const interval = Date.parse(end.at) - Date.parse(start.at);
    if (!Number.isFinite(interval) || interval < 0) continue;
    // safeLiveEvent created a fresh tool object; never mutate the caller's history.
    end.toolElapsedMs = interval;
    if (start.toolName) end.toolStart = { toolName: start.toolName, toolEvidence: start.toolEvidence };
  }
  return ordered;
}
/** The buffered rows were observed before this live reset, even with identical timestamps. */
export function discardPriorNodeOutput(rows: readonly WorkflowEvent[], nodeId: string) {
  return rows.filter(row => row.nodeId !== nodeId || !row.kind);
}
export function visibleRunEvents(
  snapshot: readonly WorkflowEvent[], overlay: readonly WorkflowEvent[], staleSnapshot: boolean,
  borders: ReadonlyMap<string, string>,
) {
  // A snapshot containing the exact reset marker has already been projected
  // from the journal. Otherwise it predates the reset for that node.
  const ids = new Set(snapshot.filter(row => row.lifecycle === 'node.reset').map(row => row.id));
  const current = staleSnapshot ? [] : snapshot.filter(row =>
    !row.kind || !row.nodeId || !borders.has(row.nodeId) || ids.has(borders.get(row.nodeId)!),
  );
  return mergeRunEvents(current, overlay);
}
export function outputTimes(events:readonly WorkflowEvent[]){
  const rows=events.filter(e=>e.kind && e.kind!=='thinking');
  return {first:rows.find(publicOutput)?.at,last:rows.at(-1)?.at};
}
