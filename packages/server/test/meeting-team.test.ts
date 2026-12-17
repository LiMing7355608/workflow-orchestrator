import { expect, it } from 'vitest';
import { validMeetingAssignment, type OrchestratorEvent, type RunFacts } from '@orchestrator/core';
import { meetingTeam, savedMeetingTeam, snapshotRoles } from '../src/meeting-team.js';
import { dagFromFacts, diffDag } from '../src/amend.js';
import { createPublicRunProjection } from '../src/public-run-projection.js';
import { templateDag } from '../src/workflow-templates.js';

const roles = snapshotRoles([{ agentId: 'meeting-only', model: 'chat', name: '审查', responsibility: '验证并发',
  prompt: '私有风格：先复验，后结论。', sessionId: 'private', permissions: ['write'] }]);
const team = meetingTeam([{ id: 'room', roles }]);
const run: RunFacts = {
  id: 'run-team', title: '验证', summary: '', goal: '运行', stage: 'execute', workspaceRoot: '/workspace',
  specVersion: '1', createdAt: '2026-12-17T00:00:00Z', meetingTeam: team, nodeOrder: ['inspect'],
  nodes: { inspect: { id: 'inspect', title: '检查', type: 'review', agentId: 'codex', modelSlot: 'R1',
    meetingRoleId: 'M1', dependsOn: [], description: '', files: [], attempts: 0, maxAttempts: 2 } },
};

it('只保存有界职责快照；多个已采纳会议从近到远分配运行内唯一编号', () => {
  expect(roles).toEqual([{ name: '审查', responsibility: '验证并发', prompt: '私有风格：先复验，后结论。' }]);
  const entries = Array.from({ length: 10 }, (_, i) => ({ id: 'room-' + i, roles }));
  const selected = meetingTeam(entries);
  expect(selected).toHaveLength(8);
  expect(selected[0]).toMatchObject({ roleId: 'M1', meetingId: 'room-9' });
  expect(selected[7]).toMatchObject({ roleId: 'M8', meetingId: 'room-2' });
  expect(entries[0]?.id).toBe('room-0');
  expect(savedMeetingTeam.safeParse(selected).success).toBe(true);
  expect(savedMeetingTeam.safeParse([selected[0], selected[0]]).success).toBe(false);
  expect(snapshotRoles([{ ...roles[0], prompt: 'password=testpass123' }])[0]?.prompt).toBe('[已隐藏]');
});

it('PM 需显式指定会议视角或 general；人工、无来源或越界角色不可派发', () => {
  const valid = (id?: string) => validMeetingAssignment(team, { type: 'implement', meetingRoleId: id }, true);
  expect(valid('M1')).toBe(true);
  expect(valid('general')).toBe(true);
  expect(valid('M2')).toBe(false);
  expect(valid()).toBe(false);
  expect(validMeetingAssignment(team, {type: 'review'}, false)).toBe(true);
  expect(validMeetingAssignment(team, {type: 'approval', meetingRoleId: 'M1'}, true)).toBe(false);
  expect(validMeetingAssignment(undefined, {type: 'review', meetingRoleId: 'M1'}, true)).toBe(false);
});

it('历史与实时投影复用同一公开对象；私有人格不进入 SSE 和复用模板', () => {
  const created: OrchestratorEvent = { type: 'run.created', at: run.createdAt, runId: run.id, run };
  const projection = createPublicRunProjection();
  const event = projection.project(created)!;
  expect(projection.history([created])[0]).toBe(event);
  expect(JSON.stringify([event, projection.notice(event)])).not.toContain('私有风格');
  expect(created.run.meetingTeam?.[0]?.prompt).toContain('私有风格');
  expect(templateDag(run, '模板').nodes[0]).not.toHaveProperty('meetingRoleId');
});

it('已确认图的成员不能通过改图偷换；新增工作保留 PM 的显式选择', () => {
  const prior = dagFromFacts(run);
  expect(prior.nodes[0]?.meetingRoleId).toBe('M1');
  const next = { ...prior, nodes: [
    { ...prior.nodes[0]!, meetingRoleId: 'general' },
    { ...prior.nodes[0]!, id: 'verify-again' },
  ] };
  const change = diffDag(prior, next, run);
  expect(change.rejected).toMatchObject([{ nodeId: 'inspect', reason: expect.stringContaining('会议角色') }]);
  expect(change.applied).toMatchObject([{ kind: 'add-node', node: { meetingRoleId: 'M1' } }]);
});
