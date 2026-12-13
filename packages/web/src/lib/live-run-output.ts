import type { WorkflowEvent } from '../types/workflow';

export const publicOutput = (e: WorkflowEvent) => e.kind === 'text' || e.kind === 'summary' || e.kind === 'result';
export function safeLiveEvent(e:WorkflowEvent | undefined): WorkflowEvent | undefined {
  if(!e || typeof e.id!=='string' || !e.id || typeof e.at!=='string' || typeof e.message!=='string') return;
  if(e.kind && !['text','summary','result','tool','status','error','usage','session'].includes(e.kind)) return;
  // Older histories may contain raw tool arguments in message, never use that body.
  return e.kind==='tool' ? {...e,toolName:e.toolName && /^[\p{L}\p{N}_./:-]{1,120}$/u.test(e.toolName)?e.toolName:undefined,message:'工具调用'} : e;
}
export function mergeRunEvents(snapshot:readonly WorkflowEvent[], replay:readonly WorkflowEvent[]) {
  const rows=new Map<string,WorkflowEvent>();
  for(const source of [snapshot,replay]) for(const record of source){
    const event=safeLiveEvent(record);if(event && !rows.has(event.id))rows.set(event.id,event);
  }
  const active=new Map<string,WorkflowEvent|null>();
  return [...rows.values()].sort((a,b)=>a.at<b.at?-1:a.at>b.at?1:0).map(row=>{
    if(row.kind!=='tool'||!row.toolCallId||!row.toolPhase)return row;
    const key=JSON.stringify([row.nodeId??null,row.agent??null,row.callId??null,row.toolCallId]);
    if(row.toolPhase==='tool_started'){active.set(key,active.has(key)?null:row);return row;}
    const start=active.get(key);active.delete(key);
    const duration=start?Date.parse(row.at)-Date.parse(start.at):NaN;
    return Number.isFinite(duration)&&duration>=0 ? {...row,toolElapsedMs:duration,toolName:row.toolName??start?.toolName} : row;
  });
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
