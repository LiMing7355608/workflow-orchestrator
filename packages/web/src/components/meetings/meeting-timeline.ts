import type { AgentInterval, MeetingView, ReasoningReceipt } from '../../types/operations';
import { isMeetingHost, type MeetingSpeaker } from './MeetingFlow';

type TimelineEntry = MeetingView['messages'][number] & {
  speaker: MeetingSpeaker | null;
  phase?: '提案' | '复核' | '已中断' | '调用失败';
  reasoning?: ReasoningReceipt;
}

export function meetingTimeline(room: MeetingView, turns: AgentInterval[]): TimelineEntry[] {
  const entries: TimelineEntry[] = room.messages.map((message) => {
    const speaker = message.kind === 'human' ? null : message.kind === 'host' ? 'host' : `role:${message.author}` as const;
    const call = turns.find((turn) => turn.round === message.round && turn.finishedAt && turn.finishedAt <= message.at &&
      (speaker === 'host' ? isMeetingHost(turn) : Boolean(speaker) && !isMeetingHost(turn) && turn.lane === message.author));
    return { ...message, speaker, model: message.model ?? call?.model, reasoning: call?.reasoning };
  });
  for (const round of room.reviewRounds ?? []) {
    const proposal = round.proposal;
    const call = proposal && turns.find((turn) => turn.round === round.number && turn.title === '拟定待复核提案' && turn.status === 'completed' && turn.finishedAt);
    if (call?.finishedAt && proposal) entries.push({ id: proposal.id, at: call.finishedAt, kind: 'host', author: '主持人', speaker: 'host',
      text: proposal.text, round: round.number, model: call.model, reasoning: call.reasoning, phase: '提案' });
    for (const vote of round.votes) {
      const review = turns.find((turn) => turn.round === round.number && turn.lane === vote.role && turn.title.startsWith('复核 · ') && turn.status === 'completed' && turn.finishedAt);
      if (!review?.finishedAt) continue;
      const label = { support: '支持', object: '有异议', abstain: '暂不表态' }[vote.stance];
      entries.push({ id: review.id, at: review.finishedAt, kind: 'agent', author: vote.role, speaker: `role:${vote.role}`,
        text: `**${label}** · ${vote.reasoning}`, round: round.number, model: review.model, reasoning: review.reasoning, phase: '复核' });
    }
  }
  for (const turn of turns) {
    if (!turn.finishedAt || !['failed', 'interrupted'].includes(turn.status)) continue;
    const host = isMeetingHost(turn);
    const name = turn.lane ?? turn.agentLabel;
    entries.push({ id: turn.id, at: turn.finishedAt, kind: host ? 'host' : 'agent', author: name, speaker: host ? 'host' : `role:${name}`,
      text: turn.error ?? turn.title, round: turn.round, model: turn.model, reasoning: turn.reasoning, phase: turn.status === 'failed' ? '调用失败' : '已中断' });
  }
  return entries.sort((left, right) => left.at.localeCompare(right.at));
}
