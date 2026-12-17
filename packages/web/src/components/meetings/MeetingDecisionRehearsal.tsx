import { ArrowUpRight, ClipboardCheck } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchMeetingTrace, type MeetingTrace } from '../../lib/meeting-trace';
import { useApiResource } from '../../lib/use-api';
import type { MeetingView } from '../../types/operations';
import { Badge } from '../ui/Badge';
import { Button, buttonStyles } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';

export function confirmedDecisionRehearsal(room: MeetingView) {
  const review = room.focused;
  if (room.status !== 'complete' || room.runHandoff !== 'confirmed' || !room.report || room.reportStale || room.needsAdjudication ||
    review?.phase !== 'delivered' || review.outcome !== 'converged' || !review.plan) return undefined;
  const open = new Set(review.openIssueIds ?? []);
  const tasks = review.plan.tasks.filter((task) => task.state === 'ready' && task.acceptance.length > 0);
  const evidence = new Map(review.evidence.map((source) => [source.id, source]));
  const cases = tasks.flatMap((task) => {
    const issues = (review.issues ?? []).filter((issue) => task.issueIds.includes(issue.id) && !open.has(issue.id) &&
      review.checks.some((check) => check.issueId === issue.id && check.verdict === 'addressed' && check.taskIds.includes(task.id)));
    const ids = new Set(issues.flatMap((issue) => issue.sources.flatMap((source) => source.evidenceIds ?? [])));
    const sources = [...ids].flatMap((id) => {
      const item = evidence.get(id);
      return item?.excerpt ? [item] : [];
    });
    return task.acceptance.map((criterion, index) => ({ key: task.id + ':' + index, task, criterion, issues, sources }));
  });
  if (!cases.length) return undefined;
  return { round: review.number, cases, defaultCase: cases.find((item) => item.issues.length > 0) ?? cases[0]! };
}

type Rehearsal = NonNullable<ReturnType<typeof confirmedDecisionRehearsal>>;
type RehearsalCase = Rehearsal['cases'][number];

export function decisionRehearsalLink(room: MeetingView, round: number, item: RehearsalCase, trace: MeetingTrace | null) {
  const runId = room.decisionRunId ?? room.linkedRunId;
  if (!runId || trace?.runId !== runId || trace.unavailable || trace.mode !== 'formal') return undefined;
  const source = trace.meetings.find((meeting) => meeting?.meetingId === room.id && meeting.round === round && meeting.current === 'same');
  const task = Array.isArray(source?.tasks) ? source.tasks.find((candidate) => candidate?.id === item.task.id && candidate.state === 'ready') : undefined;
  const index = Array.isArray(task?.acceptance) ? task.acceptance.findIndex((criterion) => criterion?.procedure === item.criterion.procedure && criterion.expected === item.criterion.expected) : -1;
  if (!task || index < 0) return undefined;
  return '/preview?' + new URLSearchParams({ runId, meetingId: room.id, decisionCase: task.id + ':' + index }) + '#meeting-decision-trace';
}

export function MeetingDecisionRehearsal({ room, stale = false }: { room: MeetingView; stale?: boolean }) {
  const rehearsal = stale ? undefined : confirmedDecisionRehearsal(room);
  if (!rehearsal) return null;
  // Drop a user's selection if the handoff is replaced, without resetting it on a live refresh of the same decision.
  return <DecisionRehearsalView key={room.id + ':' + rehearsal.round + ':' + room.revision} room={room} rehearsal={rehearsal} />;
}

