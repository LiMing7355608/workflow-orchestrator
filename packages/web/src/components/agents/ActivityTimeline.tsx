import { Clock3 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import type { AgentInterval } from '../../types/operations';
import { modelLabel } from './AgentModelField';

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
