import type { MeetingRole } from '@orchestrator/core';
import { z } from 'zod';

// Never import meeting clients, provider settings, tool permissions or session IDs.
// Validate again when reloading an adopted interview from disk.
const profile = z.object({
  name: z.string().trim().min(1).max(60),
  positioning: z.string().trim().max(180).optional(),
  responsibility: z.string().trim().min(1).max(240),
  prompt: z.string().trim().max(4000).optional(),
});
export type MeetingProfile = z.infer<typeof profile>;

export const meetingRoleId = z.string().regex(/^M[1-8]$/);
export const savedMeetingTeam = z.array(profile.extend({
  roleId: meetingRoleId,
  meetingId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),
})).max(8).refine(team => team.every((entry, index) => entry.roleId === 'M' + (index + 1)));

function text(value: string) {
  return value.replace(/\p{Cc}|\p{Cf}/gu, ' ').trim()
    .replace(/(?:bearer\s+[^\s"']+|(?:sk-|gh[pousr]_|github_pat_)[\w-]{10,}|(?:password|token|secret|api[_ -]?key|密钥|密码)\s*["']?\s*[:=：]\s*["']?[^\s"']+)/gi, '[已隐藏]');
}

export function snapshotRoles(input: unknown): MeetingProfile[] {
  const roles = z.array(profile).max(8).safeParse(input);
  if (!roles.success) return [];
  return roles.data.map(role => ({
    name: text(role.name), responsibility: text(role.responsibility),
    ...(role.positioning && { positioning: text(role.positioning) }),
    ...(role.prompt && { prompt: text(role.prompt) }),
  })).filter(role => role.name && role.responsibility);
}

export function meetingTeam(entries: ReadonlyArray<{id: string; roles?: MeetingProfile[]}>): MeetingRole[] {
  const team: MeetingRole[] = [];
  // Most recently adopted roster first. Assign run-local keys, not mutable names or CLI IDs.
  for (const entry of [...entries].reverse()) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(entry.id)) continue;
    for (const member of snapshotRoles(entry.roles)) {
      team.push({ roleId: 'M' + (team.length + 1), meetingId: entry.id, ...member });
      if (team.length === 8) return team;
    }
  }
  return team;
}
