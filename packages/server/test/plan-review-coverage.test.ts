import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { DEFAULT_AGENT_PROFILES, type AgentRunRequest } from '@orchestrator/core';
import type { Dag } from '@orchestrator/planner';
import { expect, it, vi } from 'vitest';
import { verifyPlan } from '../src/plan-review.js';

it('persists exact submitted node coverage and cannot attach findings to omitted nodes', async () => {
  const dag: Dag = {
    title: 'large plan', summary: '', specVersion: 'v1',
    nodes: Array.from({ length: 100 }, (_, i) => ({
      id: 't' + i, type: 'implement', title: '任务 ' + i, description: '依赖说明'.repeat(38),
      files: ['fixture/' + i + '.txt'], dependsOn: i ? ['t' + (i - 1)] : [],
      acceptance: ['完整验收条件'.repeat(24), '验证命令和输出'.repeat(15)], maxAttempts: 2,
    })),
  };
  let serialized = '';
  const run = vi.fn(async (request: AgentRunRequest) => {
    serialized = request.stdin!.split('\n').at(-1)!;
    return { ok: true, exitCode: 0, output: JSON.stringify({
      summary: '检查内容已收到', findings: [{ severity: 'suggestion', text: '复核示例', nodeIds: ['t0', 't99'] }],
    }) };
  });
  const agent = DEFAULT_AGENT_PROFILES.find(profile => profile.id === 'opencode')!;
  const result = await verifyPlan({ agent, runId: 'coverage', goal: 'test', dag,
    workspace: { prepare: async () => tmpdir(), release: async () => {} },
    runner: { run }, signal: new AbortController().signal });
  const snap = JSON.parse(serialized);
  expect(snap.nodes.length).toBeGreaterThan(0);
  expect(snap.nodes.length).toBeLessThan(100);
  expect(result).toMatchObject({ status: 'partial', coverage: {
    includedNodeIds: snap.nodes.map((item: {id:string}) => item.id),
    omittedNodeIds: dag.nodes.slice(snap.nodes.length).map(({id}) => id),
    excerpt: true, inputSha256: createHash('sha256').update(serialized).digest('hex'),
  }, findings: [{ nodeIds: ['t0'] }] });
  expect(dag.nodes).toHaveLength(100);
  expect(run).toHaveBeenCalledTimes(1);
});
