import type { ConversationEntry, WorkflowEvent } from '../types/workflow';

type Row = {kind:'chat'; entry:ConversationEntry} | {kind:'activity'; event:WorkflowEvent};
const record = (row:Row) => row.kind === 'chat' ? row.entry : row.event;
const publicKinds = new Set(['text','result','summary','tool','status','error']);

/** One timeline, not a tail of output pasted after all the messages. A chat
 * turn is a stream boundary even on legacy runs with no call IDs. */
export function pmTimeline(conversation:readonly ConversationEntry[], events:readonly WorkflowEvent[]):Row[] {
  const rows:Row[] = conversation.map(entry=>({kind:'chat',entry}));
  const seen = new Set<string>();
  for(const event of events) {
    if(seen.has(event.id)) continue;
    seen.add(event.id);
    if(event.supervisorReceipt || (!event.nodeId && event.type==='agent' && publicKinds.has(event.kind ?? '')))
      rows.push({kind:'activity',event});
  }
  const hasJournalOrder=rows.some(r=>record(r).journalOrder!==undefined && record(r).journalOrder!>=0);
  const tieOrder = (row:Row) => record(row).journalOrder ??
    // SSE-only rows follow the snapshot. A legacy projection has no exact
    // cross-stream tie order: place input before activity and the reply last.
    (hasJournalOrder ? Number.MAX_SAFE_INTEGER : row.kind === 'activity' ? 0 : row.entry.role === 'orchestrator' ? 1 : -1);
  rows.sort((a,b)=>Date.parse(record(a).at)-Date.parse(record(b).at) || tieOrder(a)-tieOrder(b));
  const result:Row[]=[];
  for (const row of rows) {
    const last=result.at(-1);
    if(row.kind==='activity' && last?.kind==='activity') {
      const a=last.event,b=row.event;
      if(a.agent===b.agent && a.callId===b.callId && a.kind==='text') {
        if(b.kind==='text') {
          result[result.length-1]={kind:'activity',event:{...a,message:a.message+b.message}};
          continue;
        }
        if(b.kind==='result' && a.message.trim()===b.message.trim()) {
          result[result.length-1]=row;
          continue;
        }
      }
    }
    result.push(row);
  }
  return result;
}
