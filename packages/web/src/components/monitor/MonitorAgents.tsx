import { Clock3, GanttChart, MessageCircle, UsersRound } from 'lucide-react';
import { useState } from 'react';
import type { AgentInterval } from '../../types/operations';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { modelLabel } from '../agents/AgentModelField';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { formatDuration } from '../../lib/format';
import type { MonitorAgent, MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';

export function MonitorAgents({ agents, coordinationCalls, selected, now, onTimeline, onOpen, onTask, onCall }: {
  agents: MonitorAgent[]; coordinationCalls: AgentInterval[]; selected?: string; now: number;
  onTimeline?: (id: string) => void;
  onOpen: (agent: MonitorAgent) => void; onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void;
}) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [agentLimit, setAgentLimit] = useState(5);
  const running = agents.filter((agent) => agent.state === 'running').length;
  return <section className="monitor-agents" aria-label="Agent 集群">
    <header className="monitor-section-heading">
      <h3><UsersRound aria-hidden="true" />Agent 集群</h3>
      <span className="monitor-fleet-count">{running > 0 && <b>{running} 位运行中</b>}共 {agents.length} 位</span>
    </header>
    <div className="monitor-agent-list" role="region" aria-label="Agent 与分派任务">
      {agents.slice(0,agentLimit).map((agent) => {
        const { currentCall, state } = agent;
        const model = agent.model && modelLabel(agent.model);
        const rows = agent.tasks.map((task) => {
          const call = agent.calls.find((entry) => entry.nodeId === task.id);
          const active = call?.status === 'running';
          return {
            id: 'task:' + task.id, brand: agent.brand, title: task.title,
            state: active ? 'running' as const : task.state === 'running' ? 'pending' as const : task.state,
            statusLabel: active ? '运行中' : task.state === 'running' ? '调度中' : task.statusLabel,
            call, onOpen: () => onTask(task),
          };
        });
        const coordination = coordinationCalls.filter((call) => call.agentId === agent.id)
          .map((call) => ({
            id: 'call:' + call.id, brand: agent.brand, title: call.title,
            state: call.status, statusLabel: call.status === 'completed' ? '已返回' : undefined, call,
            onOpen: () => onCall(call),
          }));
        const allRows = [...rows, ...coordination];
        const rowLimit = limits[agent.id] ?? 3;
        return <article className="monitor-agent-card" data-agent-port={agent.id} data-brand={agent.brand}
          data-state={state} data-selected={selected === agent.id} key={agent.id}>
          <button className="monitor-agent-top agent-brand-surface" data-agent-tone={agentTone(agent.id)} type="button" onClick={() => onOpen(agent)} aria-label={'与 ' + agent.label + ' 对话'} title={'与 ' + agent.label + ' 对话'}>
            <AgentAvatar agentId={agent.id} src={agent.logo} label={agent.label} />
            <span className="monitor-agent-identity">
              <strong title={agent.label}>{agent.label}</strong>
              <span title={model}>{model || (currentCall ? '模型未记录' : '等待模型调用')}</span>
              <ReasoningBadge value={currentCall?.reasoning} />
            </span>
            <MonitorStatus state={state} label={agent.stageLabel} />
            <MessageCircle className="monitor-agent-open" aria-hidden="true" />
          </button>
          {onTimeline && agent.calls.length > 0 && <button type="button" className="monitor-trace-link"
            onClick={() => onTimeline(agent.id)} aria-label={'在时间轴中定位 ' + agent.label}>
            <GanttChart aria-hidden="true" />定位时间轴 <span>{agent.calls.length} 次调用</span>
          </button>}
          {(rows.length > 0 || coordination.length > 0) && <div className="monitor-agent-jobs">
            {allRows.slice(0,rowLimit).map((row) => {
              const start = row.call?.startedAt;
              const end = row.call?.finishedAt;
              const elapsed = start && (end || row.state === 'running')
                ? formatDuration(Math.max(0, (end ? Date.parse(end) : now) - Date.parse(start))) : undefined;
              return <button type="button" className="monitor-agent-job-row" key={row.id} data-flow-row={row.id}
                data-state={row.state} data-brand={row.brand} onClick={row.onOpen} title={row.title}>
                <span className="monitor-agent-job-name">{row.title}</span>
                <span className="monitor-agent-job-meta">
                  {elapsed ? <span className="monitor-agent-time"><Clock3 aria-hidden="true" />{elapsed}</span> : null}
                  <MonitorStatus state={row.state} label={row.statusLabel} />
                </span>
                <span className="monitor-port monitor-port-source" data-flow-start={row.id} aria-hidden="true" />
              </button>;
            })}
            {allRows.length > rowLimit && <button type="button" className="monitor-reveal monitor-reveal-port" data-brand={agent.brand}
              onClick={() => setLimits((current) => ({ ...current, [agent.id]: (current[agent.id] ?? 3) + 6 }))}>
              显示更多任务（{allRows.length - rowLimit}）
              <span className="monitor-port monitor-port-source" data-flow-start-group={JSON.stringify(allRows.slice(rowLimit).map(row => row.id))} aria-hidden="true" />
            </button>}
          </div>}
        </article>;
      })}
      {agents.length > agentLimit && <button type="button" className="monitor-reveal monitor-reveal-port monitor-agent-overflow"
        onClick={() => setAgentLimit((visible) => visible + 5)}>
        显示更多成员（{agents.length - agentLimit}）
        <span className="monitor-port monitor-port-source" aria-hidden="true"
          data-flow-start-group={JSON.stringify(agents.slice(agentLimit).flatMap(agent => [
            ...agent.tasks.map(task => 'task:' + task.id),
            ...coordinationCalls.filter(call => call.agentId === agent.id).map(call => 'call:' + call.id),
          ]))} />
      </button>}
      {agents.length === 0 && <p className="monitor-empty">等待分派 Agent</p>}
    </div>
  </section>;
}
