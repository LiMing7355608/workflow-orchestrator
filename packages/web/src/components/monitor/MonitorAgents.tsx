import { Clock3, UsersRound } from 'lucide-react';
import { AgentLogo } from '../agents/AgentLogo';
import { modelLabel } from '../agents/AgentModelField';
import { formatDuration } from '../../lib/format';
import { callRoles, type MonitorAgent } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';

export function MonitorAgents({ agents, selected, now, onOpen }: {
  agents: MonitorAgent[]; selected?: string; now: number; onOpen: (agent: MonitorAgent) => void;
}) {
  return <section className="monitor-agents" aria-label="Agent 集群">
    <header className="monitor-section-heading">
      <h3><UsersRound aria-hidden="true" />Agent 集群</h3>
      <span>{agents.length} 位</span>
    </header>
    <div className="monitor-agent-list" tabIndex={agents.length > 5 ? 0 : undefined}>
      {agents.map((agent) => {
        const { currentTask, currentCall, state } = agent;
        const task = currentCall?.status === 'running' || !currentTask ? currentCall : currentTask;
        const startedAt = currentCall?.startedAt ?? currentTask?.node?.startedAt;
        const finishedAt = currentCall?.finishedAt ?? currentTask?.node?.finishedAt;
        const elapsed = startedAt && (finishedAt || state === 'running')
          ? formatDuration(Math.max(0, (finishedAt ? Date.parse(finishedAt) : now) - Date.parse(startedAt))) : undefined;
        const model = agent.model && modelLabel(agent.model);
        return <button className="monitor-agent-card" type="button" data-agent-port={agent.id} data-brand={agent.brand}
          data-state={state} aria-pressed={selected === agent.id} key={agent.id} onClick={() => onOpen(agent)}
          aria-label={'查看 ' + agent.label + ' · ' + (task?.title ?? '调用记录')}>
          <span className="monitor-agent-top">
            <AgentLogo src={agent.logo} label={agent.label} className="monitor-logo" />
            <span className="monitor-agent-identity">
              <strong title={agent.label}>{agent.label}</strong>
              <span title={model}>{model || (currentCall ? '模型未记录' : '等待模型调用')}</span>
            </span>
            <MonitorStatus state={state} label={agent.stageLabel} />
          </span>
          {task && <span className="monitor-agent-work">
            <span>
              <span className="monitor-agent-job" title={task.title}>{task.title}</span>
              <span className="monitor-agent-role">
                {'role' in task ? callRoles[task.role] : task.type}
                {agent.calls.length > 0 && ' · ' + agent.calls.length + ' 次调用'}
              </span>
            </span>
            {elapsed && <span className="monitor-agent-time"><Clock3 aria-hidden="true" />{elapsed}</span>}
          </span>}
        </button>;
      })}
      {agents.length === 0 && <p className="monitor-empty">等待分派 Agent</p>}
    </div>
  </section>;
}
