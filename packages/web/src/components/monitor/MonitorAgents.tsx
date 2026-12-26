import { ChevronRight, Clock3, GanttChart, LocateFixed, ScrollText, UsersRound } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { latestRunningIndex, locateTask, useTaskChain } from './TaskChainSync';
import type { AgentInterval } from '../../types/operations';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { useMonitorClock } from '../../lib/monitor-clock';
import { formatDuration } from '../../lib/format';
import { callLabel, callState, indexExecutionCalls, memberLabel, type MonitorAgent, type MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';

// Keep the provider visible when two endpoints expose the same model name.
function monitorModel(raw?: string) {
  if (!raw?.startsWith('[')) return raw;
  try {
    const parts: unknown = JSON.parse(raw);
    if (Array.isArray(parts) && parts.length && parts.every(id => typeof id === 'string')) return parts.join(' / ');
  } catch { /* Literal model IDs may also start with a bracket. */ }
  return raw;
}

type Usage = import('../../types/operations').TokenUsageView;
export function cardUsage(calls: AgentInterval[], rows: Map<string, Usage['rows'][number]>) {
  const ids = new Set(calls.map(c=>c.id));
  const reported = [...ids].flatMap(id=>{
    const count=rows.get(id)?.tokens?.total;
    return count===undefined ? [] : [count];
  });
  if(!reported.length) return 'Token 未上报';
  return reported.reduce((n,x)=>n+x,0).toLocaleString('en-US')+' Token'+
    (reported.length<ids.size ? ' · 部分上报' : '');
}

export function MonitorAgents({ usage, agents, coordinationCalls, selected, now, onTimeline, onOpen, onTask, onCall }: {
  usage?: Usage; agents: MonitorAgent[]; coordinationCalls: AgentInterval[]; selected?: string; now?: number;
  onTimeline?: (id: string) => void;
  onOpen: (agent: MonitorAgent) => void; onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void;
}) {
  const sync = useTaskChain();
  const usageRows = new Map(usage?.rows.map(row=>[row.id,row] as const));
  const scope = useId();
  const [local, setLocal] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const overrides = sync?.overrides ?? local;
  const setOverrides = sync?.setOverrides ?? setLocal;
  const reveal = useRef<string>();
  const withJobs = agents.filter(agent => agent.tasks.length || coordinationCalls.some(call => agent.calls.includes(call)));
  const active = new Set(withJobs.filter(agent => agent.tasks.some(task => task.state === 'running') ||
    coordinationCalls.some(call => agent.calls.includes(call) && callState(call) === 'running')).map(agent => agent.id));
  const isOpen = (agent: MonitorAgent) => overrides.get(agent.id) ?? (sync?.paused
    ? sync.paused.get(agent.id) ?? false
    : active.size ? active.has(agent.id) : withJobs.length <= 2 || agent === withJobs[0]);
  const allClosed = withJobs.length > 0 && !withJobs.some(isOpen);
  function toggleAll() {
    if (sync?.currentId) sync.pause();
    setOverrides(new Map(withJobs.map(agent => [agent.id, allClosed])));
  }
  const running = agents.filter((agent) => agent.state === 'running').length;
  return <section className="monitor-agents" aria-label="Agent 集群">
    <header className="monitor-section-heading">
      <h3><UsersRound aria-hidden="true" />Agent 集群</h3>
      <div className="monitor-agent-tools">
        <span className="monitor-fleet-count">{running > 0 && <b>{running} 位运行中</b>}共 {agents.length} 位</span>
        {sync?.currentId && <button type="button" className="monitor-agent-locate" onClick={sync.resume}
          title="展开当前模型的任务并恢复自动跟随">
          <LocateFixed aria-hidden="true" />定位当前
        </button>}
        {withJobs.length > 1 && <button type="button" className="monitor-agent-fold-all" onClick={toggleAll}>
          {allClosed ? '展开全部任务' : '折叠全部任务'}
        </button>}
      </div>
    </header>
    <div className="monitor-agent-list" role="region" aria-label="Agent 与分派任务"
      data-agent-fleet="" tabIndex={agents.length > 1 ? 0 : undefined}
      {...sync?.fleetHandlers}>
      {agents.map((agent, index) => {
        const cli = agent.agentId ?? agent.id;
        const slots = [...new Set(agent.tasks.map(task => task.modelSlot ?? task.node?.modelSlot).filter(Boolean))];
        const model = monitorModel(agent.model);
        const name = memberLabel({ ...agent, model });
        const { currentCall, state } = agent;
        const open = isOpen(agent);
        const client = model ? agent.label : currentCall ? '模型未记录' : '等待模型调用';
        const execution = indexExecutionCalls(agent.calls);
        const rows = agent.tasks.map((task) => {
          const type = task.node?.type;
          const call = type === 'implement' || type === 'review' ? execution.get(type + ':' + task.id) : undefined;

          return {
            id: 'task:' + task.id, brand: agent.brand, title: task.title,
            state: task.state, statusLabel: task.statusLabel,
            call, onOpen: () => onTask(task),
          };
        });
        const coordination = coordinationCalls.filter((call) => agent.calls.includes(call))
          .map((call) => ({
            id: 'call:' + call.id, brand: agent.brand, title: call.title,
            state: callState(call), statusLabel: callLabel(call), call,
            onOpen: () => onCall(call),
          }));
        const allRows = [...rows, ...coordination];
        const focus = rows[latestRunningIndex(agent.tasks)] ?? coordination.find(row => row.state === 'running');
        const parallel = allRows.filter(row => row.state === 'running').length;
        const overflow = allRows.length > 4;
        const jobsId = scope + '-' + index;

        return <div key={agent.id} className="min-w-0">
          <article className="monitor-agent-card" data-agent-port={agent.id} data-brand={agent.brand}
          data-state={state} data-selected={selected === agent.id}>
          <button className="monitor-agent-top agent-brand-surface" data-agent-tone={agentTone(cli)} type="button" onClick={() => onOpen(agent)} aria-label={'查看 ' + name + ' 的工作记录'} title={'查看 ' + name + ' 的工作记录'}>
            <AgentAvatar agentId={cli} src={agent.logo} label={agent.label} />
            <span className="monitor-agent-identity">
              {agent.roleLabel && <strong className="monitor-agent-model" data-meeting-role-id={agent.roleId} title={agent.roleLabel}>
                {agent.roleLabel}
              </strong>}
              <strong className={agent.roleLabel ? 'truncate text-xs font-medium' : 'monitor-agent-model'} title={agent.model ?? agent.label}>{model || agent.label}</strong>
              <span className={agents[index - 1]?.agentId !== cli ? 'monitor-cli-heading' : undefined}
                title={client}>{client}</span>
              {slots.length > 0 && <span className="monitor-agent-slots" title={'模型槽位：' + slots.join(' / ')}>{slots.join(' / ')}</span>}
              {agent.reasoning ? <ReasoningBadge value={agent.reasoning} /> : model && <span>思考 未记录</span>}
              {agent.calls.length>0 && <small className="monitor-card-usage">{cardUsage(agent.calls,usageRows)}</small>}
            </span>
            <MonitorStatus withIcon state={state} label={agent.stageLabel} />
            <ScrollText className="monitor-agent-open" aria-hidden="true" />
          </button>
          {(focus || onTimeline && agent.calls.length > 0) && <div className="monitor-agent-activity">
            {focus && <button type="button" className="monitor-agent-current" data-current-task={focus.id}
              title={focus.title} aria-label={'查看当前任务 · ' + focus.title} onClick={focus.onOpen}>
              <b>当前</b><span>{focus.title}</span>
              {parallel > 1 && <b title={parallel + ' 项并行'}>+{parallel - 1}</b>}
            </button>}
            {onTimeline && agent.calls.length > 0 && <button type="button" className="monitor-trace-link"
              onClick={() => onTimeline(agent.id)} aria-label={'在时间轴中定位 ' + name} title="定位时间轴">
              <GanttChart aria-hidden="true" />{!focus && '定位时间轴'} <span>{agent.calls.length} 次调用</span>
            </button>}
          </div>}
          {allRows.length > 0 && <details className="monitor-agent-disclosure" open={open}
            onToggle={event => {
              const card = event.currentTarget;
              if (!card.open || reveal.current !== agent.id) return;
              reveal.current = undefined;
              // Manual disclosure also works when automatic following is paused.
              locateTask(card, focus?.id ?? allRows[0]!.id);
            }}>
            <summary aria-controls={jobsId} aria-label={(open ? '收起' : '展开') + ' ' + name + ' 的 ' + allRows.length + ' 项任务'}
              onClick={event => {
                // Keep native summary keyboard activation, but only user clicks
                // become overrides: automatic opens must not pin stale cards.
                event.preventDefault();
                if (sync?.currentId) sync.pause();
                reveal.current = open ? undefined : agent.id;
                setOverrides(previous => new Map(previous).set(agent.id, !open));
              }}>
              <ChevronRight aria-hidden="true" /><span>{open ? '收起' : '展开'}子任务</span><b>{allRows.length}</b>
              {overflow && <span className="monitor-agent-scroll-hint">滚动查看</span>}
            </summary>
            <div id={jobsId} className="monitor-agent-jobs" tabIndex={overflow ? 0 : undefined}
              data-agent-chain={agent.id} data-following={sync?.following ?? true}
              role="region" aria-label={name + ' 的执行链'} {...sync?.handlers}>
            {allRows.map((row) => {
              const start = row.state === 'waiting' ? row.call?.queue?.queuedAt : row.call?.startedAt;
              const end = row.call?.finishedAt;
              return <button type="button" className="monitor-agent-job-row" key={row.id} data-flow-row={row.id}
                aria-current={sync?.currentId === row.id ? 'step' : undefined}
                data-agent-current={focus === row || undefined}
                data-state={row.state} data-brand={row.brand} onClick={row.onOpen} title={row.title}>
                <span className="monitor-agent-job-name" title={row.title}>{row.title}</span>
                <span className="monitor-agent-job-meta">
                  {start && (end || row.state === 'running' || row.call?.queue) &&
                    <MonitorDuration start={start} end={end} now={now} visible={open} />}
                  <MonitorStatus state={row.state} label={row.statusLabel} />
                </span>
                <span className="monitor-port monitor-port-source" data-flow-start={row.id} aria-hidden="true" />
              </button>;
            })}

            </div>
          </details>}
        </article></div>;
      })}

      {agents.length === 0 && <p className="monitor-empty">等待分派 Agent</p>}
    </div>
  </section>;
}

function MonitorDuration({ start, end, now, visible }: { start: string; end?: string; now?: number; visible: boolean }) {
  const clock = useMonitorClock(visible && now === undefined && !end);
  const elapsed = (end ? Date.parse(end) : now ?? clock) - Date.parse(start);
  if (!Number.isFinite(elapsed)) return null;
  return <span className="monitor-agent-time"><Clock3 aria-hidden="true" />{formatDuration(Math.max(0, elapsed))}</span>;
}
