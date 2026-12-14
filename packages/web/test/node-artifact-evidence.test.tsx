import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NodeArtifactEvidence } from '../src/components/run/NodeArtifactEvidence';
import type { ArtifactExpectation, ArtifactVerification, WorkflowNode } from '../src/types/workflow';

const receipt:ArtifactVerification={rule:'nonempty-files-v1', status:'passed', at:'2026-01-01T10:00:00Z',
  commit:'ab12cd',revision:'revision-2',checks:[{path:'invoice.json',status:'passed',bytes:24,reason:'文件非空'}]};
const base:WorkflowNode={id:'invoice',title:'生成账单',type:'implement',status:'completed',agent:'模型',
  attempts:1,files:[],dependsOn:[],description:'模型回复：通过',publishedCommit:'ab12cd',
  delivery:{revision:'revision-2',fileCount:1,files:[{path:'invoice.json',bytes:24}],removed:[]}};
const expected:ArtifactExpectation={nodeId:'invoice',path:'invoice.json',field:'total',equals:0};
function show(node:Partial<WorkflowNode>, gate?:'nonempty-files-v1', expectation?:ArtifactExpectation){
  return renderToStaticMarkup(<NodeArtifactEvidence node={{...base,...node}} gate={gate} expectation={expectation}/>);
}
describe('user-facing artifact evidence',()=>{
  it('never upgrades partial passes or malformed records on the way from the library', () => {
    expect(show({ verification: receipt, deliveryEvidence: 'unverified' })).toContain('证据不足');
    expect(show({ verification: receipt, deliveryEvidence: 'stale' })).toContain('旧版本凭证');
    expect(show({ deliveryEvidence: 'passed' })).not.toContain('已通过配置的检查');
    for (const checks of [[null], null, 'private-field']) {
      const html = show({ verification: { ...receipt, checks } as unknown as ArtifactVerification });
      expect(html).toContain('证据不足');
      expect(html).not.toMatch(/已通过配置的检查|private-field/);
    }
  });
  it('does not promote file creation, completed status or self-report into a pass',()=>{
    const html=show({});expect(html).toContain('产物已保存');expect(html).toContain('data-artifact-verification="unverified"');expect(html).not.toContain('已通过配置的检查');
  });
  it('distinguishes a newly enabled rule with no outcome yet',()=>{
    expect(show({status:'running',delivery:undefined},'nonempty-files-v1')).toContain('data-artifact-verification="pending"');
  });
  it('links pass scope to recorded version and check, not total business correctness',()=>{
    const html=show({verification:receipt});for(const word of ['已通过配置的检查','ab12cd','revision-2','invoice.json','文件非空','不能据此认定全部业务要求均已满足'])expect(html).toContain(word);
  });
  it('shows actual vs expected for a rejected version, independently of any handoff snapshot',()=>{
    const html=show({verification:{...receipt,status:'failed',checks:[{path:'invoice.json',status:'failed',field:'total',expected:0,actual:1,reason:'金额不符'}]},delivery:undefined},'nonempty-files-v1',expected);
    for(const word of ['data-artifact-verification="failed"','金额不符','期望','实际','>0<','>1<','约定结果']) expect(html).toContain(word);
    expect(html).not.toContain('已通过配置的检查');
  });
  it('keeps unknown evidence and stale versions visibly separate from pass',()=>{
    expect(show({verification:{...receipt,status:'unavailable'}})).toContain('证据不足');
    for(const patch of [{publishedCommit:'new'},{delivery:{...base.delivery!,revision:'new'}}]){
      const html=show({...patch,verification:receipt});expect(html).toContain('旧版本凭证');expect(html).not.toContain('已通过配置的检查');
    }
  });
  it('does not pass a receipt missing either current version or either recorded binding',()=>{
    for(const patch of [{publishedCommit:undefined},{delivery:undefined},{verification:{...receipt,commit:undefined}},{verification:{...receipt,revision:undefined}}]){
      expect(show({verification:receipt,...patch})).toContain('data-artifact-verification="unavailable"');
    }
  });
  it('cannot claim a frozen field contract passed when only file presence was checked',()=>{
    expect(show({verification:receipt},'nonempty-files-v1',expected)).toContain('data-artifact-verification="unavailable"');
    const checked={...receipt,checks:[...receipt.checks,{path:'invoice.json',reason:'数值相符',status:'passed' as const,field:'total',expected:0,actual:0}]};
    expect(show({verification:checked},'nonempty-files-v1',expected)).toContain('data-artifact-verification="passed"');
  });
  it('does not advertise a file gate on an unrelated approval or leak another node’s expectation',()=>{
    expect(show({type:'approval'},'nonempty-files-v1')).toBe('');
    expect(show({},'nonempty-files-v1',{...expected,nodeId:'unrelated'})).not.toContain('约定结果');
  });
});
it('验收凭证必须绑定同一运算、唯一核对条目和已完成的交付', () => {
  const rule = { ...expected, check: 'sum' as const };
  const field = { ...receipt.checks[0], field: expected.field, check: rule.check, expected: 0, actual: 0 };
  for (const checks of [[{ ...field, check: 'count' as const }], [field, field], [{ ...field, blocking: false }]]) {
    const html = show({ verification: { ...receipt, checks } }, 'nonempty-files-v1', rule);
    expect(html).toContain('data-artifact-verification="unavailable"');
  }
  const verification = { ...receipt, checks: [field] };
  expect(show({ verification, status: 'running' }, 'nonempty-files-v1', rule)).toContain('data-artifact-verification="unavailable"');
  const html = show({ verification }, 'nonempty-files-v1', rule);
  expect(html).toContain('整数数组求和');
  expect(html).toContain('data-artifact-verification="passed"');
});