function DecisionRehearsalView({ room, rehearsal }: { room: MeetingView; rehearsal: Rehearsal }) {
  const [selected, setSelected] = useState(rehearsal.defaultCase.key);
  const headingId = useId();
  const pickerId = useId();
  const item = rehearsal.cases.find(({ key }) => key === selected) ?? rehearsal.defaultCase;
  const runId = room.decisionRunId ?? room.linkedRunId;
  return <section className="meeting-rehearsal space-y-3 rounded-studio border border-line bg-surface p-3" aria-labelledby={headingId}>
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 id={headingId} className="flex items-center gap-2 text-sm font-semibold text-ink">
          <ClipboardCheck aria-hidden="true" className="size-4 shrink-0 text-accent" />决议试演
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-muted">第 {rehearsal.round} 轮 · 用计划书里的例子核对成品。本卡只展示操作和预期，不执行测试。</p>
      </div>
      <Badge tone="amber">待验收</Badge>
    </header>
    {rehearsal.cases.length > 1 && <div className="meeting-rehearsal-picker">
      <label htmlFor={pickerId} className="text-xs font-medium text-muted">选择验收例子</label>
      <RoundedSelect id={pickerId} className="studio-control studio-control-small w-full min-w-0 truncate" value={item.key}
        onChange={(event) => setSelected(event.target.value)}>
        {rehearsal.cases.map((entry) => {
          const label = entry.criterion.procedure.replace(/\s+/g, ' ');
          return <option key={entry.key} value={entry.key}>{entry.task.id} · {label.slice(0, 64)}{label.length > 64 ? '…' : ''}</option>;
        })}
      </RoundedSelect>
    </div>}
    <p className="text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
      <strong className="font-semibold text-ink">{item.task.id} · {item.task.title}</strong>
      <span className="mx-2" aria-hidden="true">/</span>计划负责人：{item.task.owner}
    </p>
    <dl className="meeting-rehearsal-case grid gap-2 text-xs leading-relaxed">
      <div className="min-w-0 rounded-md bg-subtle px-3 py-2.5">
        <dt className="font-semibold text-ink">操作</dt>
        <dd className="mt-1 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{item.criterion.procedure}</dd>
      </div>
      <div className="min-w-0 rounded-md bg-accent-soft px-3 py-2.5">
        <dt className="font-semibold text-accent">预期结果</dt>
        <dd className="mt-1 whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{item.criterion.expected}</dd>
      </div>
    </dl>
    {item.issues.length > 0 && <details className="studio-disclosure">
      <summary className="cursor-pointer text-xs font-medium text-ink">任务关联的已复核争议 · {item.issues.length} 项</summary>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted [overflow-wrap:anywhere]">
        {item.issues.map((issue) => <li key={issue.id}>{issue.title}</li>)}
      </ul>
      {item.sources.length > 0 && <ul className="mt-2 space-y-2 border-t border-line pt-2 text-xs [overflow-wrap:anywhere]" aria-label="争议引用的会议材料">
        {item.sources.map((entry) => <li key={entry.id}>
          <p className="font-medium text-ink">{entry.label}</p>
          <blockquote className="mt-1 whitespace-pre-wrap border-l border-line pl-2 text-muted">{entry.excerpt}</blockquote>
        </li>)}
      </ul>}
    </details>}
    {runId
      ? <RehearsalRunLink key={runId} room={room} runId={runId} round={rehearsal.round} item={item} />
      : <p className="text-xs text-muted">本轮还没有可核对的运行记录。</p>}
  </section>;
}

function RehearsalRunLink({ room, runId, round, item }: { room: MeetingView; runId: string; round: number; item: RehearsalCase }) {
  const { data, loading, reload } = useApiResource(() => fetchMeetingTrace(runId).catch(() => null), null);
  if (loading) return <p className="text-xs text-muted" role="status">正在核对正式运行的会议记录…</p>;
  const href = decisionRehearsalLink(room, round, item, data);
  if (href) {
    const task = data?.meetings.find(source => source.meetingId === room.id && source.round === round)?.tasks
      .find(candidate => candidate.id === item.task.id);
    const records = task?.links.flatMap(link => link.evidence ? [link.evidence] : []) ?? [];
    const failed = records.some(record => record.status === 'failed');
    return <div className="flex flex-wrap items-center gap-2 text-xs">
      <Link to={href} className={buttonStyles({ variant: 'secondary', size: 'sm' })}>
        到运行与预览核对<ArrowUpRight aria-hidden="true" className="size-3.5" />
      </Link>
      {records.length > 0 && <span className={failed ? 'text-danger' : 'text-muted'}>
        {failed ? '关联产物有未通过的核对记录' : '关联产物有核对记录'} · 不等于成品实测
      </span>}
    </div>;
  }
  return <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
    <p role="status">{!data || data.unavailable ? '暂时无法核对所关联运行的会议记录。' : '关联运行未确认包含本轮的这个验收例子。'}</p>
    {(!data || data.unavailable) && <Button size="sm" variant="ghost" onClick={reload}>重新核对</Button>}
  </div>;
}
