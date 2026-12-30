import type { ReactNode } from 'react';
import { runDisplayTitle } from '../../lib/run-version';
import { modelSummary } from '../../lib/node-model';
import { RoundedSelect } from '../ui/RoundedSelect';
import { ArrowUpRight, GitBranch, Waypoints, Layers3 } from 'lucide-react';
import { useTaskChain } from './TaskChainSync';
import type { AgentInterval } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { agentTone } from '../agents/AgentIdentity';
import { ClientSource, ModelMark, ModelDisplay } from '../agents/ModelIdentity';
import { modelConnection, modelPresentation } from '../../lib/model-presentation';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { brandOf, callLabel, callRoles, callState, monitorWaitKind, type MonitorTask } from './monitor-data';
import { MonitorStatus } from './MonitorStatus';
import { CollaborationProgress } from '../ui/CollaborationProgress';
import { taskEvidence, intervalEvidence } from './relay-model';
import { MonitorOutlets } from './MonitorOutlets';
import './monitor-task-rail.css';

export { latestRunningIndex } from './TaskChainSync';

export function MonitorCoordinator({ parallelTasks=[], run, tasks, calls, coordinationCalls, onTask, onCall, onDelivery, blocker }: {
  parallelTasks?: MonitorTask[]; run: WorkflowRunDetail; tasks: MonitorTask[]; calls: AgentInterval[]; coordinationCalls: AgentInterval[];
  onTask: (task: MonitorTask) => void; onCall: (call: AgentInterval) => void; onDelivery: (kind: 'files' | 'reports') => void; blocker?: ReactNode;
}) {
  const sync = useTaskChain();
  const filter = sync?.filter ?? 'all';
  const following = sync?.following ?? true;
  const planning = calls.filter((call) => call.role === 'plan' || call.role === 'amend');
  const latest = planning.find((call) => callState(call) === 'running') ?? planning[0];
  const coordinator = latest ?? run.coordinator;
  const model = modelPresentation(coordinator?.model);
  const taskNames = new Map(tasks.map((task) => [task.id, task.title]));
  const concurrent=new Set(parallelTasks.length>1?parallelTasks.map(t=>t.id):[]);
  const shown = tasks.length <= 6 || filter === 'all' ? tasks : tasks.filter((task) => task.state === filter);

  const showCalls = tasks.length === 0 && coordinationCalls.length > 0;
  const done = run.nodes.filter((node) => node.status === 'completed').length;
  const failed = run.nodes.filter((node) => node.status === 'failed').length;
  const identity = <span className="monitor-coordinator-identity" data-brand={brandOf(coordinator?.agentId ?? '')}>
    {coordinator ? <ModelMark raw={coordinator.model} /> :
      <span className="monitor-logo monitor-coordinator-symbol"><Waypoints aria-hidden="true" /></span>}
    <span><strong className="model-name-label" title={model.title}><ModelDisplay raw={coordinator?.model} /></strong>
      <span className="monitor-coordinator-meta"><ClientSource className="model-route-label" agentId={coordinator?.agentId} label={modelConnection(coordinator?.model, coordinator?.agentLabel ?? '工作流编排器')} />
      <ReasoningBadge value={latest?.reasoning} /></span>
    </span>
  </span>;

  return <section className="monitor-center" aria-label="编排调度">
    <header className="monitor-section-heading">
      <h3><Waypoints aria-hidden="true" />编排调度</h3>{blocker}
    </header>
    <div className="monitor-surface monitor-coordinator" data-coordinator-port>
      <div className="monitor-coordinator-head agent-brand-surface" data-agent-tone={agentTone(coordinator?.agentId)}>
        {latest ? <button type="button" className="monitor-coordinator-open" onClick={() => onCall(latest)} aria-label="查看主 Agent 对话">
          {identity}<ArrowUpRight aria-hidden="true" />
        </button> : identity}
        {latest?.status === 'running' && <MonitorStatus withIcon state={callState(latest)} label={callLabel(latest)} />}
      </div>
      <div className="monitor-objective" aria-label="当前总体任务">
        <h4 title={runDisplayTitle(run)}>{runDisplayTitle(run)}</h4>
        {run.planFailure && <p className="monitor-objective-failure" title={run.planFailure.message}>{run.planFailure.message}</p>}
      </div>
      <header className="monitor-task-heading">
        <h4>{run.nodes.length === 0 && run.planDraft ? '任务草案' : '子任务'}{tasks.length > 0 && <span>{tasks.length}</span>}{sync?.floatingWheel && (shown.length > 0 || showCalls) && <small className="monitor-order-caption" title="按当前显示顺序串联，前置依赖以任务标记为准">顺序轨</small>}</h4>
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
      <div className="monitor-task-list" data-task-chain="" data-wheel-list={sync?.floatingWheel ? "flow" : undefined}
        tabIndex={sync?.floatingWheel && (shown.length>1||coordinationCalls.length>1) ? 0 : undefined}
        role={sync?.floatingWheel ? "region" : undefined} aria-label={sync?.floatingWheel ? "编排子任务滚轮，使用上下方向键循环浏览，Home 和 End 查首末任务" : undefined}
        data-following={following} {...sync?.handlers}>
        {shown.length > 0 && <ol className="monitor-task-rail" role="list" aria-label="子任务顺序（依赖关系以任务标注为准）">
          {shown.map((task) => {
            const names = task.dependencies.map((id) => taskNames.get(id) ?? id);
            const flow = 'task:' + task.id;
            const evidence=taskEvidence(task,run.id,calls);
            return <li className="monitor-task-rail-item" data-wheel-seat={sync?.floatingWheel ? flow : undefined} data-task-state={task.state} data-wait-kind={monitorWaitKind(task.state,task.statusLabel)} data-parallel-active={concurrent.has(task.id)||undefined} data-relay-sent={evidence.sent||undefined} data-relay-return={evidence.returned} key={task.id}>
              <span className="monitor-task-rail-dot" data-flow-end={task.agentId ? flow : undefined} aria-hidden="true" />
              <button type="button" className="monitor-task" data-state={task.state} data-wait-kind={monitorWaitKind(task.state,task.statusLabel)} data-brand={brandOf(task.agentId ?? task.type)}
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
                <MonitorStatus quietDependency state={task.state} label={task.statusLabel} />
              </button>
            </li>;
          })}
        </ol>}

        {tasks.length > 0 && shown.length === 0 && <div className="monitor-empty">没有符合条件的子任务。<button type="button" className="monitor-inline-action" onClick={() => sync?.selectFilter('all')}>显示全部</button></div>}
        {showCalls && <ol className="monitor-task-rail" role="list" aria-label="编排调用记录">
          {coordinationCalls.map((call) => <li className="monitor-task-rail-item" data-wheel-seat={sync?.floatingWheel ? "call:" + call.id : undefined} data-task-state={callState(call)} data-wait-kind={monitorWaitKind(callState(call),callLabel(call))} data-relay-sent={intervalEvidence(call).sent||undefined} data-relay-return={intervalEvidence(call).returned} key={call.id}>
            <span className="monitor-task-rail-dot" data-flow-end={'call:' + call.id} aria-hidden="true" />
            <button type="button" className="monitor-task" data-state={callState(call)} data-flow-row={'call:' + call.id}
              aria-current={sync?.currentId === 'call:' + call.id ? 'step' : undefined}
              data-brand={brandOf(call.agentId)} onClick={() => onCall(call)} aria-label={'查看调用日志 · ' + call.title + ' · ' + callLabel(call)}>
              <span className="monitor-task-description">
                <strong>{call.title}</strong><span className="monitor-task-owner">{callRoles[call.role]} · {call.agentLabel}</span>
                {call.role === 'plan' && call.status === 'running' && !call.queue && call.progress?.trim() && <small className="monitor-task-owner" title={call.progress}>{call.progress}</small>}
              </span>
              <MonitorStatus receiving={Boolean(call.progress?.trim())} state={callState(call)} label={callLabel(call)} />
            </button>
          </li>)}
        </ol>}
        {tasks.length === 0 && coordinationCalls.length === 0 && <p className="monitor-empty">等待生成任务图</p>}
      </div>
      {concurrent.size>0&&<div className="monitor-concurrent" data-concurrent-count={concurrent.size} aria-label="已确认并行调用">
        <header><Layers3/><b>{concurrent.size} 项同时执行</b><small>实际活动调用</small></header>
        <div className="monitor-concurrent-list">{parallelTasks.map((task,i)=>
          <button type="button" key={task.id} data-parallel-task={task.id} data-brand={brandOf(task.agentId??task.type)} onClick={()=>onTask(task)}>
            <small>{String(i+1).padStart(2,'0')}</small><span><strong>{task.title}</strong><small>{task.roleLabel??task.agentLabel}</small></span><MonitorStatus state="running"/>
          </button>)}</div>
      </div>}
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
