import type { MeetingAdjudication, MeetingView } from '../../types/operations';

type Source = { label: string; text: string };
type Question = { title: string; detail?: string; sources: Source[] };
export function decisionDesk(room: Pick<MeetingView, 'focused'|'reviewRounds'|'adjudications'|'needsAdjudication'|'reportStale'|'reportOutcome'|'revision'|'messages'|'status'>) {
  const focus = room.focused, round = room.reviewRounds?.at(-1);
  const pending = (room.adjudications ?? []).filter(batch => !batch.reply);
  const stale = Boolean(room.reportStale || (!focus && round && (round.revision !== room.revision ||
    round.humanNoteId !== room.messages.filter(m => m.kind === 'human').at(-1)?.id)));
  const open: Question[] = [], confirmed: string[] = [];
  if (focus) {
    for (const issue of focus.issues ?? []) {
      const check = focus.checks.find(item => item.issueId === issue.id);
      const explicitlyOpen = focus.openIssueIds?.includes(issue.id);
      if (!explicitlyOpen && check?.verdict === 'addressed') { confirmed.push(issue.title); continue; }
      open.push({ title: issue.title, detail: issue.question, sources: [
        ...issue.sources.map(item => ({label:item.author + ' · 核对标准', text:item.criterion})),
        ...focus.evidence.filter(e=>issue.sources.some(s=>'evidenceIds' in s && Array.isArray(s.evidenceIds) && s.evidenceIds.includes(e.id)))
          .map(e=>({label:e.label,text:e.excerpt})),
        ...(check ? [{label:check.by + ' · 复验', text:check.explanation}] : []),
      ] });
    }
  } else if (round) {
    const votes = round.votes.filter(vote => vote.proposalId === round.proposal?.id);
    for (const objection of round.decision?.objections ?? []) {
      const vote = votes.find(item => item.role === objection.role);
      open.push({title:objection.text, sources:(vote?.evidenceIds ?? []).flatMap(id =>
        round.evidence.filter(item=>item.id===id).map(item=>({label:item.label,text:item.excerpt})))});
    }
    if (!round.decision) for (const vote of votes.filter(item=>item.stance === 'object')) {
      for (const text of vote.blockers.length ? vote.blockers : [vote.reasoning]) {
        if (text) open.push({title:text,sources:round.evidence.filter(item=>vote.evidenceIds.includes(item.id))
          .map(item=>({label:item.label,text:item.excerpt}))});
      }
    }
    for (const gap of round.decision?.gaps ?? []) open.push({title:gap,sources:[]});
    for (const member of round.decision?.missing ?? []) open.push({title:member + ' 尚未完成复核',sources:[]});
  }
  const adjudicate = Boolean(pending.length || room.needsAdjudication);
  const outcome = focus ? focus.outcome : round ? round.decision?.outcome : room.reportOutcome;
  const agreed = !stale && !adjudicate && !open.length && outcome === 'converged';
  const next = adjudicate ? pending.flatMap(batch=>batch.questions.map(q=>q.question)).filter(Boolean)[0] ??
    '请主持人整理需要人工裁决的问题。' : stale ? '先复核最新要求，再使用原方案。' :
    agreed ? '核对已确认的交付范围，再决定是否交接。' :
    (!focus && (round?.decision?.nextFocus || round?.decision?.moderation?.nextFocus)) ||
    (open.length ? '核对首项争议的依据，再决定是否修订方案。' : '等待正式复核记录；尚无争议记录不代表已经达成共识。');
  return {open,confirmed,adjudicate,agreed,stale,next,round:focus?.number ?? round?.number,
    review: Boolean(focus || round), pendingCount:pending.reduce((n,b)=>n+b.questions.length,0)};
}
/** The focused workflow and the legacy vote workflow both number rounds from 1.
 * Never look up a citation in a different workflow/round just because its ID matches. */
export function adjudicationEvidence(room: Pick<MeetingView,'focused'|'focusedHistory'|'reviewRounds'>, batch: MeetingAdjudication) {
  const fromFocused = batch.questions.some(question=>'sourceIds' in question);
  return fromFocused ? [room.focused,...(room.focusedHistory ?? [])].find(r=>r?.number===batch.round)?.evidence ?? [] :
    room.reviewRounds?.find(r=>r.number===batch.round)?.evidence ?? [];
}