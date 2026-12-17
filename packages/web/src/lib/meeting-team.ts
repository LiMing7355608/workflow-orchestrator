import type { InterviewView, MeetingView } from '../types/operations';
import type { MeetingTeamRole } from '../types/workflow';

type RoleTask = { type: string; meetingRoleId?: string };
type IntakeMeeting = Pick<MeetingView, 'id' | 'roles'>;

// A preview only. The server issues the definitive role IDs and copies prompts
// from the saved revision; the client never submits or renders role instructions.
export function intakeTeam(meeting?: IntakeMeeting, adopted?: InterviewView['meetings']) {
  const sources = meeting ? [meeting] : [...(adopted ?? [])].reverse();
  const members = sources.flatMap(source => (source.roles ?? []).map(({ name, positioning, responsibility }) => ({
    meetingId: source.id, name, positioning, responsibility,
  })));
  return {
    team: members.slice(0, 8).map((member, index) => ({ ...member, roleId: 'M' + (index + 1) })),
    omitted: Math.max(0, members.length - 8),
  };
}

export function taskRole(team: MeetingTeamRole[] | undefined, task: RoleTask) {
  if (!team?.length || (task.type !== 'implement' && task.type !== 'review') || !task.meetingRoleId) return;
  if (task.meetingRoleId === 'general') return task.type === 'review' ? '独立审查' : '通用实现';
  return team.find(member => member.roleId === task.meetingRoleId)?.name;
}

export function meetingRoleMismatch(team: MeetingTeamRole[] | undefined, tasks: RoleTask[]) {
  return Boolean(team?.length && tasks.some(task => (task.type === 'implement' || task.type === 'review')
    ? !taskRole(team, task) : task.meetingRoleId !== undefined));
}
