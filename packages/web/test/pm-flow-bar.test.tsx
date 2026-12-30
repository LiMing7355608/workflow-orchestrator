import {renderToStaticMarkup} from 'react-dom/server';
import {describe,it,expect} from 'vitest';
import {PmFlowBar,flowStatus} from '../src/components/run/PmFlowBar';
import type {WorkflowRunDetail,WorkflowNode,FlowEntry} from '../src/types/workflow';
const task=(id:string,status:WorkflowNode['status'])=>({id,title:id+' 项目',status}) as WorkflowNode;
const base={id:'r',status:'running',nodeCount:3,nodes:[task('甲','completed'),task('乙','running'),task('丙','running')],supervisorEnabled:true,flowMonitor:{entries:[],legacy:[]}} as unknown as WorkflowRunDetail;
const e={id:'e',at:'2026-01-01',journalOrder:1,nodeId:'丙',type:'node.published',label:'已发布 12345678',level:'good'} as FlowEntry;
describe('one non-pushing status bar',()=>{
it('prefers the actual running node and shows confirmed publish and concurrent count',()=>{
  expect(flowStatus(base,[e])).toMatchObject({title:'丙 项目',label:'已发布 12345678',finished:1});const h=renderToStaticMarkup(<PmFlowBar run={base}/>);
  expect(h).toContain('aria-expanded="false"');expect(h).toContain('2 项并行');expect(h).not.toContain('aria-live="assertive"');expect(h).not.toContain('data-pm-row');
});
it('does not animate a finished or paused run, or claim success without a matching node',()=>{
  expect(flowStatus({...base,status:'completed'},[e])).toMatchObject({active:[],level:'good',label:'已完成'});
  expect(flowStatus({...base,status:'paused'},[e])).toMatchObject({active:[],level:'neutral',label:'已暂停'});
  expect(flowStatus({...base,nodes:[task('丙','ready')]},[e]).label).toBe('等待执行');
  expect(flowStatus({...base,status:'failed'},[]).level).toBe('error');
  expect(flowStatus({...base,status:'waiting_for_boss',nodes:[task('丙','waiting_approval')]},[]).label).toBe('待审批');
  expect(flowStatus({...base,status:'draft',nodes:[]},[]).label).toBe('等待规划');
});
});
