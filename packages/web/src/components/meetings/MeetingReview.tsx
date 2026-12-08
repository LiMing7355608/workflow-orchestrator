import { Check, ChevronDown, CircleHelp, Clock3, FileText, MessageSquare, Scale, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MeetingBudget, MeetingReviewRound, MeetingView } from '../../types/operations';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { MarkdownText } from '../ui/MarkdownDocument';
import { ReadableReply } from '../ui/ReadableReply';

const phases = [
  { id: 'opinions', title: '独立发言', Icon: MessageSquare },
  { id: 'proposal', title: '主持人提案', Icon: FileText },
  { id: 'review', title: '独立复核', Icon: ShieldCheck },
  { id: 'decided', title: '收敛判定', Icon: Scale },
] as const;

const decisionLabels = {
  converged: '达到共识条件', continue: '进入下一轮', needs_human: '待人工决定', unresolved: '有待决事项',
} as const;
const votes = {
  support: { label: '支持', tone: 'green' },
  object: { label: '异议', tone: 'red' },
  abstain: { label: '暂不表态', tone: 'neutral' },
} as const;
const reasonStyle = 'whitespace-pre-wrap break-words text-xs leading-relaxed text-muted';

export function MeetingReview({ room, onIntervene }: { room: MeetingView; onIntervene: () => void }) {
  const [selected, setSelected] = useState('');
  const all = room.reviewRounds ?? [];
  const latest = all.at(-1);
  const round = all.find((item) => String(item.number) === selected) ?? latest;
  const previous = round && all.filter((item) => item.number < round.number && item.proposal).at(-1);
  const current = round === latest;
  const running = current && room.status === 'running';
  const phaseIndex = round?.phase === 'moderating' ? phases.length - 1 : phases.findIndex((phase) => phase.id === round?.phase);
  const decision = round?.decision;
  const budget = room.roundControl === 'host' ? room.discussionBudget : undefined;
  const notice = current && room.status === 'paused' ? budget?.stopReason ?? (decision?.outcome === 'needs_human' ? decision.reason : undefined) : undefined;
  const updated = Boolean(round && (round.revision !== room.revision ||
    round.humanNoteId !== room.messages.filter((entry) => entry.kind === 'human').at(-1)?.id));
  if (!latest && room.report) return null;

  return <Card className="overflow-hidden" aria-label="提案与复核">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Scale className="size-4 text-accent" />提案与复核</h2>
      <div className="flex flex-wrap items-center gap-2">
        {all.length > 1 && <select className="studio-control studio-control-small"
          aria-label="查看复核轮次" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">最新一轮</option>
          {all.map((item) => <option key={item.number} value={item.number}>第 {item.number} 轮</option>)}
        </select>}
        {decision && <Badge tone={updated || decision.outcome === 'needs_human' || decision.outcome === 'unresolved' ? 'amber' :
          decision.outcome === 'converged' ? 'green' : 'blue'} dot>
          {updated && current ? '收到新约束，待重审' : decisionLabels[decision.outcome]}
        </Badge>}
      </div>
    </header>
    <ol className="grid grid-cols-2 gap-px bg-line sm:grid-cols-4" aria-label="会议复核阶段">
      {phases.map(({ title, Icon, id }, index) => {
        const completed = phaseIndex > index || Boolean(decision);
        const active = phaseIndex === index && running && !decision;
        const Glyph = completed ? Check : Icon;
        return <li key={id} data-phase={id} data-step={completed ? 'done' : active ? 'active' : 'pending'}
          aria-current={active ? 'step' : undefined}
          className={active ? 'flex items-center gap-1.5 bg-accent-soft px-3 py-2.5 text-xs font-semibold text-accent' :
            'flex items-center gap-1.5 bg-subtle px-3 py-2.5 text-xs text-muted'}>
          <Glyph className={completed ? 'size-3.5 text-success' : 'size-3.5'} aria-hidden="true" />{title}
        </li>;
      })}
    </ol>
    {budget && <BudgetUsage budget={budget} />}
    {round && <div className="space-y-3 p-4">
      {(decision || notice) && <div className={notice ? 'space-y-2 rounded-studio border border-warning/20 bg-warning-soft p-3' :
        'space-y-2 rounded-studio border border-line bg-subtle p-3'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-ink">
            {notice ? <CircleHelp className="size-3.5 text-warning" /> : <Scale className="size-3.5 text-accent" />}
            {notice ? '讨论已暂停' : decision?.moderation ? '主持判断' : '本轮判定'}
          </h3>
          {notice && <Button variant="secondary" size="sm" onClick={onIntervene}>{room.needsAdjudication ? '打开人工裁决' : '补充决策'}</Button>}
        </div>
        <ReadableReply text={notice ?? decision?.reason ?? ''} previewAt={380} action="展开本轮判断" />
        {decision?.nextFocus && <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink">
          <strong className="mr-2 font-medium text-accent">下轮重点</strong>{decision.nextFocus}
        </p>}
        {decision?.moderation && !(notice ?? decision.reason).includes(decision.moderation.reason) &&
          <details className={reasonStyle}><summary className="cursor-pointer">主持模型的建议</summary>
            <ReadableReply text={decision.moderation.reason} previewAt={380} />
          </details>}
      </div>}
      {round.proposal && previous?.proposal && <details className="studio-disclosure">
        <summary className="cursor-pointer font-semibold text-accent">比较第 {previous.number} 轮与第 {round.number} 轮方案</summary>
        <div className="review-columns mt-2">
          {[previous, round].map((item) => <section key={item.number} className="min-w-0 rounded-lg border border-line bg-surface p-2.5">
            <h3 className="mb-2 text-xs font-semibold text-ink">第 {item.number} 轮 · {item.decision ? item.decision.support + ' 票支持' : '复核待完成'}</h3>
            <div className="max-h-72 overflow-auto overscroll-contain" tabIndex={0}><MarkdownText text={item.proposal!.text} /></div>
          </section>)}
        </div>
      </details>}
      {round.proposal && <div className="review-columns">
        <article className="min-w-0 rounded-studio border border-line bg-subtle/45 p-3">
          <h3 className="text-xs font-semibold text-ink">第 {round.number} 轮提案</h3>
          <div className="mt-2"><ReadableReply text={round.proposal.text} action="阅读本轮提案" /></div>
          {round.proposal.question && <p className="mt-2 text-xs text-warning">{round.proposal.question}</p>}
          {round.evidence.length > 0 && <details className="mt-3 border-t border-line pt-2">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-accent">
              查看本轮材料 <span className="text-muted">{round.evidence.length}</span><ChevronDown className="ml-auto size-3.5" />
            </summary>
            <ul className="mt-2 max-h-56 divide-y divide-line overflow-auto overscroll-contain">
              {round.evidence.map((item) => <li key={item.id} className="py-2">
                <p className="break-words text-[11px] font-medium text-ink">{item.label}
                  {round.proposal?.evidenceIds.includes(item.id) && <span className="ml-2 font-normal text-accent">提案引用</span>}
                </p>
                <p className={reasonStyle}>{item.excerpt}</p>
              </li>)}
            </ul>
          </details>}
        </article>
        <ReviewVotes round={round} />
      </div>}
      {decision && (decision.objections.length > 0 || decision.gaps.length > 0 || decision.missing.length > 0) &&
        <details className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2.5" open>
          <summary className="cursor-pointer text-xs font-semibold text-amber-950">阻断异议与证据缺口</summary>
          <ul className="mt-2 max-h-52 space-y-1 overflow-auto overscroll-contain text-xs leading-relaxed text-amber-950">
            {decision.objections.map((item) => <li key={item.id} className="break-words"><strong>{item.role}</strong> · {item.text}</li>)}
            {decision.gaps.map((gap) => <li key={gap} className="break-words">{gap}</li>)}
            {decision.missing.length > 0 && <li>发言或复核缺席 · {decision.missing.join('、')}</li>}
          </ul>
        </details>}
    </div>}
  </Card>;
}

function BudgetUsage({ budget }: { budget: MeetingBudget }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (budget.finishedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [budget.startedAt, budget.finishedAt]);
  const seconds = Math.max(0, Math.floor(((budget.finishedAt ? Date.parse(budget.finishedAt) : now) - Date.parse(budget.startedAt)) / 1000));
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-xs tabular-nums text-muted">
    <span className="flex items-center gap-1.5 font-medium text-ink"><Clock3 className="size-3.5 text-accent" />讨论预算</span>
    <span>{budget.calls} / {budget.maxCalls} 次调用</span>
    <span>{Math.floor(seconds / 60)} 分 {seconds % 60} 秒 / {budget.maxMinutes} 分钟</span>
  </div>;
}

function ReviewVotes({ round }: { round: MeetingReviewRound }) {
  const decision = round.decision;
  const ledger = new Map(round.evidence.map((entry) => [entry.id, entry.label]));
  return <div className="min-w-0 rounded-studio border border-line p-3" aria-label="角色复核结果">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xs font-semibold text-ink">角色复核</h3>
      {decision ? <span className="text-xs tabular-nums text-muted">{decision.support} 票支持 · 门槛 {decision.required} 票</span> :
        <span className="text-xs tabular-nums text-muted">{round.votes.length} / {round.members.length} 已复核</span>}
    </div>
    <div className="mt-1 divide-y divide-line">
      {round.members.map((role) => {
        const vote = round.votes.find((item) => item.role === role && item.proposalId === round.proposal?.id);
        if (!vote) return <div key={role} className="flex items-center justify-between gap-2 py-2 text-xs text-muted">
          <span>{role}</span><span>{decision ? '缺席' : '待复核'}</span>
        </div>;
        const style = votes[vote.stance];
        return <details key={role} className="py-2 text-xs">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
            <span className="break-words font-medium text-ink">{role}</span>
            <span className="flex shrink-0 items-center gap-1"><Badge tone={style.tone}>{style.label}</Badge><ChevronDown className="size-3.5 text-muted" /></span>
          </summary>
          <div className="mt-1.5"><ReadableReply text={vote.reasoning} previewAt={500} /></div>
          {vote.evidenceIds.length > 0 && <p className="mt-1 break-words text-[11px] text-muted">
            引用 · {vote.evidenceIds.map((id) => ledger.get(id) ?? '待核对的材料').join('、')}
          </p>}
        </details>;
      })}
    </div>
  </div>;
}
