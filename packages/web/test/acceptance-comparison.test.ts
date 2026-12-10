import { expect,it } from 'vitest';
import { compareAcceptance } from '../src/components/run/acceptance-comparison';
import type { WorkflowRunDetail } from '../src/types/workflow';
const commit='a'.repeat(40),revision='verified-1';
function fixture(value: number, expected=220):WorkflowRunDetail {
  const passed=value===expected;
  return {id:'run',artifactGate:'nonempty-files-v1',artifactExpectation:{nodeId:'calc',path:'result.json',field:'result',equals:expected},nodes:[{
    id:'calc',type:'implement',title:'计算输出',status:passed?'completed':'failed',deliverables:[{path:'result.json'}],
    ...(passed?{publishedCommit:commit,delivery:{revision,files:[],fileCount:1,removed:[]}}:{}),
    verification:{rule:'nonempty-files-v1',status:passed?'passed':'failed',at:'2026-12-10',commit,revision,checks:[
      {path:'result.json',status:'passed',reason:'file exists'},
      {path:'result.json',field:'result',expected,actual:value,status:passed?'passed':'failed',reason:'field result'},
    ]},
  }]} as WorkflowRunDetail;
}
const find=(a:WorkflowRunDetail,b:WorkflowRunDetail)=>compareAcceptance(a,b).rows.find(row=>row.field==='result');
it('distinguishes repair and regression under the same expectation',()=>{
  const bad=fixture(200.1),good=fixture(220);
  expect(find(bad,good)?.change).toBe('improved');
  expect(find(good,bad)?.change).toBe('regressed');
  expect(find(good,good)?.change).toBe('unchanged');
});
it('separates changed expectations, absent and stale receipts, and legacy unverified runs',()=>{
  const baseline=fixture(220), change=fixture(221,221);
  expect(find(baseline,change)?.change).toBe('different');
  const stale=fixture(220);stale.nodes[0]!.publishedCommit='b'.repeat(40);
  expect(find(baseline,stale)?.change).toBe('unverified');
  const missing=fixture(220);delete missing.nodes[0]!.verification;
  expect(find(baseline,missing)?.change).toBe('unverified');
  const ungated=fixture(220);delete ungated.artifactGate;
  expect(find(baseline,ungated)?.change).toBe('different');
});
it('does not conflate file removal with existence or guess when two nodes own one check',()=>{
  const before=fixture(220),current=fixture(220);
  current.nodes[0]!.deliverables![0]!.kind='remove';
  expect(compareAcceptance(before,current).rows.find(row=>!row.field)?.change).toBe('different');
  current.nodes.push({...current.nodes[0]!,id:'another'});
  expect(compareAcceptance(before,current).rows.find(row=>!row.field)?.change).toBe('different');
});