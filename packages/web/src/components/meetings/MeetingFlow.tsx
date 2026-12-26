import { ArrowDownRight, ArrowUpRight, Download, FileText, FolderOutput, RotateCcw, UsersRound, Waypoints } from 'lucide-react';
import { useRef, useState } from 'react';
import { formatClock, formatDuration } from '../../lib/format';
import type { AgentProfile } from '../../types/agent';
import type { AgentInterval, MeetingTurnDecision, MeetingView } from '../../types/operations';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { modelLabel } from '../agents/AgentModelField';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { MonitorConnections } from '../monitor/MonitorConnections';
import { MonitorOutlets } from '../monitor/MonitorOutlets';
import { MonitorStatus } from '../monitor/MonitorStatus';
import { MonitorTimeline } from '../monitor/MonitorTimeline';
import { brandOf, type MonitorAgent, type MonitorState } from '../monitor/monitor-data';
import { Button } from '../ui/Button';
import { phaseTitles } from './FocusedReviewPanel';
import '../monitor/monitor.css';

export type MeetingSpeaker = 'host' | `role:${string}`;
export const isMeetingHost = (turn: AgentInterval) => turn.speakerKind ? turn.speakerKind === 'host' : turn.lane === '主持人';

const stateLabels: Record<AgentInterval['status'], string> = {
  running: '进行中', completed: '已返回', interrupted: '已暂停', failed: '调用失败',
};
const callState = (turn?: AgentInterval): MonitorState => turn?.skipped ? 'interrupted' :
  turn?.status === 'running' && turn.queue ? 'waiting' : turn?.status ?? 'pending';
const callLabel = (turn: AgentInterval) => turn.skipped ? '已跳过' : turn.status === 'running' && turn.queue
  ? turn.queue.reason === 'model' ? '等待模型名额' : '等待全局名额' : stateLabels[turn.status];

// Call labels often repeat the whole role name already printed next to them.
export function callSubject(title: string, owner: string) {
  const suffix = ' · ' + owner;
  return title.endsWith(suffix) && title.length > suffix.length ? title.slice(0, -suffix.length) : title;
}

