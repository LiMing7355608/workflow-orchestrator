import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TokenPageSummary, TokenUsageDetails } from '../src/components/monitor/TokenUsageDetails';
import { MonitorMetrics } from '../src/components/monitor/MonitorMetrics';

it('shows unknown as a dash and observed zero as zero, with coverage rather than costs', () => {
  const usage = {tracked:2,reported:1,totalsReported:1,total:0,rows:[
    {id:'a',agentId:'gemini',agentLabel:'Gemini',source:'gemini' as const,reportedModel:'gemini-fixture',title:'任务 A',attempt:2,startedAt:'2026-12-11T03:01:00Z',status:'completed' as const,tokens:{total:0}},
    {id:'b',agentId:'other',title:'任务 B',startedAt:'2026-12-11T03:00:00Z',finishedAt:'2026-12-11T03:01:00Z',status:'failed' as const},
  ]};
  const markup = renderToStaticMarkup(<TokenUsageDetails usage={usage} nodes={[]} onNode={()=>{}} />);
  expect(markup).toContain('已采集 1/2 次');
  expect(markup).toContain('第 2 轮');
  expect(markup).toContain('Gemini CLI');
  expect(markup).toContain('gemini-fixture');
  expect(markup).toContain('未回报用量');
  expect(markup).toContain('>0</td>');
  expect(markup).toContain('>—</td>');
  expect(renderToStaticMarkup(<MonitorMetrics usage={usage} calls={[]} available />)).toContain('有总量 1 / 2 次');
  expect(renderToStaticMarkup(<TokenUsageDetails usage={{tracked:0,reported:0,totalsReported:0,rows:[]}} nodes={[]} onNode={()=>{}} />)).toContain('暂无上报记录');
});

it('puts unsupported and missing usage in distinct states, not a false zero', () => {
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available={false} />)).toContain('用量记录未读取');
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{tracked:0,reported:0,totalsReported:0,rows:[]}} />))
    .toContain('本次运行没有用量采集记录');
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{tracked:1,reported:0,totalsReported:0,rows:[]}} />))
    .toContain('客户端未上报 Token');
});

it('shows meaningful breakdown even without a total, and keeps reasoning/cache separate', () => {
  const view = renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{
    tracked: 2, reported: 1, totalsReported: 0, rows: [],
    fields: { input: { reported: 1, subtotal: 900 }, cacheRead: { reported: 1, subtotal: 0 } },
  }} />);
  expect(view).toContain('已上报用量明细，暂无总量');
  expect(view).toContain('>900<');
  expect(view).toContain('>0<');
  expect(view).toContain('缓存读取');
  expect(view).not.toContain('执行时长中位数');
});

it('draws an input/output mix only when both fields cover the same full call set', () => {
  const base = { tracked: 2, reported: 2, totalsReported: 1, rows: [] };
  const fields = { input: { reported: 2, subtotal: 80 }, output: { reported: 2, subtotal: 20 } };
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{ ...base, fields }} />))
    .toContain('aria-label="输入 80，输出 20"');
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{ ...base, fields: { ...fields, output: { ...fields.output, reported: 1 } } }} />))
    .not.toContain('monitor-insight-mix');
});

it('counts a structured tool invocation once across its lifecycle, and leaves no capture unknown', () => {
  const event = { at: '2026-12-11T03:00:00Z', message: 'read', type: 'agent' as const, kind: 'tool' as const, toolCallId: 'tool-1', agent: 'a' };
  const view = renderToStaticMarkup(<MonitorMetrics calls={[]} available events={[
    { ...event, id: '1', toolPhase: 'tool_started' },
    { ...event, id: '2', toolPhase: 'tool_completed' },
  ]} />);
  expect(view).toMatch(/已观测工具调用<\/dt><dd>1<\/dd>/);
  expect(renderToStaticMarkup(<MonitorMetrics calls={[]} available />)).toMatch(/已观测工具调用<\/dt><dd>—<\/dd>/);
});

it('uses run-scoped outcomes even when the timeline no longer contains those calls', () => {
  const view=renderToStaticMarkup(<MonitorMetrics calls={[]} available usage={{
    tracked:4,reported:0,totalsReported:0,rows:[],calls:{completed:1,failed:1,pending:1,interrupted:1},
  }}/>);
  expect(view).toContain('成功 1 / 2 次 · 50%');
  expect(view).toMatch(/模型调用<\/dt><dd>4<\/dd>/);
  expect(view).toMatch(/失败调用<\/dt><dd data-issue="true">1<\/dd>/);
  expect(view).not.toContain('时间轴记录');
});

it('separates tool identifiers reused by different model calls', () => {
  const entry={at:'2026-12-13T08:00:00Z',agent:'agent',nodeId:'x',type:'agent' as const,kind:'tool' as const,
    message:'read',toolPhase:'tool_started' as const,toolCallId:'same-id'};
  const html=renderToStaticMarkup(<MonitorMetrics calls={[]} available events={[
    {...entry,id:'1',callId:'first'}, {...entry,id:'2',callId:'second'},
  ]}/>);
  expect(html).toMatch(/已观测工具调用<\/dt><dd>2<\/dd>/);
});

it('distinguishes a settled page from zero matches and a populated range', () => {
  const summary = (start:number, end:number, matched:number) =>
    renderToStaticMarkup(<TokenPageSummary page={{start,end,matched}} filtered />);
  expect(summary(0,0,2)).toContain('仍有 2 次调用，请返回上一页查看');
  expect(summary(0,0,2)).not.toContain('显示');
  expect(summary(0,0,0)).toBe('');
  expect(summary(1,2,2)).toContain('显示 1–2 / 2 次 · 当前筛选');
});

it('labels Claude SDK main-loop usage separately from full-session spend', () => {
  const markup = renderToStaticMarkup(<TokenUsageDetails nodes={[]} onNode={()=>{}} usage={{
    tracked:1, reported:1, totalsReported:1, total:21, rows:[{
      id:'a', agentId:'claude', source:'claude-sdk', title:'核验', startedAt:'2026-12-11T03:01:00Z',
      status:'completed', tokens:{input:16,output:5,cacheRead:4,cacheWrite:2,total:21},
    }],
  }} />);
  expect(markup).toContain('Claude SDK（主循环）');
  expect(markup).toContain('>21</td>');
});
