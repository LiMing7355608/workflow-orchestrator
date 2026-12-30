import { tmpdir } from 'node:os';
import { DEFAULT_AGENT_PROFILES, type AgentRunRequest, type AgentRunner, type OrchestratorEvent, type RunFacts } from '@orchestrator/core';
import type { Dag } from '@orchestrator/planner';
import { expect, it, vi } from 'vitest';
import { verifyPlan } from '../src/plan-review.js';
import { AgentActivity } from '../src/agent-activity.js';

const agent = DEFAULT_AGENT_PROFILES.find((profile) => profile.id === 'opencode')!;
const goal = '开头标记' + '逐项核对规格。'.repeat(9000) + '最后验收';
const dag: Dag = {
  title: 'full original', summary: '', specVersion: 'v1',
  nodes: Array.from({ length: 19 }, (_, i) => ({
    id: 't' + i, type: 'implement', title: '实施', description: '长任务说明。'.repeat(300),
    dependsOn: i ? ['t' + (i - 1)] : [], files: ['src/test-' + i + '.ts'],
    deliverables: [{ path: 'src/test-' + i + '.ts' }],
    acceptance: ['符合契约并通过测试'], maxAttempts: 3,
  })),
};
const workspace = { prepare: async () => tmpdir(), release: vi.fn(async () => {}) };
const base = { runId: 'review', goal, dag, workspace, agent, signal: new AbortController().signal };

it('does not restore a failed cross-check as completed merely because a draft was saved', () => {
  const runId = 'review-replay';
  const start = '2026-12-11T16:01:44.000Z';
  const stop = '2026-12-11T16:04:44.001Z';
  const draft = '2026-12-11T16:04:45.000Z';
  const run: RunFacts = { id: runId, title: '草案', goal: '', summary: '', specVersion: 'v1', stage: 'decompose',
    workspaceRoot: tmpdir(), createdAt: start, nodeOrder: [], nodes: {} };
  const events: OrchestratorEvent[] = [
    { type: 'plan.started', runId, at: start, agentId: 'workbuddy' },
    { type: 'plan.checking', runId, at: start, agentId: 'opencode' },
    { type: 'agent.usage', runId, at: stop, record: { id: 'call', agentId: 'opencode',
      title: '任务草案交叉核对', startedAt: start, finishedAt: stop, status: 'failed' } },
    { type: 'agent.output', runId, at: stop, agentId: 'opencode', kind: 'error', chunk: '等待公开进展超时' },
    { type: 'plan.drafted', runId, at: draft, revision: 'rev' },
  ];
  const activity = new AgentActivity(() => run, () => {});
  activity.restore(run, events);
  expect(activity.entries).toMatchObject([
    { role: 'plan', status: 'completed' },
    { role: 'check', status: 'failed', finishedAt: stop, progress: '等待公开进展超时' },
  ]);
});

it('keeps a valid compact graph context and the original saved draft intact', async () => {
  let request: AgentRunRequest | undefined;
  const runner: AgentRunner = {
    async run(input) {
      request = input;
      return {
        ok: true, exitCode: 0,
        output: JSON.stringify({ summary: '通过样本核对', findings: [] }),
      };
    },
  };
  const result = await verifyPlan({ ...base, runner });
  expect(request).toMatchObject({ timeoutMs: 900_000, progressDeadline: { firstResponseMs: 480_000, inactivityMs: 180_000 } });
  expect(request?.progressGraceMs).toBeUndefined();
  const snapshot = JSON.parse(request!.stdin!.split('\n').at(-1)!);
  expect(snapshot.goal).toContain('开头标记');
  expect(snapshot.goal).toContain('最后验收');
  expect(snapshot.nodes).toHaveLength(19);
  expect(snapshot.nodes[18]).toMatchObject({
    id: 't18', dependsOn: ['t17'], deliverables: [{ path: 'src/test-18.ts' }],
    acceptance: ['符合契约并通过测试'],
  });
  expect(dag.nodes[18]!.description).not.toContain('…');
  expect(result).toMatchObject({ status: 'checked', summary: expect.stringContaining('节录') });
});

it.each(['overall', 'first-response', 'inactivity', 'provider'] as const)(
  'reports a timed-out review as unavailable and continues to require human confirmation (%s)',
  async timeoutSource => {
    const onEvents = vi.fn();
    const kind = timeoutSource === 'provider' ? 'http' as const : 'timeout' as const;
    const run = vi.fn(async () => ({
      ok: false, exitCode: null, timedOut: true, output: '', error: 'timeout',
      diagnostic: { kind, timeoutSource, limitMs: 180000 },
    }));
    const result = await verifyPlan({ ...base, runner: { run }, onEvents });
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: 'unavailable', summary: expect.stringContaining(timeoutSource === 'overall' ? '调用总时限' :
        timeoutSource === 'first-response' ? '等待首次公开回复超时' : timeoutSource === 'provider' ? '模型服务或网关提前超时' : '等待公开进展超时'),
      diagnostic: { kind, timeoutSource, limitMs: 180_000 },
      findings: [],
    });
    expect(onEvents).toHaveBeenCalledWith([{ kind: 'error', text: result.summary }]);
  },
);
