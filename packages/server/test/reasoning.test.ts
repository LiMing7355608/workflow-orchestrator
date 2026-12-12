import { EventEmitter, on } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DEFAULT_AGENT_PROFILES, type AgentRunRequest, type AgentRunner, type RunFacts } from '@orchestrator/core';
import { setImmediate } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { AgentActivity } from '../src/agent-activity.js';
import { parseOpenCodeCatalog } from '../src/cli-models.js';
import { createMeetingSchema, Meetings, updateMeetingSchema } from '../src/meetings.js';
import { proposalSchema, reviewSchema } from '../src/meeting-review.js';
import { readTurnJson } from '../src/text-turn.js';

const profile = { ...DEFAULT_AGENT_PROFILES.find((agent) => agent.id === 'opencode')!, version: '2.4.5', availability: 'ready' as const };
const [model] = parseOpenCodeCatalog(JSON.stringify({ data: [{ id: 'sample', providerID: 'opencode', name: 'Sample', variants: [
  { id: 'max', settings: { reasoningEffort: 'max' } }, { id: 'creative', settings: { temperature: 0.7 } },
  { id: 'low', settings: { reasoningEffort: 'low' } }, { id: 'high', settings: { reasoningEffort: 'high' } },
] }] }));

function reply(request: AgentRunRequest, onChunk: (text: string) => void, value: object) {
  const sessionID = request.sessionId ?? 'ses_' + basename(request.cwd);
  const output = JSON.stringify({ type: 'step_start', sessionID }) + '\n' +
    JSON.stringify({ type: 'text', sessionID, part: { type: 'text', text: JSON.stringify(value) } }) + '\n';
  onChunk(output);
  return { ok: true, exitCode: 0, output };
}

it('保留真实思考档位，接收长提案、空待决问题及正文周围的协议事件', () => {
  expect(model!.reasoning?.levels.map(({ id }) => id)).toEqual(['low', 'high', 'max']);
  const text = '确认断网后仍可打开首期验收页面。'.repeat(310);
  const response = '{"type":"step_start"}\n' + JSON.stringify({ text, evidenceIds: ['agenda'], question: null }) + '\n{"type":"step_finish"}';
  expect(readTurnJson([response], proposalSchema, '校验失败')).toMatchObject({ text });
  const gaps = Array.from({ length: 6 }, (_, index) => `核对第 ${index + 1} 条验收边界`);
  expect(reviewSchema.parse({ proposalId: 'p1', stance: 'object', reasoning: '保留完整争议项。',
    gaps, blockers: [], evidenceIds: ['agenda'], resolvedIds: [] }).gaps).toEqual(gaps);
});

