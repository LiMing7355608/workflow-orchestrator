import './monitor-timeline-ledger.css';
import { RoundedSelect } from '../ui/RoundedSelect';
import { Clock3, GanttChart, List, MoveRight, Minus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMonitorClock } from '../../lib/monitor-clock';
import { formatClock, formatDuration } from '../../lib/format';
import type { AgentInterval } from '../../types/operations';
import type { WorkflowNode } from '../../types/workflow';
import { modelPresentation, modelConnection } from '../../lib/model-presentation';
import { MonitorStatus } from './MonitorStatus';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { brandOf, memberLabel, callLabel, callState, monitorStatus, type MonitorAgent, type MonitorState } from './monitor-data';

interface Span {
  id: string;
  title: string;
  state: MonitorState;
  start: number;
  end: number;
  current?: boolean;
  unknownEnd?: boolean;
  detail?: string; label?: string;
  model?: string;
  call?: AgentInterval;
  nodeId?: string;
}

type Plotted = Span & ReturnType<typeof timelinePlacement>;

const steps = [2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 43200, 86400, 172800, 604800];
const spanLabel = (span: Span) => span.label ?? (span.call ? callLabel(span.call) :
  span.state === 'waiting' ? (span.current ? '等待审批' : '审批等待已结束') : monitorStatus[span.state]);

// Pack the actual 24px hit boxes, not just the painted intervals. A short
// call keeps its true position inside the target, even at either boundary.
export function timelinePlacement(from: number, to: number, trackWidth: number, instant: boolean) {
  const unit = 100 / Math.max(1, trackWidth);
  // Only the transparent pointer target is expanded. The ink follows the real
  // interval; a true zero-duration event is represented by an instant glyph.
  const boundedFrom = Math.max(0, Math.min(100, from));
  const ink = instant ? Math.min(100, 8 * unit) : Math.max(0, Math.min(100, to) - boundedFrom);
  const origin = Math.max(0, Math.min(100 - ink, instant ? boundedFrom - ink / 2 : boundedFrom));
  const width = Math.min(100, Math.max(24 * unit, ink));
  const left = Math.max(0, Math.min(100 - width, origin - (width - ink) / 2));
  return { left, width, inkPixels: ink / unit, inkLeft: (origin - left) * 100 / width, inkWidth: ink * 100 / width };
}

// End labels sit inside the axis. Keep the full grid even when some
// intermediate labels must be suppressed to avoid collisions.
export function timelineTickLabels(count: number, trackWidth: number, dated: boolean) {
  const labels = new Set([0, count - 1]);
  const spacing = trackWidth / Math.max(1, count - 1);
  const labelWidth = dated ? 108 : 66;
  const step = Math.max(1, Math.ceil(labelWidth / spacing));
  const inset = Math.ceil(1.5 * labelWidth / spacing);
  for (let i = inset; i < count - inset; i += step) labels.add(i);
  return labels;
}

function spanDuration(span: Span) {
  return span.unknownEnd ? '时长未记录' : formatDuration(Math.max(0, span.end - span.start));
}

function pack(plotted: Plotted[]) {
  const tracks: Plotted[][] = [];
  for (const span of [...plotted].sort((a, b) => a.left - b.left)) {
    const track = tracks.find((current) => {
      const previous = current.at(-1)!;
      return previous.left + previous.width <= span.left;
    });
    if (track) track.push(span);
    else tracks.push([span]);
  }
  return tracks;
}

const axisTime = { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false } as const;
const dateTicks = new Intl.DateTimeFormat('zh-CN', axisTime);
const minuteTicks = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const tooltipTime = new Intl.DateTimeFormat('zh-CN', { ...axisTime, second: '2-digit' }).format;

