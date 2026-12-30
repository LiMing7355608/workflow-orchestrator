import type { FocusedReview } from './meeting-delivery.js';
import type { MeetingTurn } from './meetings.js';

export type PublicKind = '组织回执' | '争议回执' | '方案答复' | '本轮回执' | '待裁决' | '主持人答复';
export interface PublicMessage {
  id: string; at: string; kind: 'human'|'agent'|'host'; author: string; text: string;
  round?: number; agentId?: string; model?: string; turnId?: string; publicKind?: PublicKind; delivery?: string; replyTo?: string;
}
export interface ChairExchange {
  id: string; author: string; question: string; at: string; round?: number;
  status: 'queued'|'answering'|'answered'|'interrupted'|'failed'; turnId?: string; reply?: string; finishedAt?: string;
}
const notices = new Set(['本轮未形成有效的主持人计划。已保留评审材料和待办，不能据此正式开工。',
  '主持人已汇集本轮回执。项目计划书介绍范围、使用流程和交付步骤；执行规格另存。',
  '主持人已汇集本轮回执，计划书列出了尚未确认的条件。未决部分不作已批准处理。']);
const delivery = {queued:'已送达 · 等待主持人',answering:'主持人正在答复',answered:'主持人已答复',interrupted:'答复中断，未自动重发',failed:'主持人未能答复，未自动重发'} as const;
type Input = {messages:PublicMessage[]; turns:MeetingTurn[]; focused?:FocusedReview; focusedHistory?:FocusedReview[];
  chairNotices?:PublicMessage[]; chairExchanges?:ChairExchange[]};
/** Public DTO only; GET never replays a call or writes history. Never copy raw CLI text, prompts or hidden events. */
export function publicMeetingChat(room:Input):PublicMessage[] {
  const messages = new Map<string,PublicMessage>();
  for(const message of room.messages) messages.set(message.id, message.kind==='host' && notices.has(message.text)
    ? {...message,publicKind:'本轮回执'} : message);
  const add = (m:PublicMessage) => { if (!messages.has(m.id)) messages.set(m.id,m); };
  for(const notice of room.chairNotices ?? []) add(notice);
  const rounds = [...(room.focusedHistory ?? []), ...(room.focused ? [room.focused] : [])];
  for(const round of rounds) {
    if (rounds.filter(s=>s.number===round.number).length!==1) continue;
    // A reused plan/issue list is not proof of a new host reply; require a unique completed call in that round.
    const emit = (title:string,publicKind:PublicKind,text?:string) => {
      if (!text?.trim() || /<\/?(?:think(?:ing)?|analysis|reasoning|tool_call)\b/i.test(text)) return;
      const candidates=room.turns.filter(t=>t.round===round.number && t.speakerKind==='host' && t.lane==='主持人' && t.title===title && t.status==='completed' && !t.skipped && t.finishedAt);
      if(candidates.length!==1) return;
      const t=candidates[0]!;
      add({id:'chair:'+t.id,at:t.finishedAt!,kind:'host',author:'主持人',model:t.model,agentId:t.agentId,turnId:t.id,round:round.number,publicKind,text});
    };
    if (round.issues?.length && !round.warnings?.some(w=>w.includes('主持未返回争议归并'))) {
      const items=round.issues.slice(0,5).map(issue=>'- '+issue.title);
      emit('归并关键争议','争议回执','本轮归并清单（'+round.issues.length+' 项）：\n\n'+items.join('\n')+(round.issues.length>items.length?'\n\n其余项目见本轮复核记录。':''));
    }
    emit('修订完整开发计划','方案答复',round.plan?.summary);
  }
  for(const x of room.chairExchanges ?? []) {
    const id='ask:'+x.id;
    add({id,at:x.at,kind:'human',author:x.author,text:x.question,round:x.round,delivery:delivery[x.status]});
    const t=room.turns.find(t=>t.id===x.turnId && t.speakerKind==='host' && t.lane==='主持人' && t.title==='答复群聊提问' && t.status==='completed' && !t.skipped);
    if(x.status==='answered' && x.reply && x.finishedAt && t) add({id:'chair:'+t.id,at:x.finishedAt,kind:'host',author:'主持人',text:x.reply,
      round:x.round,model:t.model,agentId:t.agentId,publicKind:'主持人答复',turnId:t.id,replyTo:id});
  }
  return [...messages.values()].sort((a,b)=>a.at.localeCompare(b.at));
}
