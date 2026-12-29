import { adjudicationRecords } from './decision-desk';
import { ChevronDown, History, MessageSquarePlus, Scale } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { submitMeetingAdjudication } from '../../lib/api';
import type { MeetingAdjudication as Batch, MeetingView } from '../../types/operations';
import { Badge } from '../ui/Badge';
import { Button, buttonStyles } from '../ui/Button';
import { Card } from '../ui/Card';
import { MarkdownText } from '../ui/MarkdownDocument';
import { ReadableReply } from '../ui/ReadableReply';
import { Notice, PanelHeading } from '../ui/Workspace';

export function MeetingAdjudication({ room, busy, clarifying, onClarify, onSaved }: {
  room: MeetingView; busy: boolean; clarifying: boolean; onClarify: () => void; onSaved: () => void;
}) {
  const batches = room.adjudications ?? [];
  const pending = batches.slice().reverse().find((batch) => !batch.reply);
  const review = room.reviewRounds?.slice().reverse().find((round) => round.decision?.outcome === 'needs_human');
  const hasProposal = room.reviewRounds?.some((round) => round.proposal);
  if (!pending && !room.needsAdjudication) return hasProposal ? <Button variant="ghost" size="sm" disabled={busy} onClick={onClarify}>
    <MessageSquarePlus aria-hidden="true" className="size-4" />{clarifying ? '主持人正在梳理…' : '请主持人梳理'}
  </Button> : null;
  return <Card className="divide-y divide-line" aria-label="待你确认">
    <div className="studio-panel-padded">
      <PanelHeading title={<span className="flex items-center gap-2"><Scale aria-hidden="true" className="size-4 text-accent" />待你确认</span>}
        detail={pending ? `第 ${pending.round} 轮 · ${pending.questions.length} 项需要你确认` : undefined}
        actions={hasProposal && (!pending || pending.questions.every((question) => !question.recommendation)) &&
          <Button variant="secondary" size="sm" disabled={busy} onClick={onClarify}>
            <MessageSquarePlus aria-hidden="true" className="size-4" />{clarifying ? '主持人正在梳理…' : '请主持人梳理'}
          </Button>} />
    </div>
    {pending ? <DecisionForm key={pending.id} batch={pending} room={room} busy={busy} onSaved={onSaved} /> :
      room.needsAdjudication ? <div className="studio-panel-padded space-y-3">
        <Notice tone="warning">请主持人把上一轮待决事项拆成问题，再逐项裁决。</Notice>
        {review?.decision?.reason && <ReadableReply text={review.decision.reason} previewAt={380} action="查看主持判断" />}
      </div> : null}
  </Card>;
}

export function MeetingDecisionHistory({room}:{room:MeetingView}) {
  const history=(room.adjudications ?? []).filter(batch=>batch.reply).slice().reverse();
  if(!history.length) return null;
  return <details className="meeting-review-notes studio-disclosure" data-decision-history>
    <summary className="cursor-pointer font-semibold"><History aria-hidden="true" className="mr-1 inline size-4 text-accent" />已提交的裁决 · {history.length} 轮</summary>
    <div className="mt-2 space-y-2">
      {history.map((batch) => <details key={batch.id} className="studio-disclosure">
        <summary className="cursor-pointer">
          第 {batch.round} 轮 · {batch.questions.length} 项 · {batch.reply!.actor}
          <time className="ml-2 text-muted" dateTime={batch.reply!.at}>{new Date(batch.reply!.at).toLocaleString('zh-CN')}</time>
        </summary>
        <dl className="mt-2 space-y-3">
          {batch.questions.map((question) => <div key={question.id}>
            <dt className="font-semibold">{question.title}</dt>
            <dd className="mt-1"><MarkdownText text={batch.reply!.answers.find((answer) => answer.questionId === question.id)?.text ?? ''} /></dd>
          </div>)}
        </dl>
      </details>)}
    </div>
  </details>;
}

