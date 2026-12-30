import React from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import { workflowPorts, PORT_SIZE, NODE_WIDTH, NODE_HEIGHT, EXPANDED_HEIGHT, COMPACT_WIDTH, COMPACT_HEIGHT } from '../src/components/run/WorkflowNodeCard';
import { MonitorStatus } from '../src/components/monitor/MonitorStatus';
import { MonitorTimeline } from '../src/components/monitor/MonitorTimeline';
import { MonitorCoordinator } from '../src/components/monitor/MonitorCoordinator';
import { TokenUsageDetails } from '../src/components/monitor/TokenUsageDetails';
import type { WorkflowRunDetail } from '../src/types/workflow';
import type { AgentInterval } from '../src/types/operations';
import type { MonitorAgent } from '../src/components/monitor/monitor-data';

const noop = () => {};
const call: AgentInterval={id:'call-a',runId:'qa',runTitle:'ui',agentId:'codex',agentLabel:'Codex CLI',model:'gpt-6.2-sol',title:'核对任务',description:'',role:'plan',status:'running',startedAt:'2026-01-01T01:00:00Z',observedAt:'2026-01-01T01:01:00Z'};
it('quiets only dependency wait on cards without losing its glyph or accessible name',()=>{
  const dep=render(<MonitorStatus quietDependency state="waiting" label="等待依赖"/>);
  expect(dep).toContain('data-status-icon="waiting-dependency"');
  expect(dep).toContain('<span class="sr-only">等待依赖</span>');
  for(const label of ['等待中','等待模型名额']){
    const queue=render(<MonitorStatus quietDependency state="waiting" label={label}/>);
    expect(queue).toContain('data-wait-kind="queue"');expect(queue).not.toContain('data-quiet-dependency');expect(queue).not.toContain('sr-only');
  }
  expect(render(<MonitorStatus quietDependency state="failed" label="失败"/>)).not.toContain('sr-only');
});
it('shows only reported planning feedback; neither the elapsed timer nor a guessed receipt is rendered',()=>{
  const run={id:'qa',title:'QA',nodes:[],edges:[]} as unknown as WorkflowRunDetail;
  const sample=(c:AgentInterval)=>render(<MonitorCoordinator run={run} tasks={[]} calls={[c]} coordinationCalls={[c]} onDelivery={noop} onTask={noop} onCall={noop}/>);
  const received=sample({...call,progress:'已列出 3 项验收条件'});
  expect(received).toContain('已列出 3 项验收条件');expect(received).not.toMatch(/距上次反馈|距离上次反馈|已等待/);
  expect(sample(call)).not.toMatch(/已收到反馈|等待客户端回传|已等待/);
});
it('does not copy the selected receipt under the run timeline; meeting inspection still works',()=>{
  const agent: MonitorAgent={id:'a',label:'Codex CLI',brand:'blue',state:'running',tasks:[],calls:[call]};
  const surface=(direct:boolean)=>render(<MonitorTimeline directDetails={direct} now={Date.parse(call.observedAt!)} picked={call.id} agents={[agent]} onCall={noop}/>);
  expect(surface(true)).not.toContain('所选时间记录');expect(surface(false)).toContain('所选时间记录');expect(surface(true)).toContain('核对任务');
});
it('exposes the same evidence ledger immediately when mounted from the header',()=>{
 const out=render(<TokenUsageDetails standalone nodes={[]} onNode={noop} usage={{tracked:0,reported:0,totalsReported:0,rows:[]}}/>);
 expect(out).toContain('data-token-usage');expect(out).toContain('暂无上报记录');expect(out).not.toContain('<details');
});

it('keeps fixed physical port bounds on every controlled node update, including compact and expanded cards',()=>{
 for(const [w,h] of [[NODE_WIDTH,NODE_HEIGHT],[NODE_WIDTH,EXPANDED_HEIGHT],[COMPACT_WIDTH,COMPACT_HEIGHT]]) {
  const ports=workflowPorts(w!,h!);expect(ports).toHaveLength(2);
  expect(ports[0]).toMatchObject({type:'target',position:'top',x:w!/2-PORT_SIZE/2,y:-PORT_SIZE/2,width:PORT_SIZE,height:PORT_SIZE});
  expect(ports[1]).toMatchObject({type:'source',position:'bottom',x:w!/2-PORT_SIZE/2,y:h!-PORT_SIZE/2,width:PORT_SIZE,height:PORT_SIZE});
 }
});
