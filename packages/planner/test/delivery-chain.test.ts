import { describe, expect, it } from 'vitest';
import { parseDag } from '../src/schema';
import { validateDag } from '../src/validate';
import { PlanFeedback, schemaFeedback } from '../src/feedback';
import type { AgentProfile } from '@orchestrator/core';

const catalog = [{ id: 'dev', enabled: true, availability: 'ready' }] as AgentProfile[];
const work = (id: string, ...dependsOn: string[]) => ({ id, type: 'implement', title: id, dependsOn, agentId: 'dev',
  files: [id + '.ts'], deliverables: [{ path: id + '.ts' }], acceptance: ['结果符合样例'] });
const review = (id: string, ...dependsOn: string[]) => ({ id, type: 'review', title: id, dependsOn, agentId: 'dev', acceptance: ['复核产物'] });
const approve = (id: string, ...dependsOn: string[]) => ({ id, type: 'approval', title: id, dependsOn });
const merge = (id: string, ...dependsOn: string[]) => ({ id, type: 'route', title: id, dependsOn, action: 'merge' });
const check = (nodes: unknown[], strict = true) => validateDag(parseDag({ title: '链路', nodes }), catalog, { requireDeliverables: strict });

describe('逐交付的证据链', () => {
  it('独立实现可先并行再汇入一次审查', () => {
    expect(check([work('logic'), work('shell'), review('qa','logic','shell'), approve('ok','qa'), merge('ship','ok')]).issues).toEqual([]);
  });
  it('早期审查不能覆盖此后才完成的实现；旧图非严格回放不受影响', () => {
    const nodes = [work('logic'), review('qa','logic'), work('shell','logic'), approve('ok','qa','shell'), merge('ship','ok')];
    expect(check(nodes).issues).toContainEqual(expect.objectContaining({ kind: 'unreviewed-delivery', nodeIds: ['ship', 'shell'] }));
    expect(check(nodes,false).ok).toBe(true);
  });
  it('同一实现从另一个门交付成功，不能掩盖当前门未审批', () => {
    expect(check([work('logic'), approve('ok','logic'), merge('safe','ok'), merge('early','logic')]).issues)
      .toContainEqual(expect.objectContaining({ kind:'incomplete-delivery', nodeIds:['early','logic'] }));
  });
  it('独立人工审批交付和无关并行分组仍可用', () => {
    expect(check([work('a'), work('b'), approve('ok-a','a'), approve('ok-b','b'), merge('ship-a','ok-a'), merge('ship-b','ok-b')]).ok).toBe(true);
  });
  it('严格交付不能只剩审查、审批与合并，非交付任务仍可独立核对', () => {
    const noWork = [review('qa'), approve('ok','qa'), merge('ship','ok')];
    expect(check(noWork).issues).toContainEqual(expect.objectContaining({ kind: 'incomplete-delivery' }));
    expect(check([approve('ok')]).ok).toBe(false);
    expect(check([review('qa')],false).ok).toBe(true);
  });
  it('空合并分支无法借用完整的旁路', () => {
    expect(check([work('a'), approve('ok','a'), merge('first','ok'), merge('empty')]).issues)
      .toContainEqual(expect.objectContaining({ kind: 'incomplete-delivery', nodeIds: ['empty'] }));
  });
});
it('重试仅反馈当前缺陷，历史保留来自不同字段的格式错误', () => {
  const feedback = new PlanFeedback();
  const schema = schemaFeedback([{path:['nodes',0,'id'],message:'Invalid'}, {path:['nodes',0,'title'],message:'Invalid'}]);
  feedback.reject(schema, {title:'上一轮'});
  expect(feedback.current).toEqual(schema);
  expect(feedback.draft).toContain('上一轮');
  const next = [{ kind:'missing-acceptance' as const, nodeIds:['logic'], message:'补充验收' }];
  feedback.reject(next, { title:'x'.repeat(13_000) });
  expect(feedback.current).toEqual(next);
  expect(feedback.history).toHaveLength(3);
  expect(feedback.draft).toBe('');
});
