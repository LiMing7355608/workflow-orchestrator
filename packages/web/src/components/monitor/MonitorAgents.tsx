import { ChevronRight, Clock3, GanttChart, MessageCircle, UsersRound } from 'lucide-react';
import { useId, useState } from 'react';
import { locateTask, useTaskChain } from './TaskChainSync';
import type { AgentInterval } from '../../types/operations';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { modelLabel } from '../agents/AgentModelField';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { formatDuration } from '../../lib/format';
import { callLabel, callState, indexExecutionCalls, memberLabel, type MonitorAgent, type MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';

export function MonitorAgents({ agents, coordinationCalls, selected, now, onTimeline, onOpen, onTask, onCall }: {
  agents: MonitorAgent[]; coordinationCalls: AgentInterval[]; selected?: string; now: number;
  onTimeline?: (id: string) => void;
  onOpen: (agent: MonitorAgent) => void; onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void;
}) {
  const sync = useTaskChain();
  const scope = useId();
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const withJobs = agents.filter(agent => agent.tasks.length || coordinationCalls.some(call => agent.calls.includes(call)));
  const allClosed = withJobs.length > 0 && withJobs.every(agent => closed.has(agent.id));
  function toggleJobs(id: string, open: boolean) {
    setClosed(previous => {
      if (previous.has(id) === !open) return previous;
      const next = new Set(previous);
      if (open) next.delete(id); else next.add(id);
      return next;
    });
  }
  const running = agents.filter((agent) => agent.state === 'running').length;
  return <section className="monitor-agents" aria-label="Agent 集群">
    <header className="monitor-section-heading">
      <h3><UsersRound aria-hidden="true" />Agent 集群</h3>
      <div className="monitor-agent-tools">
        <span className="monitor-fleet-count">{running > 0 && <b>{running} 位运行中</b>}共 {agents.length} 位</span>
        {withJobs.length > 1 && <button type="button" className="monitor-agent-fold-all"
          onClick={() => setClosed(new Set(allClosed ? [] : withJobs.map(agent => agent.id)))}>
          {allClosed ? '展开全部任务' : '折叠全部任务'}
        </button>}
      </div>
    </header>
    <div className="monitor-agent-list" role="region" aria-label="Agent 与分派任务"
      data-agent-fleet={agents.length > 4 ? '' : undefined} tabIndex={agents.length > 4 ? 0 : undefined}
      {...sync?.fleetHandlers}>
      {agents.map((agent, index) => {
        const cli = agent.agentId ?? agent.id;
        const slots = [...new Set(agent.tasks.map(task => task.node?.modelSlot).filter(Boolean))];
        const name = memberLabel(agent);
        const { currentCall, state } = agent;
        const model = agent.model && modelLabel(agent.model);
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
        const overflow = allRows.length > 4;
        const jobsId = scope + '-' + index;

        return <div key={agent.id} className="min-w-0">
          {agents[index - 1]?.agentId !== cli && <div className="monitor-cli-heading">{agent.label}</div>}
          <article className="monitor-agent-card" data-agent-port={agent.id} data-brand={agent.brand}
          data-state={state} data-selected={selected === agent.id}>
          <button className="monitor-agent-top agent-brand-surface" data-agent-tone={agentTone(cli)} type="button" onClick={() => onOpen(agent)} aria-label={'与 ' + name + ' 对话'} title={'与 ' + name + ' 对话'}>
            <AgentAvatar agentId={cli} src={agent.logo} label={agent.label} />
            <span className="monitor-agent-identity">
              <strong title={agent.model ?? agent.label}>{model || agent.label}</strong>
              <span>{[slots.join(' / '), model ? agent.label : currentCall ? '模型未记录' : '等待模型调用'].filter(Boolean).join(' · ')}</span>
              {agent.reasoning ? <ReasoningBadge value={agent.reasoning} /> : model && <span>思考 未记录</span>}
            </span>
            <MonitorStatus face state={state} label={agent.stageLabel} />
            <MessageCircle className="monitor-agent-open" aria-hidden="true" />
          </button>
          {onTimeline && agent.calls.length > 0 && <button type="button" className="monitor-trace-link"
            onClick={() => onTimeline(agent.id)} aria-label={'在时间轴中定位 ' + name}>
            <GanttChart aria-hidden="true" />定位时间轴 <span>{agent.calls.length} 次调用</span>
          </button>}
          {allRows.length > 0 && <details className="monitor-agent-disclosure" open={!closed.has(agent.id)}
            onToggle={event => {
              const { currentTarget: card } = event;
              toggleJobs(agent.id, card.open);
              if (card.open && sync?.following && sync.currentId) locateTask(card, sync.currentId, undefined, true);
            }}>
            <summary aria-controls={jobsId}>
              <ChevronRight aria-hidden="true" /><span>任务</span><b>{allRows.length}</b>
              {overflow && <span className="monitor-agent-scroll-hint">滚动查看</span>}
            </summary>
            <div id={jobsId} className="monitor-agent-jobs" tabIndex={overflow ? 0 : undefined}
              data-agent-chain={agent.id} data-following={sync?.following ?? true}
              role="region" aria-label={name + ' 的执行链'} {...sync?.handlers}>
            {allRows.map((row) => {
              const start = row.state === 'waiting' ? row.call?.queue?.queuedAt : row.call?.startedAt;
              const end = row.call?.finishedAt;
              const elapsed = start && (end || row.state === 'running' || row.call?.queue)
                ? formatDuration(Math.max(0, (end ? Date.parse(end) : now) - Date.parse(start))) : undefined;
              return <button type="button" className="monitor-agent-job-row" key={row.id} data-flow-row={row.id}
                aria-current={sync?.currentId === row.id ? 'step' : undefined}
                data-state={row.state} data-brand={row.brand} onClick={row.onOpen} title={row.title}>
                <span className="monitor-agent-job-name">{row.title}</span>
                <span className="monitor-agent-job-meta">
                  {elapsed ? <span className="monitor-agent-time"><Clock3 aria-hidden="true" />{elapsed}</span> : null}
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
