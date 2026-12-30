import type { MeetingTeamRole } from '../types/workflow';

type RoleTask = { type: string; meetingRoleId?: string };
// Historical run-only mappings. New meetings are never a source of execution identities.
export function taskRole(team: MeetingTeamRole[] | undefined, task: RoleTask) {
  if (!team?.length || (task.type !== 'implement' && task.type !== 'review') || !task.meetingRoleId) return;
  if (task.meetingRoleId === 'general') return task.type === 'review' ? '独立审查' : '通用实现';
  return team.find(member => member.roleId === task.meetingRoleId)?.name;
}

export function meetingRoleMismatch(team: MeetingTeamRole[] | undefined, tasks: RoleTask[]) {
  return Boolean(team?.length && tasks.some(task => (task.type === 'implement' || task.type === 'review')
    ? !taskRole(team, task) : task.meetingRoleId !== undefined));
}
