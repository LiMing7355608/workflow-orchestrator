import { useMonitorClock } from '../../lib/monitor-clock';
import { modelSummary } from '../../lib/node-model';
import { RoundedSelect } from '../ui/RoundedSelect';
import { ArrowUpRight, GitBranch, Waypoints } from 'lucide-react';
import { useTaskChain } from './TaskChainSync';
import type { AgentInterval } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { chatModelLabel } from '../../lib/chat-presentation';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { brandOf, callLabel, callRoles, callState, type MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';
import { CollaborationProgress } from '../ui/CollaborationProgress';
import { MonitorOutlets } from './MonitorOutlets';
import './monitor-task-rail.css';

export { latestRunningIndex } from './TaskChainSync';

// Tick only the timestamp, not the entire collaboration graph.
function PlanningFeedback({ call }: { call: AgentInterval }) {
  const now = useMonitorClock(true);
  const since = call.observedAt ?? call.startedAt;
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const elapsed = Number.isFinite(seconds) ? (seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒') : '—';
  return <small className="monitor-task-owner" title={call.progress ?? '尚未收到客户端公开事件'}>
    {call.observedAt ? (call.progress ?? '已收到反馈') + ' · 距上次反馈 ' : '等待客户端回传 · 已等待 '}{elapsed}
  </small>;
}

export function MonitorCoordinator({ run, tasks, calls, coordinationCalls, onTask, onCall, onDelivery }: {
  run: WorkflowRunDetail; tasks: MonitorTask[]; calls: AgentInterval[]; coordinationCalls: AgentInterval[];
  onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void; onDelivery: (kind: 'files' | 'reports') => void;
}) {
  const sync = useTaskChain();
  const filter = sync?.filter ?? 'all';
  const following = sync?.following ?? true;
  const planning = calls.filter((call) => call.role === 'plan' || call.role === 'amend');
  const latest = planning.find((call) => callState(call) === 'running') ?? planning[0];
  const coordinator = latest ?? run.coordinator;
  const model = chatModelLabel(coordinator?.model);
  const taskNames = new Map(tasks.map((task) => [task.id, task.title]));
  const shown = tasks.length <= 6 || filter === 'all' ? tasks : tasks.filter((task) => task.state === filter);

  const showCalls = tasks.length === 0 && coordinationCalls.length > 0;
  const done = run.nodes.filter((node) => node.status === 'completed').length;
  const failed = run.nodes.filter((node) => node.status === 'failed').length;
  const identity = <span className="monitor-coordinator-identity" data-brand={brandOf(coordinator?.agentId ?? 'codex')}>
    {coordinator ? <AgentAvatar agentId={coordinator.agentId} src={coordinator.agentLogo} label={coordinator.agentLabel} /> :
      <span className="monitor-logo monitor-coordinator-symbol"><Waypoints aria-hidden="true" /></span>}
    <span><strong>{coordinator?.agentLabel ?? '工作流编排器'}</strong>
      {model && <span title={model}>{model}</span>}
      <ReasoningBadge value={latest?.reasoning} />
    </span>
  </span>;

  return <section className="monitor-center" aria-label="编排调度">
    <header className="monitor-section-heading">
      <h3><Waypoints aria-hidden="true" />编排调度</h3>
    </header>
    <div className="monitor-surface monitor-coordinator" data-coordinator-port>
      <div className="monitor-coordinator-head agent-brand-surface" data-agent-tone={agentTone(coordinator?.agentId)}>
        {latest ? <button type="button" className="monitor-coordinator-open" onClick={() => onCall(latest)} aria-label="查看主 Agent 对话">
          {identity}<ArrowUpRight aria-hidden="true" />
        </button> : identity}
        {latest?.status === 'running' && <MonitorStatus withIcon state={callState(latest)} label={callLabel(latest)} />}
      </div>
      <div className="monitor-objective" aria-label="当前总体任务">
        <h4 title={run.title}>{run.title}</h4>
        {run.planFailure && <p className="monitor-objective-failure" title={run.planFailure.message}>{run.planFailure.message}</p>}
      </div>
      <header className="monitor-task-heading">
        <h4>{run.nodes.length === 0 && run.planDraft ? '任务草案' : '子任务'}{tasks.length > 0 && <span>{tasks.length}</span>}</h4>
        {tasks.length > 0 && (filter === 'all' || filter === 'running' || tasks.length <= 6) &&
          <button type="button" className="monitor-follow-task" aria-pressed={following}
            title={following ? '暂停自动跟随' : '定位当前任务并恢复跟随'}
            onClick={sync?.toggle}>{following ? '跟随执行' : '定位当前'}</button>}
        {tasks.length > 6 && <RoundedSelect aria-label="筛选子任务" value={filter} onChange={(event) => sync?.selectFilter(event.target.value)}>
          <option value="all">全部状态</option><option value="running">运行中</option><option value="failed">失败</option>
          <option value="waiting">等待中</option><option value="pending">待执行</option><option value="completed">已完成</option>
          <option value="interrupted">已停止</option>
        </RoundedSelect>}
      </header>
      <div className="monitor-task-list" data-task-chain="" data-following={following} {...sync?.handlers}>
        {shown.length > 0 && <ol className="monitor-task-rail" role="list" aria-label="子任务顺序（依赖关系以任务标注为准）">
          {shown.map((task) => {
            const names = task.dependencies.map((id) => taskNames.get(id) ?? id);
            const flow = 'task:' + task.id;
            return <li className="monitor-task-rail-item" data-task-state={task.state} key={task.id}>
              <span className="monitor-task-rail-dot" data-flow-end={task.agentId ? flow : undefined} aria-hidden="true" />
              <button type="button" className="monitor-task" data-state={task.state} data-brand={brandOf(task.agentId ?? task.type)}
                data-flow-row={flow} aria-current={sync?.currentId === flow ? 'step' : undefined}
                onClick={() => onTask(task)} aria-label={(task.node ? '查看任务日志 · ' : '查看拆解草案 · ') + task.title + ' · ' + task.statusLabel}>
                <span className="monitor-task-description">
                  <strong title={task.title}>{task.title}</strong>
                  <span className="monitor-task-meta">
                    <span className="monitor-task-owner" title={[task.roleLabel, task.type, task.agentLabel, modelSummary(task)].filter(Boolean).join(' · ')}>
                      {task.roleLabel && <span data-meeting-role-id={task.roleId}>{task.roleLabel} · </span>}{task.type} · {task.modelSlot ?? task.node?.modelSlot ?? task.agentLabel} {modelSummary(task)}
                    </span>
                    {names.length > 0 && <span className="monitor-task-dependencies" title={'依赖 ' + names.join('、')}>
                      <GitBranch aria-hidden="true" /><span>前置 {names.length}</span>
                    </span>}
                  </span>
                </span>
                <MonitorStatus state={task.state} label={task.statusLabel} />
              </button>
            </li>;
          })}
        </ol>}

        {tasks.length > 0 && shown.length === 0 && <div className="monitor-empty">没有符合条件的子任务。<button type="button" className="monitor-inline-action" onClick={() => sync?.selectFilter('all')}>显示全部</button></div>}
        {showCalls && <ol className="monitor-task-rail" role="list" aria-label="编排调用记录">
          {coordinationCalls.map((call) => <li className="monitor-task-rail-item" data-task-state={callState(call)} key={call.id}>
            <span className="monitor-task-rail-dot" data-flow-end={'call:' + call.id} aria-hidden="true" />
            <button type="button" className="monitor-task" data-state={callState(call)} data-flow-row={'call:' + call.id}
              aria-current={sync?.currentId === 'call:' + call.id ? 'step' : undefined}
              data-brand={brandOf(call.agentId)} onClick={() => onCall(call)} aria-label={'查看调用日志 · ' + call.title + ' · ' + callLabel(call)}>
              <span className="monitor-task-description">
                <strong>{call.title}</strong><span className="monitor-task-owner">{callRoles[call.role]} · {call.agentLabel}</span>
                {call.role === 'plan' && call.status === 'running' && !call.queue && <PlanningFeedback call={call} />}
              </span>
              <MonitorStatus receiving={Boolean(call.progress?.trim())} state={callState(call)} label={callLabel(call)} />
            </button>
          </li>)}
        </ol>}
        {tasks.length === 0 && coordinationCalls.length === 0 && <p className="monitor-empty">等待生成任务图</p>}
      </div>
      <MonitorOutlets onOpen={onDelivery} />
      <div className="monitor-totals">
        <div><span>任务进度</span><strong>{run.nodes.length ? done + ' / ' + run.nodes.length : '—'}</strong></div>
        <CollaborationProgress done={done} total={run.nodes.length} status={run.status}
          active={run.nodes.some((node) => node.status === 'running')} />
        {failed > 0 && <p>{failed} 项失败</p>}
      </div>
    </div>
  </section>;
}