function DecisionForm({ batch, room, busy, onSaved }: { batch: Batch; room: MeetingView; busy: boolean; onSaved: () => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const unanswered = batch.questions.filter((question) => !answers[question.id]?.trim());
  const remaining = unanswered.length;
  const firstMissing = unanswered[0];

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (remaining || sending || busy) return;
    setSending(true);
    setError('');
    try {
      await submitMeetingAdjudication(room.id, batch.id, batch.questions.map(({ id }) => ({ questionId: id, text: answers[id]!.trim() })));
      onSaved();
    } catch (failure) { setError((failure as Error).message); }
    finally { setSending(false); }
  }

  return <form onSubmit={(event) => void send(event)}>
    <div className="studio-panel-padded">
      <details className="studio-disclosure">
        <summary className="cursor-pointer font-medium">主持判断与裁决背景</summary>
        <div className="mt-2"><ReadableReply text={batch.reason} /></div>
      </details>
    </div>
    <ol className="divide-y divide-line">
      {batch.questions.map((question, index) => {
        const field = 'adjudication-' + question.id;
        const links = adjudicationRecords(room, batch, question);
        const count = links.filter(({ kind }) => kind !== 'context').length;
        const hasMaterial = links.some(({ kind }) => kind === 'material');
        return <li className="decision-question studio-panel-padded" key={question.id}>
          <div className="flex items-start gap-2.5">
            <span className="decision-index" aria-hidden="true">{index + 1}</span>
            <div className="min-w-0 space-y-1.5">
              <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{question.title}</h3>
              <MarkdownText text={question.question} />
              {question.context && <MarkdownText text={question.context} className="decision-context" />}
              {links.length > 0 && <details className="group space-y-2 text-xs text-muted">
                <summary className={buttonStyles({ variant: 'secondary', size: 'sm', className: 'cursor-pointer list-none [&::-webkit-details-marker]:hidden' })}>
                  {count ? `查看依据 · ${count} 项` : '查看议题背景'}
                  <ChevronDown aria-hidden="true" className="size-3 transition-transform group-open:rotate-180" />
                </summary>
                {!hasMaterial && <p>{count ? '暂无补充材料，角色意见不等于已验证事实。' : '仅有原始议题，尚无补充材料。'}</p>}
                <dl className="space-y-2 border-l border-line pl-3">
                  {links.map((link) => <div key={link.key}><dt className="font-medium text-ink">{link.label}</dt>
                    <dd className="mt-0.5 whitespace-pre-line [overflow-wrap:anywhere]">{link.text}</dd></div>)}
                </dl>
              </details>}
              {!links.length && <p className="text-xs text-muted">暂无本题关联依据。</p>}
            </div>
          </div>
          {question.recommendation && <aside className="decision-recommendation" aria-label={question.title + '的推荐回复'}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-accent">推荐回复</span>
              <Button size="sm" variant="secondary" disabled={sending || busy} onClick={() => {
                setAnswers((previous) => ({ ...previous, [question.id]: question.recommendation! }));
                document.getElementById(field)?.focus();
              }}>填入推荐</Button>
            </div>
            <MarkdownText text={question.recommendation} />
          </aside>}
          <label htmlFor={field} className="block min-w-0 space-y-1 text-xs font-medium text-muted">
            <span>你的裁决<span className="sr-only"> · {question.title}</span></span>
            <textarea className="studio-control w-full" id={field} value={answers[question.id] ?? ''} rows={3} required maxLength={1500}
              placeholder="输入或修改回复" disabled={sending || busy}
              onChange={(event) => {
                const text = event.target.value;
                setAnswers((previous) => ({ ...previous, [question.id]: text }));
              }} />
          </label>
        </li>;
      })}
    </ol>
    <footer className="studio-panel-padded space-y-2 border-t border-line">
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge tone={remaining ? 'amber' : 'green'} dot>{remaining ? `还有 ${remaining} 项待填写` : '已填写全部裁决'}</Badge>
        {firstMissing && batch.questions.length > 1 && <Button variant="secondary" size="sm" disabled={sending || busy}
          aria-controls={'adjudication-' + firstMissing.id}
          onClick={() => {
            const input = document.getElementById('adjudication-' + firstMissing.id);
            input?.focus({ preventScroll: true });
            input?.closest('.decision-question')?.scrollIntoView({ block: 'center' });
            input?.scrollIntoView({ block: 'nearest' });
          }}>定位未答题</Button>}
        <Button type="submit" disabled={remaining > 0 || sending || busy}>{sending ? '正在提交…' : '提交裁决'}</Button>
      </div>
    </footer>
  </form>;
}
