import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorMetrics } from '../src/components/monitor/MonitorMetrics';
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
it('does not claim zero calls or a settled result when the activity snapshot is missing', () => {
  const metrics = renderToStaticMarkup(<MonitorMetrics available={false} calls={[]} />);
  expect(metrics).not.toContain('暂无已结算调用');
  const view = renderToStaticMarkup(<MonitorTimeline availability="unavailable" agents={[agent]} now={Date.now()} onCall={()=>{}} />);
  expect(view).not.toMatch(/暂无进行中的调用|0 个调用已返回/);
  expect(view).toContain('调用记录暂不可用');
});

it('shows a skipped meeting call as skipped rather than an unresolved failure', () => {
  const skipped = { ...call, skipped:true, status:'failed' as const };
  const view = renderToStaticMarkup(<MonitorTimeline agents={[{ ...agent, calls:[skipped] }]} picked={call.id} now={Date.now()} onCall={()=>{}} />);
  expect(view).toContain('已跳过');
  expect(view).not.toContain('data-state="failed"');
});

it('filters lanes and active counts to the chosen member', () => {
  const b = { ...agent, id:'b', label:'Beta', calls:[{...call,id:'active',title:'部署',agentId:'b',agentLabel:'Beta',status:'running' as const}] };
  const view=renderToStaticMarkup(<MonitorTimeline focusAgent="b" agents={[agent,b]} now={Date.parse('2026-12-01T00:00:05Z')} onCall={()=>{}} />);
  expect(view).toContain('1 个调用进行中 · Beta');expect(view).not.toContain('Atlas');
});

it('keeps chart, count and selection inside the exact 15-minute window, including the boundary', () => {
  const at = (time: string) => '2026-12-01T' + time + 'Z';
  const calls = [
    { ...call, id: 'past', title: '过期调用', startedAt: at('00:00:10'), finishedAt: at('00:01:59') },
    { ...call, id: 'edge', title: '边界调用', startedAt: at('00:00:20'), finishedAt: at('00:02:00') },
    { ...call, id: 'cross', title: '跨界调用', startedAt: at('00:00:30'), finishedAt: at('00:04:00') },
    { ...call, id: 'latest', title: '最新调用', startedAt: at('00:16:00'), finishedAt: at('00:17:00') },
  ];
  const render = (picked: string) => renderToStaticMarkup(
    <MonitorTimeline agents={[{ ...agent, calls }]} picked={picked} now={Date.parse(at('00:17:00'))} onCall={() => {}} />
  );
  const markup = render('past');
  expect(markup).not.toContain('过期调用');
  expect(markup).not.toContain('所选时间记录');
  expect(markup).toContain('3 个调用已返回');
  expect(markup).toContain('边界调用');
  expect(markup).toContain('跨界调用');
  expect(render('edge')).toContain('所选时间记录');
});

it('expires idle members in live time but keeps their last activity available in replay', () => {
  const idle = { ...agent, calls: [{ ...call, finishedAt: '2026-12-01T00:01:00Z' }] };
  const render = (live: boolean, time: string) => renderToStaticMarkup(
    <MonitorTimeline agents={[idle]} live={live} focusAgent="a" picked={call.id}
      now={Date.parse('2026-12-01T' + time + 'Z')} onCall={() => {}} />
  );
  expect(render(true, '00:16:00')).toContain('所选时间记录');
  const expired = render(true, '00:16:01');
  expect(expired).not.toContain('所选时间记录');
  expect(expired).toContain('0 个调用已返回');
  expect(expired).toContain('最近 15 分钟没有记录');
  expect(expired).toContain('时间图谱范围');
  const replay = render(false, '18:00:00');
  expect(replay).toContain('所选时间记录');
  expect(replay).toContain('1 个调用已返回');
});