// Two lines on the rail. Full receipt values are available to keyboard, pointer
// and touch users; provider qualifiers are never treated as the CLI identity.
export function timelineLaneIdentity(agent: MonitorAgent) {
  const meeting = agent.id === 'host' || agent.id.startsWith('role:');
  const role = meeting ? agent.label : agent.roleLabel;
  const cli = (agent.currentCall ?? agent.calls[0])?.agentLabel || (meeting ? undefined : agent.label);
  const model = agent.model ? modelPresentation(agent.model).name : undefined;
  const thinking = agent.reasoning?.label;
  const primary = (meeting ? role : model) || role || cli || agent.label;
  const secondary = meeting ? (model || cli) : (cli !== primary ? cli : role);
  const details = [role && '角色：' + role, cli && '客户端：' + cli,
    agent.model && '模型 ID：' + agent.model, (agent.model || thinking) && '思考：' + (thinking || '未记录')]
    .filter((s): s is string => Boolean(s));
  return { primary, secondary, thinking, details };
}

function timelineLanes(agents: MonitorAgent[], nodes: WorkflowNode[], now: number, uncertainCallIds?:ReadonlySet<string>) {
  const lanes = agents.map((agent) => ({
    identity: timelineLaneIdentity(agent), id: agent.id, label: [agent.roleLabel, agent.label].filter(Boolean).join(' · '), name: memberLabel(agent), model: agent.model, reasoning: agent.reasoning, brand: agent.brand, state: agent.state,
    spans: agent.calls.map<Span>((call) => { const uncertain=uncertainCallIds?.has(call.id); return {
      id: call.id, title: call.title,
      state: uncertain ? 'waiting' : callState(call), label: uncertain ? '状态待同步' : undefined,
      current: !uncertain&&!call.skipped && call.status === 'running', call,
      start: Date.parse(call.status === 'running' && call.queue && !call.skipped ? call.queue.queuedAt : call.startedAt),
      end: call.finishedAt ? Date.parse(call.finishedAt) : uncertain?Date.parse(call.observedAt??call.startedAt):!call.skipped && call.status === 'running' ? now : Date.parse(call.startedAt),
      unknownEnd: !call.finishedAt && (uncertain||call.skipped || call.status !== 'running'),
      model: call.model, detail: call.status === 'failed' ? call.error ?? call.progress : undefined,
    };}),
  }));
  const byTask = new Map(agents.flatMap((agent, i) => agent.tasks.map(task => [task.id, lanes[i]] as const)));
  const approvals = nodes.filter((node) => node.type === 'approval' && node.startedAt && (node.finishedAt || node.status === 'waiting_approval'));
  if (approvals.length > 0) {
    lanes.push({
      identity: { primary: '人工审批', secondary: '人工节点', thinking: undefined, details: ['成员：人工审批'] },
      id: 'approval', label: '人工审批', name: '人工审批', reasoning: undefined, model: undefined, brand: brandOf('approval'),
      state: approvals.some((node) => node.status === 'waiting_approval') ? 'waiting' : 'completed',
      spans: approvals.map((node) => ({
        id: 'wait-' + node.id, title: node.title, state: 'waiting' as const, nodeId: node.id,
        start: Date.parse(node.startedAt!), end: node.finishedAt ? Date.parse(node.finishedAt) : now,
        current: node.status === 'waiting_approval',
      })),
    });
  }
  for (const node of nodes) {
    if (node.status !== 'failed' || !node.finishedAt || !node.agentId) continue;
    const lane = byTask.get(node.id) ?? lanes.find(item => item.id === node.agentId);
    const at = Date.parse(node.finishedAt);
    if (!lane || lane.spans.some((span) => span.call?.nodeId === node.id && span.state === 'failed' &&
      Math.abs(span.end - at) < 1000)) continue;
    lane.spans.push({
      id: 'failure-' + node.id, title: node.title, state: 'failed', nodeId: node.id,
      start: at, end: at, detail: node.failureReason,
    });
  }
  return lanes;
}

export { useMonitorClock } from '../../lib/monitor-clock';

