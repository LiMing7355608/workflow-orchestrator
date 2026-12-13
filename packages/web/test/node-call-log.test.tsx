import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NodeCallRows } from '../src/components/run/NodeCallLog';
import type { TokenUsageView } from '../src/types/operations';

const call = {id:'call-own', agentId:'agent', nodeId:'node', title:'调用', startedAt:'2026-12-13T10:00:00Z',
  status:'completed', outputBinding:'admission-v1'} satisfies TokenUsageView['rows'][number];

it('only binds exact output for this node and marks legacy records without inventing a binding', () => {
  const html = renderToStaticMarkup(<NodeCallRows runId="run" nodeId="node" onSelect={()=>{}}
    rows={[call, {...call,id:'call-legacy', outputBinding:undefined}, {...call,id:'call-foreign',nodeId:'other'}]}/>);
  expect(html).toContain('data-node-call="call-own"');
  expect(html).toContain('data-node-call="call-legacy"');
  expect(html).not.toContain('call-foreign');
  expect(html.match(/查看公开输出/g)).toHaveLength(1);
  expect(html).toContain('历史输出未绑定');
});
it('does not treat invalid scope as an empty ledger', () => {
  const html = renderToStaticMarkup(<NodeCallRows runId="run" nodeId="mismatch" onSelect={()=>{}} rows={[call]}/>);
  expect(html).toContain('无法核对');
  expect(html).not.toContain('没有已记录');
});
