import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MonitorTimeline, timelineLaneIdentity, timelinePlacement, timelineTickLabels } from '../src/components/monitor/MonitorTimeline';
import type { MonitorAgent } from '../src/components/monitor/monitor-data';

it('does not present a waiting dependency or an unfinished task as a live CLI call', () => {
  const waiting: MonitorAgent = {
    id: 'a', label: 'Agent A', brand: 'blue', state: 'running', calls: [],
    tasks: [{ id: 't', title: '复核', type: 'review', dependencies: ['previous'], state: 'waiting', statusLabel: '等待依赖', agentLabel: 'A' }],
  };
  const markup = renderToStaticMarkup(<MonitorTimeline agents={[waiting]} now={10000} onCall={() => undefined} />);
  expect(markup).toContain('暂无进行中的调用');
  expect(markup).toContain('1 个节点等待依赖');
  expect(markup).toContain('0 个调用已返回');
});

it('shows a queued meeting turn without counting it as a running model call or an approval', () => {
  const agent: MonitorAgent = {
    id: 'role:review', label: '审查员', brand: 'blue', state: 'waiting', tasks: [],
    calls: [{ id: 'waiting-review', runId: 'meeting-test', runTitle: '会议', role: 'meeting',
      agentId: 'a', agentLabel: 'A', title: '独立复核', description: '等待名额', status: 'running',
      startedAt: '2026-12-14T00:00:00.000Z',
      queue: { queuedAt: '2026-12-14T00:00:01.000Z', reason: 'model' } }],
  };
  const html = renderToStaticMarkup(<MonitorTimeline agents={[agent]} live now={Date.parse('2026-12-14T00:00:08.000Z')} onCall={() => undefined} />);
  expect(html).toContain('暂无进行中的调用');
  expect(html).toContain('1 个调用排队');
  expect(html).toContain('等待模型名额');
  expect(html).not.toContain('等待审批');
});

it.each([140,318,522,966,2400])('reserves non-clipping 24px targets at both chart edges (%i px)', (width) => {
  for (const x of [0,0.05,50,99.95,100]) {
    const p=timelinePlacement(x,x,width,true);
    expect(p.width*width/100).toBeCloseTo(24);
    expect(p.left).toBeGreaterThanOrEqual(0);
    expect(p.left+p.width).toBeLessThanOrEqual(100.00001);
    expect(p.inkLeft).toBeGreaterThanOrEqual(0);
    expect(p.inkWidth*p.width*width/10000).toBeCloseTo(8);
    expect(p.inkLeft+p.inkWidth).toBeLessThanOrEqual(100.00001);
  }
});

it('keeps the full axis boundaries without overlapping date stamps at compact widths', () => {
  expect([...timelineTickLabels(9,240,true)]).toEqual([0,8]);
  expect(timelineTickLabels(9,1600,true).size).toBe(9);
  expect(timelineTickLabels(9,770,false).size).toBeGreaterThan(timelineTickLabels(9,770,true).size);
});

it('gives a short duration its exact time width and enlarges only its hit target', () => {
  for (const width of [140, 512, 1450]) {
    const mark = timelinePlacement(17, 17.001, width, false);
    expect(mark.inkPixels).toBeCloseTo(width * .00001, 9);
    expect(mark.width * width / 100).toBeCloseTo(24);
    expect(mark.left + mark.inkLeft * mark.width / 100).toBeCloseTo(17);
    expect(timelinePlacement(99.7, 102, width, false).inkPixels).toBeCloseTo(width * .003);
  }
});

it('keeps compact model and role identities distinct from the actual CLI and raw model ID', () => {
  const base: MonitorAgent = { id: 'a', label: 'OpenCode', roleLabel: '实现专员', brand: 'blue', state: 'completed',
    calls: [], tasks: [], model: 'opencode-go/deepseek-v4.1-flash', reasoning: {mode:'fixed',level:'high',label:'高'} };
  expect(timelineLaneIdentity(base)).toEqual({primary:'DeepSeek V4.1 Flash', secondary:'OpenCode', thinking:'高',
    details:['角色：实现专员', '客户端：OpenCode', '模型 ID：opencode-go/deepseek-v4.1-flash', '思考：高']});
  const meeting = timelineLaneIdentity({...base, id:'role:检验员', label:'检验员', roleLabel:undefined});
  expect(meeting.primary).toBe('检验员');
  expect(meeting.secondary).toBe('DeepSeek V4.1 Flash');
  expect(meeting.details.join(' ')).not.toContain('客户端：opencode-go');
  expect(timelineLaneIdentity({...base,model:undefined,reasoning:undefined}).thinking).toBeUndefined();
});

it('stacks genuinely overlapping 24px targets within one member row without discarding a receipt', () => {
  const start = '2026-12-20T00:00:00Z';
  const agent: MonitorAgent = {id:'a',label:'A',brand:'blue',state:'completed',tasks:[],calls:
    [0,1,2].map(i=>({id:'receipt-'+i,runId:'r',runTitle:'测试',agentId:'a',agentLabel:'A',role:'implement',
      title:'即时回执 '+i,description:'',status:'completed',startedAt:start,finishedAt:start}))};
  const html=renderToStaticMarkup(<MonitorTimeline agents={[agent]} now={Date.parse(start)} onCall={()=>{}} />);
  expect(html.match(/class="monitor-track-row"/g)).toHaveLength(3);
  expect(html.match(/class="monitor-lane-label"/g)).toHaveLength(1);
  expect(html.match(/class="monitor-span"/g)).toHaveLength(3);
  expect(html).toContain('3 个调用已返回');
});
