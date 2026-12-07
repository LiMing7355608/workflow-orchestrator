import { Activity, Bot, ChevronDown, Clock3, FileText, FolderOutput, ShieldCheck, Waypoints } from 'lucide-react';
import { useEffect, useState } from 'react';
import { fetchAgentActivity, fetchBlackboard } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import type { AgentInterval } from '../../types/operations';
import { Card } from '../ui/Card';
import { modelLabel } from './AgentModelField';
import { AgentLogo } from './AgentLogo';

const roles: Record<AgentInterval['role'], string> = {
  spec: '规格访谈', plan: 'PM 分解', check: '草案核对', amend: '调整编排',
  implement: '实现', review: '审查', meeting: '会议', dialogue: '角色对话',
};
const states: Record<AgentInterval['status'], string> = {
  running: '运行中', completed: '已返回', failed: '失败', interrupted: '已中断',
};
const memberKey = (entry: AgentInterval) => entry.agentId + '/' + (entry.lane ?? entry.role);
const ticks = [0, 25, 50, 75, 100];
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

function useCurrentTime(running: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
}

function packIntervals<T extends { left: number; width: number }>(lane: T[]) {
  const tracks: T[][] = [];
  for (const entry of [...lane].sort((a, b) => a.left - b.left)) {
    const track = tracks.find((items) => {
      const prior = items.at(-1)!;
      return prior.left + prior.width <= entry.left;
    });
    if (track) track.push(entry);
    else tracks.push([entry]);
  }
  return tracks;
}

interface TimelineProps {
  intervals: AgentInterval[];
  picked: string | null;
  onPick: (id: string) => void;
}

export function ActivityTimeline({ intervals, picked, onPick }: TimelineProps) {
  const live = intervals.some((entry) => entry.status === 'running');
  const now = useCurrentTime(live);
  const [range, setRange] = useState<'recent' | 'all'>('recent');
  const series = intervals.flatMap((entry) => {
    const start = Date.parse(entry.startedAt);
    const end = entry.finishedAt ? Date.parse(entry.finishedAt) : now;
    return Number.isFinite(start) && Number.isFinite(end) ? [{ entry, start, end: Math.max(start, end) }] : [];
  });
  if (!series.length) return null;

  const last = Math.max(...series.map(({ end }) => end));
  const start = Math.min(...series.map((call) => call.start), last - 15_000);
  const first = range === 'recent' ? Math.max(start, last - 900_000) : start;
  const span = last - first;
  const duration = span + Math.max(1_000, span * 0.03);
  const clock = duration >= 86_400_000 ? dateFormat : timeFormat;
  const shown = series.filter((call) => call.end >= first).map((call) => {
    const left = (Math.max(call.start, first) - first) / duration * 100;
    return { ...call, left, width: Math.min(100 - left, Math.max(1.35, (call.end - Math.max(call.start, first)) / duration * 100)) };
  });
  const lanes = new Map<string, typeof shown>();
  for (const call of shown) {
    const key = memberKey(call.entry);
    const lane = lanes.get(key) ?? [];
    lane.push(call);
    lanes.set(key, lane);
  }

  return <section className="min-w-0" aria-label="时间图谱">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold text-ink"><Clock3 className="size-4 text-muted" />时间图谱</h3>
      <select aria-label="时间图谱范围" value={range} onChange={(event) => setRange(event.target.value === 'all' ? 'all' : 'recent')}
        className="rounded-md border border-line bg-surface px-2 py-1 text-[11px] text-muted">
        <option value="recent">最近 15 分钟</option><option value="all">完整时间范围</option>
      </select>
    </div>
    <div className="activity-timeline overflow-x-auto rounded-xl border border-line bg-surface focus-visible:ring-2 focus-visible:ring-accent"
      role="region" aria-label="调用时间泳道" tabIndex={0}>
      <div className="min-w-[470px]">
        <div className="activity-lane border-b border-line bg-subtle/40 py-2 text-[10px] text-muted">
          <span>Agent · 职责</span>
          <div className="flex justify-between gap-2 font-mono tabular-nums">
            {ticks.map((tick) => {
              const at = first + duration * tick / 100;
              return <time key={tick} dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>;
            })}
          </div>
        </div>
        {[...lanes].map(([key, lane]) => {
          const { entry } = lane[0]!;
          return <div key={key} className="activity-lane border-b border-line py-2 last:border-b-0">
            <div className="min-w-0 self-center" title={entry.agentLabel}>
              <p className="truncate text-[11px] font-medium text-ink">{entry.lane ?? roles[entry.role]}</p>
              <p className="truncate text-[10px] text-muted">{entry.agentLabel}{entry.model && " · " + modelLabel(entry.model)}</p>
            </div>
            <div className="relative space-y-1">
              {live && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 z-10 w-px bg-accent/45"
                style={{ left: span / duration * 100 + '%' }} />}
              {packIntervals(lane).map((track, index) => <div key={index} className="activity-track relative h-6 rounded-md">
                {track.map((call) => {
                  const { entry: item, left, width, start, end } = call;
                  const label = item.title + ' · ' + states[item.status] + ' · ' + clock.format(start) + ' · ' + formatDuration(end - start);
                  return <button type="button" key={item.id} aria-pressed={item.id === picked} aria-label={'打开对话 · ' + label}
                    title={label} onClick={() => onPick(item.id)} data-state={item.status}
                    className={cn('activity-span absolute inset-y-0.5 overflow-hidden truncate rounded text-left text-[10px] font-medium hover:ring-1 hover:ring-accent focus-visible:ring-2 focus-visible:ring-accent',
                      width >= 12 && 'px-1.5', item.id === picked && 'z-20 ring-1 ring-accent')}
                    style={{ left: left + '%', width: width + '%' }}>{width >= 12 && item.title}</button>;
                })}
              </div>)}
            </div>
          </div>;
        })}
      </div>
    </div>
  </section>;
}

