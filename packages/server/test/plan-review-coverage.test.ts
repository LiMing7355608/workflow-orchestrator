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

const task = (id: string): Dag['nodes'][number] => ({
  id, type: 'implement', title: '提交检查', description: '按计划核查', dependsOn: [],
  files: ['out.json'], deliverables: [{ path: 'out.json', description: '巡检单同步凭证' }],
  acceptance: ['断网后重传只生成一个凭证'], agentId: 'codex', maxAttempts: 2,
});

async function check(nodes: Dag['nodes']) {
  let serialized = '';
  const run = vi.fn(async (request: AgentRunRequest) => {
    serialized = request.stdin!.split('\n').at(-1)!;
    return { ok: true, exitCode: 0, output: JSON.stringify({
      summary: '已核对', findings: [{ severity: 'suggestion', text: '核对来源', nodeIds: ['large', 'final'] }],
    }) };
  });
  const result = await verifyPlan({
    agent: DEFAULT_AGENT_PROFILES.find(profile => profile.id === 'opencode')!,
    runId: 'coverage', goal: '提交巡检单', dag: { title:'验收巡检单', specVersion:'v1', summary:'', nodes },
    workspace: { prepare: async () => tmpdir(), release: async () => {} },
    runner: { run }, signal: new AbortController().signal,
  });
  return { run, result, serialized };
}

it('核对输入包含实际分工、重试上限和交付用途，哈希随本轮分工变化', async () => {
  const node = task('final');
  const first = await check([node]);
  const next = await check([{ ...node, agentId:'opencode' }]);
  expect(JSON.parse(first.serialized).nodes[0]).toMatchObject({
    agentId:'codex', maxAttempts:2, deliverables:[{path:'out.json', description:'巡检单同步凭证'}],
  });
  expect(first.result.coverage?.excerpt).toBe(false);
  expect(first.result.coverage?.inputSha256).not.toBe(next.result.coverage?.inputSha256);
});

it('预算覆盖跳过单个超长任务，仍核对其后可容纳的任务，不错绑反馈', async () => {
  const huge = { ...task('large'), files: Array.from({length: 400}, (_,i) => 'docs/' + 'a'.repeat(90) + i) };
  const { result, serialized } = await check([task('init'), huge, { ...task('final'), dependsOn:['large'] }]);
  expect(JSON.parse(serialized).nodes.map((node: {id:string}) => node.id)).toEqual(['init','final']);
  expect(result).toMatchObject({ status:'partial', findings:[{nodeIds:['final']}], coverage:{
    includedNodeIds:['init','final'], omittedNodeIds:['large'], excerpt:true,
    inputSha256:createHash('sha256').update(serialized).digest('hex'),
  } });
  expect(huge.files).toHaveLength(400);
  const none = await check([huge]);
  expect(none.run).not.toHaveBeenCalled();
  expect(none.result).toMatchObject({status:'unavailable',findings:[]});
});
