import { ChevronDown, UsersRound } from 'lucide-react';
import type { MeetingTeamRole } from '../../types/workflow';
import type { GrantTask } from '../../lib/model-grants';
import { taskRole } from '../../lib/meeting-team';

export function MeetingTeam({ team, omitted = 0, tasks, onNode }: {
  team?: MeetingTeamRole[]; omitted?: number; tasks?: GrantTask[]; onNode?: (id: string) => void;
}) {
  if (!team?.length) return null;
  const assigned = team.map(role => ({
    role, jobs: tasks?.filter(task => task.meetingRoleId === role.roleId && taskRole(team, task)),
  }));
  const groups = assigned.filter(entry => !tasks || entry.jobs?.length);
  const general = tasks?.filter(task => task.meetingRoleId === 'general' && taskRole(team, task)) ?? [];

  return <section data-meeting-team="" aria-label="会议角色接续"
    className="min-w-0 rounded-xl border border-line bg-surface p-3 text-xs [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-1.5">
      <h3 className="flex items-center gap-1.5 font-semibold text-ink">
        <UsersRound aria-hidden="true" className="size-4 text-accent" />{tasks ? 'PM 分工' : '沿用会议角色'}
      </h3>
      <span className="text-muted">{tasks ? groups.length + ' / ' + team.length + ' 个角色有任务' : team.length + ' 个候选角色'}</span>
    </header>
    <p className="mt-1 leading-5 text-muted">{tasks
      ? '按职责分配任务。展开角色查看任务和计划模型编号，实际调用以监控记录为准。'
      : 'PM 按任务选用角色的职责与提示词，模型只从本次授权库选择。确认草案后再派发。'}</p>
    {omitted > 0 && <p className="mt-1 text-warning">按采纳时间从新到旧带入前 8 个角色，另有 {omitted} 个未带入。</p>}
    <div className="mt-2 grid items-start gap-1.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
      {assigned.map(({ role, jobs }) => <details key={role.roleId} data-team-member={role.roleId} className="group min-w-0 rounded-lg bg-subtle">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-2 hover:bg-accent-soft">
          <span className="font-mono text-accent">{role.roleId}</span>
          <strong className="min-w-0 flex-1 truncate font-medium" title={role.name}>{role.name}</strong>
          {jobs && <span className="shrink-0 text-muted">{jobs.length ? jobs.length + ' 项' : '未分配'}</span>}
          <ChevronDown className="size-3.5 shrink-0 text-muted group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-1 border-t border-line px-2 py-2 leading-5">
          {role.positioning && <p className="text-muted">{role.positioning}</p>}
          <p>{role.responsibility}</p>
          {jobs?.map(task => <button key={task.id} type="button" data-meeting-role-id={role.roleId} onClick={() => onNode?.(task.id)}
            className="block w-full rounded px-1 py-1 text-left text-accent hover:bg-surface">
            <span className="font-mono">{task.modelSlot ?? task.agentId}</span> · {task.type === 'review' ? '审查' : '实现'} · {task.title}
          </button>)}
        </div>
      </details>)}
    </div>
    {general.length > 0 && <details className="mt-2">
      <summary className="cursor-pointer py-1 text-muted">不沿用会议角色 · {general.length} 项</summary>
      {general.map(task => <button key={task.id} type="button" data-meeting-role-id="general" onClick={() => onNode?.(task.id)}
        className="block w-full rounded px-2 py-1 text-left text-accent hover:bg-subtle">
        {taskRole(team, task)} · {task.modelSlot ?? task.agentId} · {task.title}
      </button>)}
    </details>}
  </section>;
}