interface PipelineProps {
  entries: AgentInterval[];
  picked: string | null;
  onPick: (id: string) => void;
  output?: { link: string; name: string };
  reports: string[];
  title: string;
  idleLabel?: string;
}

const stages = [
  { id: 'work', label: '执行 Agent', waiting: '等待分派任务', Icon: Bot },
  { id: 'plan', label: '编排调度', waiting: '等待编排', Icon: Waypoints },
  { id: 'review', label: '审查与交付', waiting: '等待审查', Icon: ShieldCheck },
] as const;

const statusLabels: Record<AgentInterval['status'], string> = {
  running: '运行中', completed: '已返回', failed: '失败', interrupted: '已中断',
};

function phaseOf(entry: AgentInterval): typeof stages[number]['id'] {
  if (entry.role === 'review' || entry.role === 'check' || entry.roleScope === 'review') return 'review';
  if (entry.role === 'plan' || entry.role === 'amend' || entry.roleScope === 'product') return 'plan';
  return 'work';
}

function PipelineCalls({ entries, picked, onPick, now }: Pick<PipelineProps, 'entries' | 'picked' | 'onPick'> & { now: number }) {
  const [expanded, setExpanded] = useState(false);
  const groups = new Map<string, AgentInterval[]>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.agentId, entry.role, entry.lane, entry.title]);
    const calls = groups.get(key) ?? [];
    calls.push(entry);
    groups.set(key, calls);
  }
  const rows = [...groups].map(([id, calls]) => ({
    id, calls, current: calls.find((entry) => entry.status === 'running') ?? calls[0]!,
  })).sort((a, b) => Number(b.current.status === 'running') - Number(a.current.status === 'running') ||
    b.current.startedAt.localeCompare(a.current.startedAt));
  const visible = expanded ? rows : rows.slice(0, 4);

  return <>
    <ul className="pipeline-calls">
      {visible.map(({ id, current, calls }) => {
        const model = current.model && modelLabel(current.model);
        const duration = current.status === 'running' ? formatDuration(Math.max(0, now - Date.parse(current.startedAt))) : undefined;
        const details = current.progress || current.description;
        return <li key={id}>
          <button type="button" data-flow-member={id} data-state={current.status} className="pipeline-call"
            aria-label={'打开 ' + current.agentLabel + ' · ' + current.title + ' 的对话'}
            aria-pressed={calls.some((entry) => entry.id === picked)} onClick={() => onPick(current.id)}>
            <AgentLogo src={current.agentLogo} label={current.agentLabel} className="size-7 shrink-0 rounded-md bg-slate-200" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold" title={current.title}>{current.title}</span>
              <span className="pipeline-call-meta" title={[current.agentLabel, model].filter(Boolean).join(' · ')}>
                {current.agentLabel}{model && <span> · {model}</span>}
              </span>
              {duration && details && <span className="pipeline-call-progress" title={details}>{details}</span>}
            </span>
            <span className="pipeline-call-status">
              {duration ?? statusLabels[current.status]}
              {calls.length > 1 && <span className="block text-slate-400">{calls.length} 次</span>}
            </span>
          </button>
        </li>;
      })}
    </ul>
    {rows.length > 4 && <button type="button" className="pipeline-more" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
      {expanded ? '收起调用' : '展开其余 ' + (rows.length - 4) + ' 项'}
      <ChevronDown className={cn('size-3.5', expanded && 'rotate-180')} aria-hidden="true" />
    </button>}
  </>;
}

