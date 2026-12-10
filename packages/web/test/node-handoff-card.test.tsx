import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NodeHandoffCard } from '../src/components/run/NodeHandoffCard';
import type { WorkflowNode, NodeHandoff } from '../src/types/workflow';

function show(handoff?: NodeHandoff) {
  const node = { startedAt:'now', attempts:1, acceptance:['STALE PLAN'], handoff } as WorkflowNode;
  return renderToStaticMarkup(<NodeHandoffCard node={node} dependencies={[{id:'a', title:'接口设计'}]} onSelectNode={()=>{}} />);
}
it('does not fabricate a snapshot for an older journal',()=>{
  expect(show()).toContain('没有交接快照');
  expect(show()).not.toContain('STALE PLAN');
});
it('separates frozen expectations, observed inputs and saved files from unverified claims',()=>{
  const html=show({version:1,declared:{writeFiles:['src/api.ts'],deliverables:[{path:'api.md'}],acceptance:['运行用例']},
    consumedInputs:[{nodeId:'a',commit:'123456789abcdef'}],observed:{publishedCommit:'cafe123',delivery:{revision:'r7',fileCount:1,files:[{path:'actual.ts',bytes:12}],removed:['obsolete.ts']}}});
  for(const t of ['src/api.ts','api.md','运行用例','接口设计','123456789abcdef','cafe123','r7','actual.ts','已删除 obsolete.ts','未记录独立测试结果']) expect(html).toContain(t);
  expect(html).not.toContain('STALE PLAN');
});
