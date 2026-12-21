import type { ConversationEntry, WorkflowEvent } from '../types/workflow';
import {customerReply,readableCopy} from './customer-reply';
import { publicOutput } from './live-run-output';

export type PmRow = {kind:'chat'; entry:ConversationEntry} | {kind:'activity'; event:WorkflowEvent; publicText?:string};
const record = (row:PmRow) => row.kind === 'chat' ? row.entry : row.event;
export const rowKey=(row:PmRow)=>row.kind+':'+record(row).id;
const publicKinds = new Set(['text','result','summary','tool','status','error','usage']);
export const safeReplyText=(text:string)=>readableCopy(customerReply(text),id=>id);

/** A replay of the SAME journal ID is one physical record. Distinct journal IDs
 * survive even when chunks, final answers or tool receipts are byte-identical. */
export function pmTimeline(conversation:readonly ConversationEntry[], events:readonly WorkflowEvent[]):PmRow[] {
  const rows:PmRow[] = conversation.map(entry=>({kind:'chat',entry}));
  const seen = new Set<string>();
  for(const event of events) {
    if(seen.has(event.id)) continue;
    seen.add(event.id);
    if(event.supervisorReceipt || (!event.nodeId && event.type==='agent' && publicKinds.has(event.kind ?? '')))
      rows.push({kind:'activity',event});
  }
  const hasJournalOrder=rows.some(r=>record(r).journalOrder!==undefined && record(r).journalOrder!>=0);
  const tieOrder = (row:PmRow) => record(row).journalOrder ??
    (hasJournalOrder ? Number.MAX_SAFE_INTEGER : row.kind === 'activity' ? 0 : row.entry.role === 'orchestrator' ? 1 : -1);
  rows.sort((a,b)=>Date.parse(record(a).at)-Date.parse(record(b).at) || tieOrder(a)-tieOrder(b));

  // Keep a safety-only view of split legacy provider envelopes. Rows and journal
  // data are never spliced/replaced: independent complete replies stay separate.
  const calls=new Map<string,ActivityRow[]>();
  let anonymous:ActivityRow[]=[];
  const flush=()=>{protectFragments(anonymous);anonymous=[];};
  for(const row of rows){
    if(row.kind!=='activity'||row.event.kind!=='text'){flush();continue;}
    if(row.event.callId){
      flush();
      const key=JSON.stringify([row.event.agent,row.event.callId]);
      const list=calls.get(key)??[];list.push(row);calls.set(key,list);
    }else{
      if(anonymous.at(-1)?.event.agent!==row.event.agent)flush();
      anonymous.push(row);
    }
  }
  flush();for(const block of calls.values())protectFragments(block);
  return rows;
}

type ActivityRow=Extract<PmRow,{kind:'activity'}>;
function protectFragments(block:ActivityRow[]){
  if(block.length<2)return;
  // Remove only the private ranges, not neighboring repeated public messages.
  const joined=block.map(r=>r.event.message).join('');
  const hidden=Array.from(joined.matchAll(/<(think|thinking|analysis|reasoning)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/gi),
    match=>[match.index!,match.index!+match[0].length] as const);
  let pos=0,span=0;
  const parts=block.map(row=>{
    const raw=row.event.message,start=pos;pos+=raw.length;
    let cursor=0,text='';
    for(;span<hidden.length && hidden[span]![0]<pos;span++){
      const [from,to]=hidden[span]!;
      text+=raw.slice(cursor,Math.max(0,from-start));cursor=Math.min(raw.length,to-start);
      if(to>pos)break;
    }
    text+=raw.slice(cursor);
    if(text!==raw)row.publicText=text||'此记录无可展示的公开正文。';
    return text;
  });
  // Structural framing (not provider interpretation) identifies one streamed
  // message's end. Project the completed public schema once; never emit raw
  // mid-string fragments that might contain hidden fields or tool arguments.
  for(let i=0;i<parts.length;i++){
    if(!customerReply(parts[i]!).incomplete)continue;
    let depth=0,quoted=false,escaped=false,started=false,ended=false;
    let end=i;
    for(;end<parts.length;end++){
      for(const c of parts[end]!){
        if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
        if(c==='"'&&started)quoted=true;
        if(c==='{'||c==='['){depth++;started=true;}
        if(started&&(c==='}'||c===']') && --depth<=0){ended=true;break;}
      }
      if(ended)break;
    }
    end=Math.min(end,parts.length-1);
    for(let j=i;j<=end;j++)block[j]!.publicText='结构化输出片段（仅展示可还原的公开正文）';
    const visible=safeReplyText(parts.slice(i,end+1).join(''));
    if(visible)block[end]!.publicText=visible;
    i=end;
  }
}

export interface PmGroup {kind:'tools'|'repeat'|'single';rows:PmRow[]}
export interface PmTurn {key:string;groups:PmGroup[];count:number}
const isTool=(r:PmRow)=>r.kind==='activity' && r.event.kind==='tool';
function equivalent(a:PmRow,b:PmRow){
  if(a.kind==='chat'&&b.kind==='chat')return a.entry.role===b.entry.role && ['orchestrator','agent'].includes(a.entry.role) && a.entry.text===b.entry.text;
  if(a.kind==='activity'&&b.kind==='activity')return publicOutput(a.event)&&a.event.kind===b.event.kind&&a.event.agent===b.event.agent&&
    a.event.message===b.event.message && a.publicText===b.publicText;
  return false;
}
/** Group only contiguous records. Do not gather similar records across an
 * intervening receipt or user message: expanding must restore exact journal order. */
export function pmTurns(rows:readonly PmRow[]):PmTurn[]{
  const turns:PmTurn[]=[];
  for(const row of rows){
    let turn=turns.at(-1);
    if(!turn || row.kind==='chat'&&row.entry.role==='user'){
      turn={key:rowKey(row),count:0,groups:[]};turns.push(turn);
    }
    turn.count++;
    const last=turn.groups.at(-1);
    if(last && isTool(row) && last.kind==='tools') last.rows.push(row);
    else if(last && equivalent(last.rows[0]!,row)){last.kind='repeat';last.rows.push(row);}
    else turn.groups.push({kind:isTool(row)?'tools':'single',rows:[row]});
  }
  return turns;
}
