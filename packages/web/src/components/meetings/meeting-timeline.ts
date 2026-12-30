import type { ChairReceiptNote } from '../../../../core/src/meeting-reading-visual';
import { checkedReceiptNote } from '../../lib/visual-reading';
import type { AgentInterval, MeetingView, ReasoningReceipt } from '../../types/operations';
import { isMeetingHost, type MeetingSpeaker } from './MeetingFlow';

type TimelineEntry = MeetingView['messages'][number] & {
  speaker: MeetingSpeaker | null;
  chairNote?: ChairReceiptNote;
  replyPreview?: string;
  phase?: MeetingView['messages'][number]['publicKind'] | '提案' | '复核' | '主持判断' | '人工裁决' | '已中断' | '已跳过' | '回复格式' | '接口超时' | '连接中断' | '输出截断' | '接口错误' | '调用失败';
  tone?: 'blue' | 'violet' | 'green' | 'red' | 'amber' | 'neutral';
  stance?: '支持' | '有异议' | '暂不表态';
  requestId?: string;
  attempts?: number;
  agentId?: string;
  agentLogo?: string;
  reasoning?: ReasoningReceipt;
}

export function meetingTimeline(room: MeetingView, turns: AgentInterval[]): TimelineEntry[] {
  const rounds=[room.focused, ...(Array.isArray(room.focusedHistory)?room.focusedHistory:[])];
  const publicMessages=[...new Map([...room.messages,...room.chairFeed??[]].map(m=>[m.id,m])).values()];
  const questions=new Map(publicMessages.filter(m=>m.kind==='human').map(m=>[m.id,m.text]));
  const entries: TimelineEntry[] = publicMessages.map((message) => {
    const speaker = message.kind === 'human' ? null : message.kind === 'host' ? 'host' : `role:${message.author}` as const;
    const matches = turns.filter((turn) => turn.round === message.round && turn.finishedAt && turn.finishedAt <= message.at &&
      (speaker === 'host' ? isMeetingHost(turn) : Boolean(speaker) && !isMeetingHost(turn) && turn.lane === message.author));
    const matchingModel = matches.filter(turn => turn.status === 'completed' && !turn.skipped && (!message.model || turn.model === message.model));
    // A nearby failure, skip or sibling turn is not evidence of a reply's model or effort.
    const call = message.turnId ? matchingModel.find(t=>t.id===message.turnId) : matchingModel.length === 1 ? matchingModel[0] : undefined;
    const identity = new Set(matchingModel.map(turn => turn.agentId)).size === 1 ? matchingModel[0] : undefined;
    const phase = message.kind === 'host' ? message.publicKind ?? '主持判断' : message.kind === 'human' && message.text.startsWith('### 人工裁决\n') ? '人工裁决' : undefined;
    // Exact round, role and original text only. Never attach a neighbouring member’s recommendation.
    const snapshots = message.kind==='agent'&&Number.isSafeInteger(message.round) ? rounds.filter(r=>r&&r.number===message.round) : [];
    const snapshot=snapshots.length===1?snapshots[0]:undefined;
    const receipts = Array.isArray(snapshot?.reviews) ? snapshot.reviews.filter(r=>r?.author===message.author && r?.approach===message.text) : undefined;
    const chairNote = receipts?.length===1 ? checkedReceiptNote(receipts[0]?.note) : undefined;
    return { ...message, speaker, replyPreview:message.replyTo ? questions.get(message.replyTo)?.replace(/\s+/g,' ').slice(0,80) : undefined, ...(chairNote ? {chairNote} : {}), model: message.model ?? call?.model, reasoning: call?.reasoning, agentId: message.agentId ?? call?.agentId ?? identity?.agentId, agentLogo: call?.agentLogo ?? identity?.agentLogo,
      phase, tone: message.kind === 'host' ? 'violet' : phase === '人工裁决' ? 'green' : undefined, attempts: call?.attempts };
  });
  for (const round of room.reviewRounds ?? []) {
    const proposal = round.proposal;
    const call = proposal && turns.find((turn) => turn.round === round.number && turn.title === '拟定待复核提案' && turn.status === 'completed' && turn.finishedAt);
    if (call?.finishedAt && proposal) entries.push({ id: proposal.id, at: call.finishedAt, kind: 'host', author: '主持人', speaker: 'host',
      text: proposal.text, round: round.number, model: call.model, agentId: call.agentId, agentLogo: call.agentLogo, reasoning: call.reasoning, phase: '提案', attempts: call.attempts });
    for (const vote of round.votes) {
      const review = turns.find((turn) => turn.round === round.number && turn.lane === vote.role && turn.title.startsWith('复核 · ') && turn.status === 'completed' && turn.finishedAt);
      if (!review?.finishedAt) continue;
      const label = ({ support: '支持', object: '有异议', abstain: '暂不表态' } as const)[vote.stance];
      entries.push({ id: review.id, at: review.finishedAt, kind: 'agent', author: vote.role, speaker: `role:${vote.role}`,
        text: vote.reasoning, round: round.number, model: review.model, agentId: review.agentId, agentLogo: review.agentLogo, reasoning: review.reasoning,
        phase: '复核', stance: label, attempts: review.attempts });
    }
  }
  for (const turn of turns) {
    if (!turn.finishedAt || !['failed', 'interrupted'].includes(turn.status)) continue;
    const host = isMeetingHost(turn);
    const name = turn.lane ?? turn.agentLabel;
    const kind = turn.diagnostic?.kind ?? (/会议阶段的结果格式|会议结果的格式/.test(turn.error ?? '') ? 'format' :
      /模型接口超时/.test(turn.error ?? '') ? 'timeout' : undefined);
    const labels = { format: '回复格式', timeout: '接口超时', connection: '连接中断', truncated: '输出截断', http: '接口错误', response: '接口错误' } as const;
    const interrupted = turn.status === 'interrupted';
    entries.push({ id: turn.id, at: turn.finishedAt, kind: host ? 'host' : 'agent', author: name, speaker: host ? 'host' : `role:${name}`,
      text: turn.error ?? turn.title, round: turn.round, model: turn.model, agentId: turn.agentId, agentLogo: turn.agentLogo, reasoning: turn.reasoning,
      phase: turn.skipped ? '已跳过' : interrupted ? '已中断' : kind ? labels[kind] : '调用失败',
      tone: turn.skipped || interrupted ? 'neutral' : kind === 'format' || kind === 'timeout' || kind === 'truncated' ? 'amber' : 'red',
      requestId: turn.diagnostic?.requestId, attempts: turn.attempts });
  }
  return [...new Map(entries.map(entry=>[entry.id,entry])).values()].sort((left, right) => left.at.localeCompare(right.at));
}