function AgentPipeline({ entries, picked, onPick, output, reports, title, idleLabel }: PipelineProps) {
  const active = entries.filter((entry) => entry.status === 'running').length;
  const live = active > 0;
  const now = useCurrentTime(live);

  return <section className="agent-pipeline" aria-label="Agent 协作流水线">
    <header className="agent-pipeline-header">
      <div className="min-w-0">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Activity className="size-4 text-sky-300" />协作流水线</h3>
        <p className="mt-1 truncate text-xs text-slate-300" title={title}>{title}</p>
      </div>
      <span className="pipeline-summary" data-live={live}>
        {live ? active + ' 项执行中' : idleLabel ?? (entries.length ? '当前无活动调用' : '等待 Agent 启动')}
      </span>
    </header>
    <div className="pipeline-stages">
      {stages.map(({ id, label, waiting, Icon }) => {
        const calls = entries.filter((entry) => phaseOf(entry) === id);
        const running = calls.filter((entry) => entry.status === 'running').length;
        return <section key={id} className="pipeline-stage" data-phase={id} data-live={running > 0} aria-label={label}>
          <div className="pipeline-rail" aria-hidden="true"><span className="pipeline-station"><Icon className="size-4" /></span></div>
          <header className="pipeline-stage-header">
            <h4 className="text-[13px] font-semibold">{label}</h4>
            {calls.length > 0 && <span>{running ? running + ' 项执行中' : calls.length + ' 次调用'}</span>}
          </header>
          {calls.length ? <PipelineCalls entries={calls} picked={picked} onPick={onPick} now={now} /> :
            <p className="pipeline-empty">{waiting}</p>}
          {id === 'review' && <div className="pipeline-delivery">
            {output ? <a href={output.link} className="pipeline-delivery-link">
              <FolderOutput className="size-4 shrink-0" /><span className="truncate">{output.name}</span>
            </a> : <p className="flex items-center gap-2"><FolderOutput className="size-4 shrink-0" />等待交付产物</p>}
            {reports.length > 0 && <details className="mt-2">
              <summary className="pipeline-more"><FileText className="size-3.5 shrink-0" />任务报告<ChevronDown className="size-3.5" /></summary>
              <ul className="pipeline-reports">{reports.map((report, index) => <li key={index}>{report}</li>)}</ul>
            </details>}
          </div>}
        </section>;
      })}
    </div>
  </section>;
}

export function AgentActivityPanel({ runId, title, onOpen, idleLabel }: {
  runId: string;
  title: string;
  idleLabel?: string;
  onOpen: (entry: AgentInterval) => void;
}) {
  const { data, source, reload, loading } = useApiResource(() => fetchAgentActivity(runId), null);
  const { data: board, reload: reloadBoard } = useApiResource(() => fetchBlackboard(runId), null);
  useLiveRefresh(source === 'live', reload, { runId, refreshIntervalMs: 500 });
  useLiveRefresh(source === 'live', reloadBoard, { runId, refreshIntervalMs: 1800 });
  const [picked, setPicked] = useState<string | null>(null);
  const entries = data?.intervals ?? [];
  const active = entries.filter((entry) => entry.status === 'running');
  const working = new Set(active.map((entry) => entry.agentId)).size;
  const reports = board?.entries.filter((entry) => entry.source === 'agent').slice(-3)
    .map((entry) => entry.author + ' · ' + entry.text) ?? [];

  function open(id: string) {
    const entry = entries.find((item) => item.id === id);
    if (!entry) return;
    setPicked(id);
    onOpen(entry);
  }

  return <Card className="min-w-0 overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Activity className="size-4 text-accent" />Agent 监控</h2>
      <div className="flex items-center gap-2 text-[11px] tabular-nums text-muted">
        {active.length > 0 && <span className="size-1.5 rounded-full bg-success" />}
        <span>{loading && !data ? '读取中…' : data ? working + ' 个 Agent · ' + active.length + ' 项执行中' : '暂时无法读取'}</span>
        {data?.mode === 'mock' && <span>回放</span>}
      </div>
    </header>
    <div className="space-y-4 p-3 sm:p-4">
      <AgentPipeline entries={entries} title={title || entries[0]?.runTitle || '当前运行'} picked={picked} onPick={open} idleLabel={idleLabel}
        output={board?.hasOutput ? { link: '/api/runs/' + encodeURIComponent(runId) + '/output', name: '下载集成产物' } : undefined}
        reports={reports} />
      <ActivityTimeline intervals={entries} picked={picked} onPick={open} />
    </div>
  </Card>;
}
