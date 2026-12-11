import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TokenUsageDetails } from '../src/components/monitor/TokenUsageDetails';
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
