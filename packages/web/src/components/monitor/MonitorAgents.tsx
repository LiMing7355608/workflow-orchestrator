import { ChevronRight, Clock3, GanttChart, LocateFixed, ScrollText, UsersRound } from 'lucide-react';
import { useId, useRef, useState, useMemo, useEffect } from 'react';
import { latestRunningIndex, locateTask, useTaskChain } from './TaskChainSync';
import type { AgentInterval } from '../../types/operations';
import { agentTone } from '../agents/AgentIdentity';
import { ClientSource, ModelMark } from '../agents/ModelIdentity';
import { modelConnection, modelPresentation } from '../../lib/model-presentation';
import { ReasoningBadge, ReasoningStrength } from '../agents/ReasoningBadge';
import { useMonitorClock } from '../../lib/monitor-clock';
import { formatDuration } from '../../lib/format';
import { callLabel, callState, indexExecutionCalls, memberLabel, monitorWaitKind, type MonitorAgent, type MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';
import './monitor-agent-presentation.css';

export function MonitorAgents({ fleetCompact=false, confirmedActive, agents, coordinationCalls, selected, now, onTimeline, onOpen, onTask, onCall }: {
  fleetCompact?: boolean; confirmedActive?: ReadonlySet<string>;
  agents: MonitorAgent[]; coordinationCalls: AgentInterval[]; selected?: string; now?: number;
  onTimeline?: (id: string) => void;
  onOpen: (agent: MonitorAgent) => void; onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void;
}) {
  const sync = useTaskChain();
  const scope = useId();
  const [local, setLocal] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const overrides = sync?.overrides ?? local;
  const setOverrides = sync?.setOverrides ?? setLocal;
  const reveal = useRef<string>();
  const orderRef=useRef<string[]>([]);
  const roster=useMemo(()=>{
    if(!fleetCompact)return agents;
    // Canonical real-member order never rotates via React. The linked reel
    // moves those same unique DOM seats around its visual circumference.
    const existing=new Map(orderRef.current.map((id,i)=>[id,i]));
    if(existing.size&&agents.some(agent=>existing.has(agent.id)))return [...agents].sort((a,b)=>(existing.get(a.id)??Infinity)-(existing.get(b.id)??Infinity));
    const rank=(x:MonitorAgent)=>x.tasks.some(t=>confirmedActive?.has(t.id))?0:x.state==='running'?1:2;
    return [...agents].sort((a,b)=>rank(a)-rank(b));
  },[agents,confirmedActive,fleetCompact]);
  useEffect(()=>{orderRef.current=roster.map(a=>a.id);},[roster]);
  const withJobs = agents.filter(agent => agent.tasks.length || coordinationCalls.some(call => agent.calls.includes(call)));
  const active = new Set(withJobs.filter(agent => agent.tasks.some(task => task.state === 'running') ||
    coordinationCalls.some(call => agent.calls.includes(call) && callState(call) === 'running')).map(agent => agent.id));
  const isOpen = (agent: MonitorAgent) => overrides.get(agent.id) ?? (sync?.paused
    ? sync.paused.get(agent.id) ?? false
    : fleetCompact && withJobs.length>2 ? false : active.size ? active.has(agent.id) : withJobs.length <= 2 || agent === withJobs[0]);
  const allClosed = withJobs.length > 0 && !withJobs.some(isOpen);
  function toggleAll() {
    if (sync?.currentId) sync.pause();
    setOverrides(new Map(withJobs.map(agent => [agent.id, allClosed])));
  }
  const running = agents.filter((agent) => agent.state === 'running').length;
  const confirmed=agents.filter(a=>a.tasks.some(t=>confirmedActive?.has(t.id))).length;
  return <section className={'monitor-agents'+(fleetCompact?' monitor-floating-fleet':'')} aria-label="Agent 集群">
    <header className="monitor-section-heading">
      <h3><UsersRound aria-hidden="true" />Agent 集群</h3>
      <div className="monitor-agent-tools">
        <span className="monitor-fleet-count">{running >0&&(!fleetCompact||confirmed<2) && <b>{running} 位运行中</b>}{fleetCompact ? agents.length + ' 位' : '共 ' + agents.length + ' 位'}</span>
        {fleetCompact&&confirmed>1&&<span className="monitor-fleet-parallel" title={confirmed+" 位有实际并行调用"}>{confirmed} 并行</span>}
        {sync?.currentId && <button type="button" className="monitor-agent-locate" onClick={sync.resume}
          title={fleetCompact?'定位当前成员并恢复自动跟随':'展开当前模型的任务并恢复自动跟随'}>
          <LocateFixed aria-hidden="true" />{fleetCompact?"定位":"定位当前"}
        </button>}
        {withJobs.length > 1 && <button type="button" className="monitor-agent-fold-all" onClick={toggleAll}>
          {fleetCompact ? (allClosed ? "全部展开" : "全部折叠") : (allClosed ? '展开全部任务' : '折叠全部任务')}
        </button>}
      </div>
    </header>
    <div className="monitor-agent-list" role="region" aria-label={sync?.floatingWheel ? "Agent 集群滚轮，使用上下方向键循环浏览，Home 和 End 查首末成员" : "Agent 与分派任务"}
      data-agent-fleet="" data-wheel-list={sync?.floatingWheel ? "agent" : undefined} data-wheel-running={sync?.floatingWheel ? running>0 : undefined} tabIndex={agents.length > 1 ? 0 : undefined}
      {...sync?.fleetHandlers}>
      {roster.map((agent, index) => {
        const cli = agent.agentId ?? agent.id;
        const slots = [...new Set(agent.tasks.map(task => task.modelSlot ?? task.node?.modelSlot).filter(Boolean))];
        const model = modelPresentation(agent.model);
        const name = memberLabel(agent);
        const { state } = agent;
        // A waiting worker may have a blocked assignment but no queued CLI
        // call. Do not present that dependency as an ordinary capacity wait.
        const cardStatusLabel = agent.stageLabel ?? (state === 'waiting' &&
          agent.currentTask && monitorWaitKind(agent.currentTask.state,agent.currentTask.statusLabel) === 'dependency'
            ? agent.currentTask.statusLabel : undefined);
        const open = isOpen(agent);
        const client = modelConnection(agent.model, agent.label);
        const provider = model.qualifier && model.qualifier.toLowerCase() !== agent.label.toLowerCase() ? model.qualifier : undefined;
        const liveTasks=agent.tasks.filter(task=>confirmedActive?.has(task.id));
        const concurrent=liveTasks.length>0;
        const execution = indexExecutionCalls(agent.calls);
        const rows = agent.tasks.map((task) => {
          const type = task.node?.type;
          const call = !task.node?.externalReview && (type === 'implement' || type === 'review') ? execution.get(type + ':' + task.id) : undefined;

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
        const activeFocus=rows[latestRunningIndex(agent.tasks)]??coordination.find(row=>row.state==='running');
        const inspected = sync?.floatingWheel ? allRows.find(row => row.id === sync.wheelFocus.flow) : undefined;
        const focus=inspected??activeFocus??(fleetCompact?allRows.filter(row=>row.state==='completed'||row.state==='failed'||row.state==='interrupted').at(-1):undefined);
        // A collapsed card still has one real port for every concurrently active job.
        const additional = sync?.floatingWheel && !open ? allRows.filter(row => row !== focus &&
          (row === activeFocus || liveTasks.some(task => 'task:' + task.id === row.id))) : [];
        const parallel = fleetCompact?liveTasks.length:allRows.filter(row => row.state === 'running').length;
        const overflow = allRows.length > 4;
        const jobsId = scope + '-' + index;

        return <div key={agent.id} className="min-w-0" data-wheel-seat={sync?.floatingWheel ? agent.id : undefined} data-wheel-state={sync?.floatingWheel ? state : undefined}>
          <article className="monitor-agent-card" data-agent-port={agent.id} data-brand={agent.brand}
          data-state={state} data-wait-kind={monitorWaitKind(state,cardStatusLabel)} data-model-family={model.family} data-selected={selected === agent.id}
          data-concurrent={concurrent||undefined} data-fleet-role={fleetCompact ? Boolean(agent.roleLabel) : undefined}>
          <button className="monitor-agent-top agent-brand-surface" data-agent-tone={agentTone(cli)} type="button" onClick={() => onOpen(agent)} aria-label={'查看 ' + name + ' 的工作记录' + (cardStatusLabel ? ' · '+cardStatusLabel : '')} title={['查看 '+name+' 的工作记录',slots.length?'模型槽位：'+slots.join(' / '):undefined,
            agent.completedCoordination?'编排阶段已完成，历史失败调用仍保留在时间轴':undefined].filter(Boolean).join(' · ')}>
            <ModelMark raw={agent.model} />
            <span className="monitor-agent-identity">
              {agent.roleLabel && <strong className="monitor-agent-model monitor-role-label" data-meeting-role-id={agent.roleId} title={agent.roleLabel}>
                {agent.roleLabel}
              </strong>}
              <strong className={agent.roleLabel ? 'monitor-model-line model-name-label' : 'monitor-agent-model model-name-label'} title={model.title}>{model.name}</strong>
              {!fleetCompact && <>
                <ClientSource agentId={agent.agentId} label={client} className={agents[index - 1]?.agentId !== cli ? 'monitor-cli-heading' : undefined} />
                {slots.length > 0 && <span className="monitor-agent-slots" title={'模型槽位：' + slots.join(' / ')}>{slots.join(' / ')}</span>}
                <AgentReasoning agent={agent} />
              </>}
            </span>
            <MonitorStatus quietDependency withIcon state={state} label={cardStatusLabel} />
            <ScrollText className="monitor-agent-open" aria-hidden="true" />
          </button>
          {(focus || !fleetCompact && onTimeline && agent.calls.length > 0) && <div className="monitor-agent-activity">
            {focus && <button type="button" className="monitor-agent-current" data-current-task={focus.id}
              title={focus.title+' · '+focus.statusLabel}
              aria-label={'查看任务 · '+focus.title+' · '+focus.statusLabel+(parallel>1?' · '+parallel+' 项并行':'')}
              data-task-context={focus===activeFocus?'active':focus===inspected?'inspected':'receipt'}
              onClick={focus.onOpen} data-flow-row={fleetCompact&&!open?focus.id:undefined} aria-current={fleetCompact&&!open&&sync?.currentId===focus.id?'step':undefined} data-state={focus.state} data-wait-kind={monitorWaitKind(focus.state,focus.statusLabel)}>
              {fleetCompact&&!open&&<span className="monitor-port monitor-port-source" data-flow-start={focus.id} aria-hidden="true"/>}
              <span className="monitor-current-task-title">{focus.title}</span>
              {(focus.state!==state||monitorWaitKind(focus.state,focus.statusLabel)!==monitorWaitKind(state,cardStatusLabel))&&(monitorWaitKind(focus.state,focus.statusLabel)==='dependency'
                    ? <MonitorStatus quietDependency state={focus.state} label={focus.statusLabel}/>
                    : <span className="monitor-current-state-label">{focus.statusLabel}</span>)}
            </button>}
            {!fleetCompact && onTimeline && agent.calls.length > 0 && <button type="button" className="monitor-trace-link"
              onClick={() => onTimeline(agent.id)} aria-label={'在时间轴中定位 ' + name} title="查看调用时间轴">
              <GanttChart aria-hidden="true" />{!focus && '定位时间轴'}
            </button>}
          </div>}
          {additional.map(row => <div className="monitor-agent-activity monitor-wheel-extra" key={row.id}>
            <button type="button" className="monitor-agent-current" data-current-task={row.id} data-flow-row={row.id}
              data-state={row.state} data-wait-kind={monitorWaitKind(row.state,row.statusLabel)} data-agent-current={row===activeFocus||undefined} aria-current={sync?.currentId===row.id?'step':undefined}
              title={row.title+' · '+row.statusLabel} aria-label={'查看并行任务 · '+row.title+' · '+row.statusLabel} data-task-context="parallel" onClick={row.onOpen}>
              <span className="monitor-current-task-title">{row.title}</span><span className="monitor-port monitor-port-source" data-flow-start={row.id} aria-hidden="true"/>
            </button>
          </div>)}
          {fleetCompact && <>
            <div className="monitor-agent-facts">
              <div className="monitor-agent-source" data-model-source title={'来源 · ' + client}>
                <span className="sr-only monitor-source-key">来源</span>
                <span className="monitor-source-value">
                  <ClientSource agentId={agent.agentId} label={agent.label} className="monitor-source-client" />
                  {provider && <span className="monitor-source-provider">{' · ' + provider}</span>}
                </span>
              </div>
              <div className="monitor-agent-actions">
                <AgentReasoning agent={agent} />
                {onTimeline && agent.calls.length > 0 && <button type="button" className="monitor-trace-link"
                  onClick={() => onTimeline(agent.id)} aria-label={'在时间轴中定位 ' + name} title="查看调用时间轴">
                  <GanttChart aria-hidden="true" />
                </button>}
              </div>
            </div>
          </>}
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
                data-agent-current={activeFocus === row || undefined}
                data-state={row.state} data-wait-kind={monitorWaitKind(row.state,row.statusLabel)} data-brand={row.brand} onClick={row.onOpen} title={row.title}>
                <span className="monitor-agent-job-name" title={row.title}>{row.title}</span>
                <span className="monitor-agent-job-meta">
                  {start && (end || row.state === 'running' || row.call?.queue) &&
                    <MonitorDuration start={start} end={end} now={now} visible={open} />}
                  <MonitorStatus quietDependency state={row.state} label={row.statusLabel} />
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

function AgentReasoning({ agent }: { agent: MonitorAgent }) {
  const value = agent.reasoning;
  return <span className="monitor-agent-reasoning" data-reasoning-known={Boolean(value)}>
    {value ? <ReasoningBadge value={value} /> : <span className="reasoning-badge" title="没有可验证的思考档位记录"><ReasoningStrength /><span>思考 未记录</span></span>}
  </span>;
}

function MonitorDuration({ start, end, now, visible }: { start: string; end?: string; now?: number; visible: boolean }) {
  const clock = useMonitorClock(visible && now === undefined && !end);
  const elapsed = (end ? Date.parse(end) : now ?? clock) - Date.parse(start);
  if (!Number.isFinite(elapsed)) return null;
  return <span className="monitor-agent-time"><Clock3 aria-hidden="true" />{formatDuration(Math.max(0, elapsed))}</span>;
}