export function MeetingFlow({ room, catalogue, intervals, speaker, picked, onSpeaker, onTurn, onDecision, onDelivery, onReview, stale = false }: {
  room: MeetingView;
  catalogue: AgentProfile[];
  intervals: AgentInterval[];
  speaker: MeetingSpeaker | null;
  picked: string | null;
  onSpeaker: (voice: MeetingSpeaker) => void;
  onTurn: (id: string) => void;
  onDecision: (id: string, decision: MeetingTurnDecision) => Promise<void>;
  onDelivery: () => void;
  onReview: () => void;
  stale?: boolean;
}) {
  const topology = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string>();
  const [deciding, setDeciding] = useState<string>();
  const [error, setError] = useState('');
  const live = intervals.filter((turn) => callState(turn) === 'running');
  const inProgress = room.status === 'running' || room.status === 'organizing' || live.length > 0;
  const waiting = intervals.filter((turn) => turn.canRetry).length;
  const queued = intervals.filter((turn) => callState(turn) === 'waiting').length;
  const host = catalogue.find((agent) => agent.id === room.host.agentId);
  const hostLabel = host?.label ?? room.host.agentId;

  const hostCalls = intervals.filter(isMeetingHost);
  const latestHost = hostCalls.find((turn) => turn.status === 'running') ?? hostCalls[0];
  const hostModel = latestHost?.model ?? room.host.model ?? host?.defaultModel;
  const round = room.reviewRounds?.at(-1);
  const review = room.focused;
  const currentRound = review?.number ?? round?.number;
  const roundTurns = (calls: AgentInterval[]) => {
    const latest = calls.filter((turn) => !currentRound || turn.round === currentRound).slice(0, 1);
    return calls.filter((turn) => turn.canRetry || turn.status === 'running' || latest.includes(turn)).reverse();
  };
  const roles = room.roles.map((role) => {
    const profile = catalogue.find((agent) => agent.id === role.agentId);
    const calls = intervals.filter((turn) => !isMeetingHost(turn) && turn.lane === role.name);
    const current = roundTurns(calls);
    const latest = current.find(turn => turn.status === 'running' && !turn.skipped) ?? current.at(-1);
    return { role, calls, current, latest, profile, brand: brandOf(role.agentId), model: latest?.model ?? role.model ?? profile?.defaultModel };
  });
  const lanes: MonitorAgent[] = [
    ...roles.map(({ role, calls, latest, brand, model }) => ({
      id: 'role:' + role.name, label: role.name, brand, model, tasks: [], calls,
      state: callState(latest),
    })),
    { id: 'host', label: '主持人', brand: brandOf(room.host.agentId), model: hostModel,
      tasks: [], calls: hostCalls, state: callState(latestHost) },
  ];
  const selected = intervals.find((turn) => turn.id === picked);
  const runningSummary = room.status === 'running' && (review?.phase === 'revision' ||
    callState(latestHost) === 'running' && latestHost?.title === '汇总会议方案');
  const reportState = runningSummary ? 'running' : room.reportStale ? 'waiting' : room.report ? 'completed' : 'pending';
  const decision = round?.decision;
  const moderating = room.status === 'running' && round?.phase === 'moderating';
  const reviewState = review ? review.outcome === 'unresolved' ? 'waiting' : review.outcome ? 'completed' :
    room.status === 'running' ? 'running' : 'pending' :
    moderating || room.status === 'running' && round?.phase === 'review' ? 'running' :
    decision?.outcome === 'needs_human' || decision?.outcome === 'unresolved' ? 'waiting' : decision ? 'completed' : 'pending';

  async function decide(turnId: string, decision: MeetingTurnDecision) {
    if (stale) return;
    setDeciding(turnId);
    setError('');
    try { await onDecision(turnId, decision); }
    catch (failure) { setError((failure as Error).message); }
    finally { setDeciding(undefined); }
  }

  function retryActions(turn: AgentInterval) {
    if (!turn.canRetry) return null;
    return <div className="space-y-1 px-3 pb-2">
      {turn.error && <p className="break-words text-[11px] text-muted">{turn.error}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <Button size="sm" variant="secondary" disabled={stale || Boolean(deciding)} aria-label={'重试 ' + turn.title}
          onClick={() => void decide(turn.id, 'retry')}><RotateCcw className="size-3.5" />重试</Button>
        <Button size="sm" variant="ghost" disabled={stale || Boolean(deciding)} aria-label={'跳过 ' + turn.title}
          onClick={() => void decide(turn.id, 'skip')}>跳过</Button>
      </div>
    </div>;
  }

  return <section className="run-monitor meeting-monitor" aria-label="会议编排">
    <header className="monitor-header">
      <div>
        <h2><Waypoints aria-hidden="true" />会议编排</h2>
        <p className="monitor-live" data-meeting-monitor-state={stale ? 'stale' : 'current'}>
          <span data-live={!stale && live.length > 0} aria-hidden="true" />
          {stale ? '上次记录 · 当前状态未确认' : review ? phaseTitles[review.phase] : room.round ? '第 ' + room.round + ' 轮' : '会议状态'}
          {' · '}{live.length + queued > 0
            ? [live.length && live.length + ' 项调用进行中', queued && queued + ' 项排队'].filter(Boolean).join(' · ')
            : waiting ? '等待处理失败调用'
              : room.status === 'paused' ? '等待人工决定或继续' : room.report ? '方案已落盘' : inProgress ? '正在调度' : '待讨论'}
          {waiting > 0 && ' · ' + waiting + ' 项待重试或跳过'}
        </p>
        {intervals.length > 0 && <p className="monitor-muted mt-1 text-[11px]">耗时从调度计起，可能包含排队等待。</p>}
      </div>
    </header>
    {error && <p role="alert" className="px-3 pb-2 text-xs text-danger">{error}</p>}
    <div ref={topology} className="monitor-topology"
      onPointerOver={(event) => setFocused((event.target as Element).closest<HTMLElement>('[data-flow-row]')?.dataset.flowRow)}
      onPointerLeave={() => setFocused(undefined)}>
      <MonitorConnections topology={topology} selected={speaker ?? undefined} focused={focused} />
      <section className="monitor-agents" aria-label="会议角色">
        <header className="monitor-section-heading"><h3><UsersRound aria-hidden="true" />执行角色</h3><span>{roles.length} 位</span></header>
        <div className="monitor-agent-list" role="region" tabIndex={0} aria-label="角色与本轮调用">
          {roles.map(({ role, current, latest, profile, model, brand }) => {
            const clientLabel = latest?.agentLabel ?? profile?.label ?? (role.agentId || '待分配客户端');
            const connection = [clientLabel, model && modelLabel(model)].filter(Boolean).join(' · ');
            const voice = `role:${role.name}` as const;
            return <article className="monitor-agent-card" key={role.name} data-brand={brand} data-agent-port={voice}
              data-selected={speaker === voice} data-state={callState(latest)}>
              <button className="monitor-agent-top agent-brand-surface" data-agent-tone={agentTone(latest?.agentId ?? role.agentId)} type="button" onClick={() => onSpeaker(voice)} aria-label={'查看' + role.name + '的发言'}>
                <AgentAvatar agentId={latest?.agentId ?? role.agentId} src={latest?.agentLogo ?? (latest && latest.agentId !== role.agentId ? undefined : profile?.logo)} label={latest?.agentLabel ?? profile?.label ?? role.name} />
                <strong className="meeting-flow-role" title={role.name}>{role.name}</strong>
                <MonitorStatus withIcon receiving={Boolean(latest?.progress?.trim())} state={callState(latest)}
                  label={latest ? callLabel(latest) : role.agentId ? '待命' : '待配置'} />
                <span className="meeting-flow-meta"><span className="meeting-flow-client" title={connection}>{connection}</span><ReasoningBadge value={latest?.reasoning} /></span>
                <span className="sr-only">{role.positioning ?? role.responsibility}</span>
              </button>
              <div className="monitor-agent-jobs">
                {current.map((turn) => <div key={turn.id} className="border-b border-line last:border-b-0">
                  <button type="button" className="monitor-agent-job-row"
                  data-flow-row={'meeting:' + turn.id} data-state={callState(turn)} data-brand={brand} onClick={() => onTurn(turn.id)} title={turn.title}>
                  <span className="monitor-agent-job-name" title={turn.title + ' · ' + role.responsibility}>
                    {callSubject(turn.title,role.name)}{role.responsibility && ' · ' + role.responsibility.split(/[。；\n]/u)[0]}
                  </span>
                  {current.length > 1 && <MonitorStatus receiving={Boolean(turn.progress?.trim())} state={callState(turn)} label={callLabel(turn)} />}
                  <span className="monitor-port monitor-port-source" data-flow-start={'meeting:' + turn.id} aria-hidden="true" />
                  </button>
                  {retryActions(turn)}
                </div>)}
                {!current.length && <p className="monitor-empty" title={role.responsibility}>{role.responsibility}</p>}
              </div>
            </article>;
          })}
          {roles.length === 0 && <p className="monitor-empty">等待分配角色</p>}
        </div>
      </section>

      <section className="monitor-center" aria-label="主持与调度">
        <header className="monitor-section-heading"><h3><Waypoints aria-hidden="true" />主持与调度</h3></header>
        <div className="monitor-surface monitor-coordinator">
          <div className="monitor-coordinator-head agent-brand-surface" data-agent-tone={agentTone(latestHost?.agentId ?? room.host.agentId)}>
            <button type="button" className="monitor-coordinator-open" onClick={() => onSpeaker('host')} aria-label="主持人发言">
              <span className="monitor-coordinator-identity" data-brand={brandOf(room.host.agentId)}>
                <AgentAvatar agentId={latestHost?.agentId ?? room.host.agentId} src={latestHost?.agentLogo ?? (latestHost && latestHost.agentId !== room.host.agentId ? undefined : host?.logo)} label={latestHost?.agentLabel ?? hostLabel} />
                <span><strong>{latestHost?.agentLabel ?? hostLabel}</strong><span>{hostModel ? modelLabel(hostModel) : '主持人'}</span><ReasoningBadge value={latestHost?.reasoning} /></span>
              </span>
              <ArrowUpRight aria-hidden="true" />
            </button>
            {latestHost?.status === 'running' && <MonitorStatus withIcon receiving={Boolean(latestHost.progress?.trim())} state={callState(latestHost)} label={callLabel(latestHost)} />}
          </div>
          <div className="monitor-objective">
            <p className="monitor-muted">会议议题</p><h4 title={room.agenda}>{room.agenda}</h4>
          </div>
          <header className="monitor-task-heading"><h4>发言与复核</h4></header>
          <div className="monitor-task-list" role="region" tabIndex={0} aria-label="会议调用">
            {roles.flatMap(({ role, brand, current }) => current.map((turn) => <button key={turn.id} type="button" className="monitor-task"
              data-state={callState(turn)} data-brand={brand} data-flow-row={'meeting:' + turn.id} onClick={() => onTurn(turn.id)}>
              <span className="monitor-port monitor-port-target" data-flow-end={'meeting:' + turn.id} aria-hidden="true" />
              <span className="monitor-task-description"><strong title={turn.title}>{callSubject(turn.title, role.name)}</strong>
                <span className="monitor-task-owner" title={role.name}>{role.name}</span></span>
              <MonitorStatus receiving={Boolean(turn.progress?.trim())} state={callState(turn)} label={callLabel(turn)} />
            </button>))}
            {roundTurns(hostCalls).map((turn) => <div key={turn.id} className="border-b border-line last:border-b-0">
              <button type="button" className="monitor-task"
              data-state={callState(turn)} onClick={() => onTurn(turn.id)}><span className="monitor-port monitor-port-target" aria-hidden="true" />
              <span className="monitor-task-description"><strong title={turn.title}>{turn.title}</strong><span className="monitor-task-owner">主持人</span></span>
              <MonitorStatus receiving={Boolean(turn.progress?.trim())} state={callState(turn)} label={callLabel(turn)} />
              </button>
              {retryActions(turn)}
            </div>)}
            {!roles.some(({ current }) => current.length) && !roundTurns(hostCalls).length && <p className="monitor-empty">等待成员发言</p>}
          </div>
          <MonitorOutlets filesLabel="方案文件" reportsLabel="复核报告" onOpen={(kind) => kind === 'files' ? onDelivery() : onReview()} />
        </div>
      </section>

      <section className="monitor-deliveries" aria-label="方案与复核报告">
        <header className="monitor-section-heading"><h3><FolderOutput aria-hidden="true" />方案与报告</h3></header>
        <div className="monitor-delivery-grid">
          <section className="monitor-surface monitor-output" data-delivery-port="files" data-brand="blue" data-state={reportState}>
            <header className="monitor-delivery-heading" data-flow-row="files">
              <span className="monitor-port monitor-port-target" data-flow-end="files" aria-hidden="true" />
              <h4><FileText aria-hidden="true" />方案文件</h4>
              <MonitorStatus state={reportState} label={reportState === 'completed' ? '已落盘' : reportState === 'waiting' ? '待更新' : undefined} />
            </header>
            {room.report ? <div className="monitor-file-switch">
              <button type="button" onClick={onDelivery}><span className="font-semibold text-accent">阅读项目计划书</span></button>
              <a href={'/api/meetings/' + encodeURIComponent(room.id) + '/report'} aria-label="下载会议方案" className="p-1 text-accent"><Download className="size-3.5" /></a>
            </div> : <p className="monitor-empty">{runningSummary ? '正在整理方案' : '等待汇总'}</p>}
          </section>
          <section className="monitor-surface monitor-reports" data-delivery-port="reports" data-brand="teal" data-state={reviewState}>
            <header className="monitor-delivery-heading" data-flow-row="reports">
              <span className="monitor-port monitor-port-target" data-flow-end="reports" aria-hidden="true" />
              <h4><FileText aria-hidden="true" />复核报告</h4>
              <MonitorStatus state={reviewState} label={reviewState === 'waiting' ? '有待决事项' : undefined} />
            </header>
            {review ? <button type="button" className="monitor-log" onClick={onReview}>
              <span>{review.outcome === 'converged' ? '已达到交接条件' : review.outcome ? '查看有条件交付与待确认事项' : phaseTitles[review.phase]}</span>
              <span className="flex items-center gap-1 text-accent"><ArrowDownRight className="size-3.5" />
                {review.openIssueIds?.length ?? review.issues?.length ?? 0} 项待确认 · {review.checks.length} 项差异复验
              </span>
            </button> : decision ? <button type="button" className="monitor-log" onClick={onReview}>
              <span>{decision.reason}</span>
              <span className="flex items-center gap-1 text-accent"><ArrowDownRight className="size-3.5" />
                {decision.support} 票支持 · 门槛 {decision.required} 票
              </span>
            </button> : <p className="monitor-empty">{moderating ? '主持模型正在评估共识与预算' : reviewState === 'running' ? '角色正在独立复核' : '等待复核结果'}</p>}
          </section>
        </div>
      </section>
    </div>
    <MonitorTimeline agents={lanes} live={inProgress && !stale} picked={picked ?? undefined} onCall={(turn) => onTurn(turn.id)} />
    {selected && <p className="mt-2 flex flex-wrap gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[11px] text-muted">
      <span className="font-medium text-ink">{selected.title}</span><time dateTime={selected.startedAt}>{formatClock(selected.startedAt)}</time>
      <span>{callLabel(selected)}</span>
      {selected.finishedAt && <span>{formatDuration(Date.parse(selected.finishedAt) - Date.parse(selected.startedAt))}</span>}
      <ReasoningBadge value={selected.reasoning} />
      {(selected.error || selected.progress) && <span className="break-words">{selected.error || selected.progress}</span>}
    </p>}
  </section>;
}