export function MonitorTimeline({ agents, nodes = [], now: fixedNow, live = false, clockRunning = live, availability = 'ready', picked, focusAgent, onFocusAgent, onCall, onNode, uncertainCallIds, directDetails = false }: {
  agents: MonitorAgent[]; nodes?: WorkflowNode[]; now?: number; live?: boolean; clockRunning?: boolean; availability?: 'loading' | 'ready' | 'unavailable'; picked?: string;
  focusAgent?: string; onFocusAgent?: (id?: string) => void; uncertainCallIds?:ReadonlySet<string>; directDetails?:boolean;
  onCall: (call: AgentInterval) => void; onNode?: (id: string) => void;
}) {
  const clock = useMonitorClock(fixedNow === undefined && clockRunning);
  const now = fixedNow ?? clock;
  const [range, setRange] = useState<'recent' | 'all'>('recent');
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState<'chart' | 'list'>('chart');
  const [limit, setLimit] = useState(12);
  const [hover, setHover] = useState<{ span: Span; x: number; y: number; above: boolean }>();
  const scroll = useRef<HTMLDivElement>(null);
  const axis = useRef<HTMLDivElement>(null);
  const [trackWidth, setTrackWidth] = useState(640);
  const tooltipId = useId();
  const identityId = useId();
  const [identityLane, setIdentityLane] = useState<string>();
  const allLanes = timelineLanes(agents, nodes, now, uncertainCallIds);
  const members = focusAgent ? allLanes.filter(lane => lane.id === focusAgent) : allLanes;
  const valid = members.flatMap(lane => lane.spans).filter(span => Number.isFinite(span.start) && Number.isFinite(span.end));
  // Live filters share wall time. Replay and full history fit the selected member’s actual activity.
  const followNow = live && range === 'recent';
  const last = followNow ? now : valid.length ? Math.max(...valid.map((span) => span.end)) : now;
  const earliest = Math.min(last - 15_000, ...valid.map((span) => span.start));
  const visibleStart = range === 'recent' ? Math.max(earliest, last - 900_000) : earliest;
  // Tick rounding is for labels only. All views and details share the exact time window.
  const lanes = members.map(lane => ({
    ...lane,
    spans: lane.spans.filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end >= visibleStart && (!followNow || span.start <= last)),
  }));
  const shownIdentity = view === 'chart' && lanes.find(lane => lane.id === identityLane);
  const [localSelection, selectSpan] = useState<string>();
  const selection = lanes.flatMap(lane => lane.spans.map(span => ({ span, lane })))
    .find(({ span }) => span.id === (localSelection ?? picked));
  const spans = lanes.flatMap((lane) => lane.spans);
  const hasChart = spans.length > 0 && view === 'chart';
  useEffect(() => {
    if (!hasChart || !axis.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setTrackWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(axis.current);
    return () => observer.disconnect();
  }, [hasChart]);
  const runningCount = spans.filter((span) => span.current && span.state === 'running').length;
  const queuedCount = spans.filter((span) => span.current && span.state === 'waiting' && span.call?.queue).length;
  const returnedCount = spans.filter((span) => span.call && span.state === 'completed').length;
  const blockedCount = agents.filter(agent => !focusAgent || focusAgent === agent.id).reduce((sum, agent) => sum + agent.tasks.filter((task) => task.state === 'waiting' && task.statusLabel === '等待依赖').length, 0);
  const activeLanes = lanes.filter(lane => lane.spans.some(s => s.current && s.state === 'running'));
  const activeNames = activeLanes.map(lane => lane.name).join('、');
  const activeSuffix = activeLanes.length === 1 ? ' · ' + activeLanes[0]!.identity.primary : '';
  const current = spans.some((span) => span.current);
  const step = (steps.find((value) => value * 1000 >= (last - visibleStart) / 6) ??
    Math.ceil((last - visibleStart) / 518_400_000) * 86_400) * 1000;
  const start = Math.floor(visibleStart / step) * step;
  const end = Math.max(start + step, Math.ceil(last / step) * step);
  const scale = (at: number) => (at - start) / (end - start) * 100;
  const ticks = Array.from({ length: Math.round((end - start) / step) + 1 }, (_, index) => start + index * step);

  const dated = end - start >= 86_400_000 || new Date(start).toDateString() !== new Date(end).toDateString();
  const labels = timelineTickLabels(ticks.length, trackWidth, dated);

  // Only materialize/sort the event list when the user chooses it; the chart keeps its original render path.
  const events = view === 'list' ? lanes.flatMap((lane) => lane.spans
    .map((span) => ({ span, lane })))
    .sort((a, b) => b.span.start - a.span.start || a.span.id.localeCompare(b.span.id)) : [];

  function openDetail(span: Span) {
    setHover(undefined);
    if (span.call) onCall(span.call);
    else if (span.nodeId) onNode?.(span.nodeId);
  }

  function openSpan(span: Span) {
    setIdentityLane(undefined);
    setHover(undefined);
    selectSpan(span.id);
    if (directDetails) openDetail(span);
  }

  function inspect(span: Span, element: HTMLButtonElement) {
    const rect = element.getBoundingClientRect();
    const above = rect.top > 200;
    const x = Math.max(145, Math.min(window.innerWidth - 145, rect.left + rect.width / 2));
    setHover({ span, x, y: above ? rect.top - 9 : rect.bottom + 9, above });
  }

  const hovered = hover && spans.find(span => span.id === hover.span.id);
  return <section className="monitor-surface monitor-timeline monitor-ledger" aria-label="多 Agent 时间轴">
    <header className="monitor-timeline-heading">
      <h3><Clock3 aria-hidden="true" />多 Agent 时间轴</h3>
      {(valid.length > 0 || (onFocusAgent && allLanes.length > 0)) && <div className="monitor-timeline-actions">
        {onFocusAgent && allLanes.length > 0 && <RoundedSelect aria-label="筛选时间轴成员" value={focusAgent ?? ''}
          onChange={(e) => { selectSpan(undefined); setIdentityLane(undefined); setHover(undefined); setLimit(12); onFocusAgent(e.target.value || undefined); }}>
          <option value="">全部成员</option>{allLanes.map(lane => <option key={lane.id} value={lane.id}>{lane.name}</option>)}
        </RoundedSelect>}
        <div className="monitor-view-switch" role="group" aria-label="时间轴视图">
          <button type="button" aria-pressed={view === 'chart'} onClick={() => { setHover(undefined); setView('chart'); }}><GanttChart aria-hidden="true" />泳道</button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => { setHover(undefined); setView('list'); }}><List aria-hidden="true" />列表</button>
        </div>
        {view === 'chart' && <div className="monitor-legend" aria-label="时间轴图例">
          <span><i className="monitor-legend-call" />调用</span><span><i className="monitor-legend-wait" />等待</span>
          <span><i className="monitor-legend-failure" />失败</span>
        </div>}
        <RoundedSelect aria-label="时间图谱范围" value={range} onChange={(event) => {
          setHover(undefined);
          setLimit(12);
          setRange(event.target.value === 'all' ? 'all' : 'recent');
        }}>
          <option value="recent">{live ? '最近 15 分钟' : '最后 15 分钟'}</option><option value="all">完整时间范围</option>
        </RoundedSelect>
        {view === 'chart' && <div className="monitor-timeline-zoom" aria-label="时间轴缩放">
          <button type="button" title="缩小时间轴" aria-label="缩小时间轴" disabled={zoom === 1} onClick={() => setZoom((value) => Math.max(1, value - .5))}><Minus /></button>
          <button type="button" title="放大时间轴" aria-label="放大时间轴" disabled={zoom === 3} onClick={() => setZoom((value) => Math.min(3, value + .5))}><Plus /></button>
          <button type="button" title="定位最新时间" aria-label="定位最新时间"
            onClick={() => scroll.current?.scrollTo({ left: scroll.current.scrollWidth, behavior: 'instant' })}><MoveRight /></button>
        </div>}
      </div>}
    </header>
    <div className="monitor-timeline-summary" aria-label="调用与依赖概览">
      {availability !== 'ready' ? <span role="status">{availability === 'loading' ? '正在读取调用记录…' : '调用记录暂不可用'}</span> : <>
      <span data-tone={runningCount ? 'active' : 'quiet'} title={activeNames || undefined}><i /><b className="monitor-active-copy">{runningCount ? runningCount + ' 个调用进行中' + activeSuffix : '暂无进行中的调用'}</b></span>
      {queuedCount > 0 && <span data-tone="blocked"><i />{queuedCount} 个调用排队</span>}
      <span data-tone="returned"><i />{returnedCount} 个调用已返回</span></>}
      {blockedCount > 0 && <span data-tone="blocked"><i />{blockedCount} 个节点等待依赖</span>}
    </div>
    {spans.length > 0 && view === 'list' && <div className="monitor-event-list" role="region" aria-label="按开始时间倒序排列的事件">
      <p className="monitor-event-caption">按开始时间倒序 · {events.length} 条记录</p>
      <ol>{events.slice(0, limit).map(({ span, lane }) => <li key={lane.id + ':' + span.id}>
        <button type="button" className="monitor-event" onFocus={() => selectSpan(span.id)} aria-pressed={span.id === selection?.span.id} onClick={() => openSpan(span)}>
          <time dateTime={new Date(span.start).toISOString()} title={tooltipTime(span.start)}>{formatClock(new Date(span.start).toISOString())}</time>
          <span className="monitor-event-info"><strong>{span.title}</strong><small>{lane.name} · {spanDuration(span)}</small></span>
          <MonitorStatus state={span.state} label={spanLabel(span)} />
        </button>
      </li>)}</ol>
      {events.length > limit && <button type="button" className="monitor-more-events" onClick={() => setLimit((value) => value + 12)}>显示更多记录（还有 {events.length - limit} 条）</button>}
    </div>}
    {hasChart && <div ref={scroll} className="monitor-chart-scroll" tabIndex={0} role="region" aria-label="调用时间泳道"
      onScroll={() => setHover(undefined)}>
      <div className="monitor-chart" style={{ width: (zoom * 100) + '%' }}>
        <div className="monitor-chart-row monitor-time-scale">
          <span className="monitor-lane-caption">成员 / 时间</span>
          <div className="monitor-track" ref={axis}>
            {ticks.map((tick, index) => labels.has(index) && <time title={tooltipTime(tick)} key={tick} dateTime={new Date(tick).toISOString()}
              data-edge={index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'none'} style={{ left: scale(tick) + '%' }}>
              {dated ? dateTicks.format(tick) : step >= 60_000 ? minuteTicks.format(tick) : formatClock(new Date(tick).toISOString())}
            </time>)}
          </div>
        </div>
        {lanes.map((lane) => {
          const plotted = lane.spans.map((span) => {
            const left = scale(Math.max(visibleStart, span.start));
            return { ...span, ...timelinePlacement(left, scale(span.end), trackWidth, span.end === span.start) };
          });
          return <div className="monitor-chart-row" key={lane.id} data-brand={lane.brand}>
            <button type="button" className="monitor-lane-label" title={lane.identity.details.join(' · ')}
              aria-label={lane.identity.primary + '，查看成员详情：' + lane.identity.details.join('，')}
              aria-expanded={identityLane === lane.id} aria-controls={identityLane === lane.id ? identityId : undefined}
              onClick={() => { setHover(undefined); setIdentityLane(previous => previous === lane.id ? undefined : lane.id); }}>
              <strong><i aria-hidden="true" />{lane.identity.primary}</strong>
              <small>{lane.identity.secondary && <span>{lane.identity.secondary}</span>}
                {(lane.identity.thinking || lane.model) && <span className="monitor-lane-thinking">思考 {lane.identity.thinking || '未记录'}</span>}
              </small>
            </button>
            <div className="monitor-track monitor-track-body">
              {ticks.map((tick) => <i className="monitor-tick-line" key={tick} style={{ left: scale(tick) + '%' }} />)}
              {current && <i className="monitor-now-line" title="当前时间" style={{ left: scale(now) + '%' }} />}
              {!plotted.length && <p className="monitor-no-span">此范围暂无调用</p>}
              {pack(plotted).map((track, index) => <div className="monitor-track-row" key={index}>
                {track.map((span) => <button type="button" key={span.id} className="monitor-span" data-state={span.state}
                  data-instant={span.end === span.start} data-hairline={span.end !== span.start && span.inkPixels < 1} aria-pressed={span.id === selection?.span.id}
                  aria-label={lane.name + ' · ' + span.title + ' · ' + spanLabel(span) + ' · ' + spanDuration(span)}
                  aria-describedby={hover?.span.id === span.id ? tooltipId : undefined}
                  style={{ left: span.left + '%', width: span.width + '%' }}
                  onPointerEnter={(event) => inspect(span, event.currentTarget)} onPointerLeave={() => setHover(undefined)}
                  onFocus={() => { setIdentityLane(undefined); setHover(undefined); selectSpan(span.id); }} onBlur={() => setHover(undefined)}
                  onKeyDown={(event) => { if (event.key === 'Escape') setHover(undefined); }}
                  onClick={() => openSpan(span)}>
                  <span className="monitor-span-mark" aria-hidden="true" style={{ left: span.inkLeft + '%', width: span.inkWidth + '%' }}>
                    {span.inkPixels >= 64 && <span>{span.inkPixels >= 152 ? spanLabel(span) + ' · ' : ''}{span.title}</span>}
                  </span>
                </button>)}
              </div>)}
            </div>
          </div>;
        })}
      </div>
    </div>}
    {shownIdentity && <div className="monitor-lane-inspector" id={identityId} role="region" aria-label="成员详情">
      <strong>{shownIdentity.identity.primary}</strong>
      {shownIdentity.identity.details.map(value => <span key={value}>{value}</span>)}
    </div>}
    {!directDetails && selection && !shownIdentity && <div className="monitor-span-selection" aria-label="所选时间记录">
      <div><small>所选记录 · {selection.lane.name}</small><strong>{selection.span.title}</strong></div>
      <dl><div><dt>开始</dt><dd>{tooltipTime(selection.span.start)}</dd></div>
        <div><dt>{selection.span.current ? '截至当前' : '结束'}</dt><dd>{selection.span.unknownEnd ? '未记录' : tooltipTime(selection.span.end)}</dd></div>
        <div><dt>{spanLabel(selection.span)}</dt><dd>{spanDuration(selection.span)}</dd></div></dl>
      {(selection.span.call || onNode) && <button type="button" onClick={() => openDetail(selection.span)}>{selection.span.call ? '查看调用日志' : '查看节点详情'} <MoveRight aria-hidden="true" /></button>}
    </div>}
    {availability === 'ready' && !spans.length && <p className="monitor-empty">{valid.length > 0 ? '最近 15 分钟没有记录，切换到完整时间范围查看历史。' : focusAgent ? '这位成员暂无可用的时间记录' : 'Agent 开始执行后显示时间记录'}</p>}
    {hover && hovered && createPortal(<div id={tooltipId} role="tooltip" className="monitor-tooltip" data-above={hover.above}
      style={{ left: hover.x, top: hover.y }}>
      <strong>{hovered.title}</strong>
      <span>{spanLabel(hovered)} · {spanDuration(hovered)}
        {hovered.model && ' · ' + modelConnection(hovered.model, modelPresentation(hovered.model).name)}</span>
      <ReasoningBadge value={hovered.call?.reasoning} />
      <span>开始 {tooltipTime(hovered.start)}</span>
      {!hovered.current && <span>结束 {hovered.unknownEnd ? '未记录' : tooltipTime(hovered.end)}</span>}
      {hovered.detail && <p>{hovered.detail}</p>}
    </div>, document.body)}
  </section>;
}
