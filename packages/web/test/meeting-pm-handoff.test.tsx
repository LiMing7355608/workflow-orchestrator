import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { getRunDetail } from '../src/data/run-detail';
import { meetingRoleMismatch, taskRole } from '../src/lib/meeting-team';
import { MeetingTeam } from '../src/components/run/MeetingTeam';
import { MemberChatSurface } from '../src/components/run/MemberChatPanel';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import { buildAgents, buildTasks, memberKey } from '../src/components/monitor/monitor-data';
import { filterTaskLayers } from '../src/components/run/task-search';
import type { AgentInterval, PlanDraftView } from '../src/types/operations';

const roles = ['前端开发', '服务端开发', '集成验收'].map(name => ({
  agentId: 'never-grant', model: 'meeting-only', name, positioning: '稳健', responsibility: name + '职责', prompt: 'private-prompt',
}));
const team = roles.map(({name,positioning,responsibility},index)=>({roleId:'M'+(index+1),meetingId:'room',name,positioning,responsibility}));
const grant = { agentId: 'cli', model: 'same-model' };
const modelGrants = { implement: [grant], review: [grant] };
const base = getRunDetail('run-collab-core')!;
const nodes = ['M1', 'M2', 'M3'].map((meetingRoleId, index) => ({
  ...base.nodes[0]!, id: 'task' + index, title: '本轮任务 ' + index, meetingRoleId, agent: 'Client',
  agentId: 'cli', modelSlot: index < 2 ? 'I1' : 'R1', type: index < 2 ? 'implement' as const : 'review' as const,
  status: 'pending' as const, dependsOn: [], executionModel: undefined, dispatch: undefined,
}));
const run = { ...base, nodes, meetingTeam: team, modelGrants };
const noop = () => {};

it('shows historical task assignments only, never a new-run candidate roster or role permissions',()=>{
  expect(renderToStaticMarkup(<MeetingTeam team={team} />)).toBe('');
  expect(renderToStaticMarkup(<MeetingTeam />)).toBe('');
  const history=renderToStaticMarkup(<MeetingTeam team={team} tasks={nodes}/>);
  expect(history).toContain('PM 分工');
  expect(history).not.toContain('沿用会议角色');
  expect(JSON.stringify(team)+history).not.toMatch(/private-prompt|never-grant|meeting-only/);
});

it('separates model authorization from specialist identity, including deliberate general fallback', () => {
  const general = { ...nodes[2]!, meetingRoleId: 'general' };
  expect(taskRole(team, general)).toBe('独立审查');
  expect(meetingRoleMismatch(team, [...nodes, general])).toBe(false);
  for (const bad of [{ type: 'implement' }, { type: 'review', meetingRoleId: 'M4' }, { type: 'approval', meetingRoleId: 'M1' }]) {
    expect(meetingRoleMismatch(team, [bad])).toBe(true);
  }
  expect(meetingRoleMismatch(undefined, [{ type: 'implement' }])).toBe(false);
  const html = renderToStaticMarkup(<MeetingTeam team={team} tasks={[nodes[0]!, general]} onNode={noop} />);
  expect(html).toContain('1 / 3 个角色有任务');
  expect(html).toContain('I1');
  expect(html).toContain('独立审查 · R1');
  expect(html).not.toContain('private-prompt');
  expect(filterTaskLayers([nodes.map(node => ({ ...node, roleName: taskRole(team, node) }))], '服务端 M2')[0]?.tasks.map(t => t.id)).toEqual(['task1']);
});

it('preserves worker identity across draft, frozen plan and exact calls even when every specialist uses one model', () => {
  const draft = { revision: 'draft', dag: { nodes }, modelGrants, meetingTeam: team } as unknown as PlanDraftView;
  const waiting = buildTasks({ ...run, nodes: [], planDraft: { revision: draft.revision, at: '' } }, draft);
  const calls = nodes.map((n, index) => ({
    ...grant, id: 'call' + index, role: n.type, nodeId: n.id, runId: run.id, agentLabel: n.agent,
    title: n.title, runTitle: run.title, startedAt: '2026-01-01T01:00:00Z', status: 'completed', description: '',
  } as AgentInterval));
  const tasks = buildTasks(run);
  const workers = buildAgents(tasks, calls);
  expect(workers).toHaveLength(3);
  expect(workers.map(w => w.id)).toEqual(buildAgents(waiting, []).map(w => w.id));
  tasks.forEach((task, index) => {
    const agent = workers.find(w => w.id === memberKey('cli', task));
    expect(agent?.roleLabel).toBe(roles[index]?.name);
    expect(agent?.calls.map(c => c.id)).toEqual(['call' + index]);
  });
  const html = renderToStaticMarkup(<MonitorAgents agents={workers} coordinationCalls={[]} now={0} onOpen={noop} onTask={noop} onCall={noop} />);
  expect(html.match(/data-meeting-role-id=/g)).toHaveLength(3);
  expect(html).toContain('工作记录');
  expect(html).not.toContain(' 对话');
});

it('keeps the member viewer read-only with a deliberate route to the PM, no private recipient', () => {
  const html = renderToStaticMarkup(<MemberChatSurface run={run} member={{ id: 'cli', label: 'Client', taskIds: ['task0'], roleId: 'M1' }}
    onDiscuss={noop} onClose={noop} />);
  expect(html).toContain('工作记录 · 只读');
  expect(html).toContain('data-discuss-with-pm');
  expect(html).not.toMatch(/textarea|form|发送给当前成员/);
});
