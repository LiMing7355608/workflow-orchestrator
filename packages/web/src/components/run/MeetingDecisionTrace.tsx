import { ArrowUpRight, ClipboardCheck, GitBranch } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useEffect, useState, useRef } from 'react';
import { fetchMeetingTrace, type MeetingTrace, type MeetingTraceSource } from '../../lib/meeting-trace';
import { useLiveRefresh } from '../../lib/use-api';

const modeLabels = { formal: '正式交接', trial: '条件试运行', early: '提前拆解', interview: '访谈纳入方案' };

export function MeetingDecisionTrace({ runId, knownSource, surface }: {
  runId: string; knownSource?: boolean; surface: 'plan' | 'preview';
}) {
  const [read, setRead] = useState<{ runId: string; trace: MeetingTrace | null }>();
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const target = useRef<HTMLDetailsElement>(null);
  const query = new URLSearchParams(location.search);
  const preferred = query.get('meetingId');
  const picked = query.get('decisionCase') ?? undefined;
  const expected = knownSource || location.hash === '#meeting-decision-trace';
  const [open, setOpen] = useState(location.hash === '#meeting-decision-trace');
  useEffect(() => {
    const controller = new AbortController();
    void fetchMeetingTrace(runId, controller.signal).then(trace => {
      if (!controller.signal.aborted) setRead({ runId, trace });
    });
    return () => controller.abort();
  }, [runId, attempt]);
  const visibleRead = read?.runId === runId ? read : undefined;
  const trace = visibleRead?.trace;
  const linked = Boolean(trace?.meetings.length);
  useLiveRefresh(linked, () => setAttempt(n => n + 1), { runId, refreshIntervalMs: 550,
    accepts: ({ raw }) => !raw || raw.type === 'node.completed' || raw.type === 'node.failed'
      || raw.type === 'node.merged' || raw.type === 'node.started' });
  useEffect(() => {
    if (location.hash !== '#meeting-decision-trace' || !linked) return;
    setOpen(true);
    const frame = requestAnimationFrame(() => {
      const active = target.current?.querySelector('[data-picked-decision-case]') ?? target.current;
      active?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [linked, location.hash, picked, runId]);

  if (!linked && !trace?.unavailable) {
    if (expected && !visibleRead) return <p className="text-xs text-muted" role="status">正在核对会议交接…</p>;
    if (!expected) return null;
  }
  if (!trace || !linked) return <section aria-label="会议决议试演" className="rounded-xl border border-line bg-surface p-3">
    <p className="text-sm font-semibold">会议决议试演</p>
    <p className="mt-1 text-xs text-muted">暂时无法核对本次交接，不用当前会议内容替代历史记录。</p>
    <button type="button" className="mt-2 text-xs text-accent underline" onClick={() => setAttempt(n => n + 1)}>重新核对</button>
  </section>;

  const meetings = preferred ? [...trace.meetings].sort((a,b) => Number(b.meetingId === preferred) - Number(a.meetingId === preferred)) : trace.meetings;
  const count = meetings.reduce((sum, meeting) => sum + meeting.tasks.length, 0);
  return <details id="meeting-decision-trace" data-meeting-decision-trace="" ref={target} open={open}
    onToggle={event => setOpen(event.currentTarget.open)} className="rounded-xl border border-line bg-surface">
    <summary className="cursor-pointer px-3.5 py-3 text-sm font-semibold text-ink">
      <ClipboardCheck className="mr-2 inline size-4 align-text-bottom text-accent" aria-hidden="true" />
      会议决议试演 <span className="ml-1 text-xs font-normal text-muted">{trace.mode ? modeLabels[trace.mode] + ' · ' : ''}{count} 项任务约定</span>
    </summary>
    <div className="space-y-3 border-t border-line p-3.5">
      <p className="text-xs leading-relaxed text-muted">{surface === 'preview'
        ? '按下面的原始场景在成品中复验。交付记录核对不等于执行了成品试演。'
        : '本次运行沿用交接时的版本。任务按唯一交付路径关联；没有匹配的不会用同名任务补上。'}</p>
      {trace.unavailable && <p className="text-xs text-warning">部分来源未能核对，只显示已核对的交接。</p>}
      {meetings.map(meeting => <MeetingDecisionSource key={meeting.meetingId} {...{ meeting, runId }} selectedCase={meeting.meetingId === preferred ? picked : undefined} />)}
    </div>
  </details>;
}

export function MeetingDecisionSource({ meeting, runId, selectedCase }: { meeting: MeetingTraceSource; runId: string; selectedCase?: string }) {
  const issues = new Map(meeting.issues.map(issue => [issue.id, issue]));
  const runBase = '/runs/' + encodeURIComponent(runId);
  return <section className="space-y-2" aria-label={meeting.title}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 break-words text-sm font-medium">{meeting.title}
        <span className="ml-2 text-xs font-normal text-muted">第 {meeting.round} 轮 · 交接版本</span>
      </div>
      <Link className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        to={'/meetings/' + encodeURIComponent(meeting.meetingId) + '?tab=review'}>
        回来源会议<ArrowUpRight className="size-3" aria-hidden="true" />
      </Link>
    </div>
    {meeting.current === 'changed' && <p className="text-xs text-warning">来源会议已有更新。本次运行仍显示原交接版本，不会自动改派。</p>}
    {meeting.current === 'unknown' && <p className="text-xs text-muted">当前会议版本无法核对；以下仅显示本次交接。</p>}
    {meeting.tasks.length === 0 && <p className="text-xs text-muted">该次交接未记录可展示的任务约定。</p>}
    {meeting.tasks.map(task => <article key={task.id} className="space-y-2 rounded-lg border border-line bg-canvas p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="min-w-0 break-words text-sm font-semibold">{task.title}</h4>
        <span className="text-xs text-muted">{task.owner ? '会议拟定：' + task.owner : '会议未记负责人'}</span>
        {task.state === 'conditional' && <span className="text-xs text-warning">条件未清</span>}
      </div>
      {task.issueIds.map(id => {
        const issue = issues.get(id);
        return issue ? <p key={id} className="break-words text-xs text-muted">
          {issue.open ? '未决争议：' : '来源争议：'}{issue.title}
        </p> : null;
      })}
      {task.acceptance.length > 0 && <ol className="grid list-decimal gap-1.5 pl-4 text-xs leading-relaxed">
        {task.acceptance.map((item, i) => <li key={i} data-picked-decision-case={selectedCase === task.id + ':' + i ? '' : undefined} className={selectedCase === task.id + ':' + i ? 'break-words rounded-md bg-accent-soft p-1.5 text-ink' : 'break-words'}>
          <span>{item.procedure}</span> <span className="text-muted">→ 预期：</span>{item.expected}
        </li>)}
      </ol>}
      {task.links.length === 0
        ? <p className="text-xs text-muted">尚未关联到唯一的执行产物。</p>
        : <ul className="grid gap-1.5" aria-label="对应执行与证据">
            {task.links.map(link => <li key={JSON.stringify([link.nodeId, link.path])} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <Link to={runBase + '?' + new URLSearchParams({ view: 'plan', node: link.nodeId })}
                className="inline-flex min-w-0 items-center gap-1 text-accent hover:underline">
                <GitBranch className="size-3 shrink-0" aria-hidden="true" />
                <span className="break-all">任务产物：{link.path}</span>
              </Link>
              {link.evidence ? <Link
                to={'/preview?' + new URLSearchParams({ runId, nodeId: link.nodeId, expectedCommit: link.evidence.commit, expectedRevision: link.evidence.revision })}
                className={link.evidence.status === 'passed' ? 'text-success hover:underline' : 'text-danger hover:underline'}>
                {link.evidence.status === 'passed' ? '交付记录符合' : '交付记录未通过'} · {link.evidence.commit.slice(0, 7)}
              </Link> : <span className="text-muted">暂无版本匹配的核对记录</span>}
            </li>)}
          </ul>}
    </article>)}
  </section>;
}
