import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NodeDispatchCard } from '../src/components/run/NodeDispatchCard';
import type { WorkflowNode } from '../src/types/workflow';

const node: WorkflowNode = {
  id: 'n', title: '交付', type: 'implement', status: 'completed', description: '', agentId: 'claude',
  agent: '旧任务重配后的执行者', attempts: 1, files: [], dependsOn: [],
};

it('does not infer a previous assignment from the current plan', () => {
  const html = renderToStaticMarkup(<NodeDispatchCard node={node} />);
  expect(html).toContain('data-dispatch="unrecorded"');
  expect(html).not.toContain('旧任务重配后的执行者');
});
it('shows the persisted agent and requested model, not the current settings', () => {
  const html = renderToStaticMarkup(<NodeDispatchCard node={{...node, dispatch: {
    at: '2026-12-10T00:00:00Z', trigger: 'automatic', agentId: 'codex', agentLabel: 'Codex',
    requestedModel: 'mock-model', modelSource: 'role', policy: 'accept-edits', resumed: false,
  }}} />);
  for (const item of ['data-dispatch="recorded"','按依赖自动派发','Codex','请求模型','mock-model','本次运行的角色配置'])
    expect(html).toContain(item);
  expect(html).not.toContain('旧任务重配后的执行者');
});
it('does not equate an Agent review with an independent verification', () => {
  const html = renderToStaticMarkup(<NodeDispatchCard node={{...node,type:'review',reviewVerdict:'approved'}} />);
  expect(html).toContain('审查 Agent 建议通过');
  expect(html).toContain('独立规则检查分别记录');
  expect(html).not.toContain('已通过配置的检查');
});
