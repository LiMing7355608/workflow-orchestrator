import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorTimeline } from '../src/components/monitor/MonitorTimeline';
import { summarizeMonitorFlow, type MonitorAgent } from '../src/components/monitor/monitor-data';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';
import type { AgentInterval } from '../src/types/operations';

const node = (id: string, status: WorkflowNode['status'], deps: string[] = []): WorkflowNode => ({
  id, title: id, status, dependsOn: deps, description: '', files: [], attempts: 0, type: 'implement', agent: 'a',
});
it('prioritizes the blocker with actual direct waiting dependants and carries its reason', () => {
  const failed = { ...node('build', 'failed'), failureReason: '构建命令返回 1' };
  const waiting = node('approval', 'waiting_approval');
  const stopped = { ...node('stop', 'ready'), interruptedAt: '2026-12-01T00:00:00Z' };
  const run = { nodes: [waiting, failed, stopped, node('test', 'pending', ['build', 'build']), node('docs', 'pending', ['build']), node('publish','pending',['test']), node('done','completed',['approval'])] } as WorkflowRunDetail;
  expect(summarizeMonitorFlow(run)).toMatchObject({ blocked: failed, blockedDependants: 2, blockedReason: failed.failureReason });
  expect(summarizeMonitorFlow({ ...run, nodes: [stopped] })).toMatchObject({ blocked: stopped, blockedReason: '任务已停止，等待恢复' });
});
const call: AgentInterval = {
  id:'call1',runId:'r',runTitle:'r',agentId:'a',agentLabel:'Atlas',role:'implement',title:'组装',description:'',
  startedAt:'2026-12-01T00:00:00Z',status:'completed',
};
const agent: MonitorAgent={id:'a',label:'Atlas',brand:'blue',state:'completed',calls:[call],tasks:[]};
it('preserves unknown end time rather than fabricating a duration for a finished call', () => {
  const view=renderToStaticMarkup(<MonitorTimeline agents={[agent]} picked={call.id} now={Date.parse('2026-12-01T18:00:00Z')} onCall={()=>{}} />);
  expect(view).toContain('所选时间记录');expect(view).toContain('时长未记录');expect(view).toContain('查看调用日志');
});
it('filters lanes and active counts to the chosen member', () => {
  const b = { ...agent, id:'b', label:'Beta', calls:[{...call,id:'active',title:'部署',agentId:'b',agentLabel:'Beta',status:'running' as const}] };
  const view=renderToStaticMarkup(<MonitorTimeline focusAgent="b" agents={[agent,b]} now={Date.parse('2026-12-01T00:00:05Z')} onCall={()=>{}} />);
  expect(view).toContain('1 个调用进行中 · Beta');expect(view).not.toContain('Atlas');
});