it('独立角色使用隔离会话，主持原会话接受有理由的升档请求', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-reasoning-meeting-'));
  const requests: AgentRunRequest[] = [];
  const runner: AgentRunner = {
    async run(request, onChunk) {
      requests.push(request);
      const prompt = request.stdin!;
      const input = JSON.parse(prompt.split('\n').at(-1)!);
      switch (prompt.split('\n')[0]) {
        case 'WORKFLOW_MEETING_ROSTER_JSON': return reply(request, onChunk, { roles: ['产品', '工程'].map((name) => ({
          name, positioning: '负责验收', responsibility: '核对离线条件', prompt: '从本角色的角度核对边界。',
        })) });
        case 'WORKFLOW_MEETING_INDEPENDENT_JSON': return reply(request, onChunk, { approach: '独立核对离线验收。', findings: [] });
        case 'WORKFLOW_MEETING_DELIVERY_JSON': return reply(request, onChunk, request.reasoningEffort === 'high'
          ? { reasoningRequest: { reason: '需要复核离线和刷新两项条件之间有没有矛盾。' } }
          : { summary: '首期页面可离线打开。'.repeat(280), scope: ['星期筛选'], exclusions: [],
            userFlows: ['打开后选择星期。'], architecture: ['从内置课程读取并本地筛选。'],
            rollout: ['用示例数据执行验收。'], tasks: [{
              id: 'T1', title: '离线筛选', stage: '实现', owner: '工程', objective: '支持断网和刷新',
              steps: ['以静态资源读取课程'], dependsOn: [], artifacts: ['index.html'], issueIds: [],
              acceptance: [{ procedure: '关闭网络后打开页面', expected: '可选择星期' }],
            }] });
        default: throw new Error('unexpected prompt ' + input.role?.name);
      }
    },
  };
  const updates = new EventEmitter();
  const meetings = new Meetings(join(root, 'data'), runner, () => [profile],
    (id) => updates.emit('change', id), async () => model);
  async function startAndWait(id: string, action: 'organize' | 'discuss') {
    // Subscribe before starting: the mock runner may finish before start() returns.
    const changes = on(updates, 'change', { signal: AbortSignal.timeout(6000) });
    try {
      await meetings.start(id, action);
      for await (const [changedId] of changes) {
        if (changedId !== id) continue;
        const room = meetings.get(id);
        if (room.status === 'failed' || room.status === 'paused') {
          throw new Error(`Meeting ${action} stopped (${room.status}): ${room.error ?? 'no error detail'}`);
        }
        if (action === 'organize' ? room.rosterNeedsReview : room.status === 'complete') {
          // The persisted state is published before the task's finally handler releases it.
          await setImmediate();
          return;
        }
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Timed out waiting for meeting ${action}; last status: ${meetings.get(id).status}`, { cause: error });
      }
      throw error;
    } finally {
      await changes.return?.();
    }
  }
  try {
    await meetings.load();
    const host = { agentId: profile.id, model: model!.id };
    const settings = { title: '共用模型分角色', agenda: '核对离线验收', mode: 'auto', roundControl: 'host', host, roles: [] };
    const { id } = await meetings.create(createMeetingSchema.parse({ ...settings, workspaceRoot: root }));
    await startAndWait(id, 'organize');
    const organized = meetings.get(id);
    await meetings.configure(id, updateMeetingSchema.parse({ ...settings, revision: organized.revision,
      roles: organized.roles.map((role) => ({ ...role, ...host })),
    }));
    await startAndWait(id, 'discuss');
    expect(meetings.get(id).status).toBe('complete');
    const room = meetings.get(id);
    const proposals = requests.filter((request) => request.stdin?.startsWith('WORKFLOW_MEETING_DELIVERY_JSON'));
    expect(proposals.map((request) => request.reasoningEffort)).toEqual(['high', 'max']);
    expect(proposals.map((request) => request.argv.at(request.argv.indexOf('-m') + 1))).toEqual(['opencode/sample#high', 'opencode/sample#max']);
    const hostTurns = room.turns.filter((turn) => turn.speakerKind === 'host');
    expect(new Set(hostTurns.map((turn) => turn.sessionId)).size).toBe(1);
    expect(new Set(room.turns.map((turn) => turn.sessionId)).size).toBe(3);
    expect(proposals[1]!.sessionId).toBe(hostTurns[0]!.sessionId);
    expect(room.discussionBudget).toBeUndefined();
    expect(hostTurns.find((turn) => turn.title === '修订完整开发计划')?.reasoning).toMatchObject({ mode: 'raised', previous: '高', level: 'max' });
    expect(room.focused?.plan?.summary.length).toBeGreaterThan(2400);
  } finally {
    await meetings.close();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it('在执行工作区同一会话内升档一次，并显示过程档位', async () => {
  const node = { id: 'build', type: 'implement', title: '实现', description: '交付离线页' };
  const run = { id: 'run', title: '离线页', implementAgentId: profile.id, nodes: { build: node } } as unknown as RunFacts;
  const activity = new AgentActivity(() => run, () => {});
  const calls: AgentRunRequest[] = [];
  const observed = activity.observe({ async run(request, onChunk) {
    calls.push(request);
    return reply(request, onChunk, calls.length === 1 ? { reasoningRequest: { reason: '两类离线刷新路径需要进一步检查。' } } : { ok: true });
  } }, () => profile, async () => model);
  const prompt = '完成离线验收。';
  const result = await observed.run({ runId: run.id, nodeId: node.id, agentId: profile.id, bin: profile.launch.bin,
    argv: ['opencode', 'run', '--format', 'json', '-m', model!.id], prompt, stdin: prompt, cwd: tmpdir(), model: model!.id,
    policy: 'default', timeoutMs: 60_000 }, () => {});
  expect(result.ok).toBe(true);
  expect(calls.map(({ reasoningEffort }) => reasoningEffort)).toEqual(['high', 'max']);
  expect(calls[1]!.sessionId).toBeTruthy();
  expect(calls[1]!.cwd).toEqual(calls[0]!.cwd);
  expect(activity.entries).toHaveLength(2);
  expect(activity.entries[0]?.reasoning?.level).toBe('high');
  expect(activity.entries[1]?.reasoning).toMatchObject({ previous: '高', mode: 'raised', level: 'max' });
});
