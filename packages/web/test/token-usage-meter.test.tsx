import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TokenUsageMeter, usageMeterSummary } from '../src/components/run/TokenUsageMeter';
import type { TokenUsageView } from '../src/types/operations';

const usage = (overrides: Partial<TokenUsageView>={}):TokenUsageView => ({
  tracked:8,reported:5,totalsReported:5,total:299311,
  rows:[{id:'r',agentId:'opencode',title:'已记录调用',startedAt:'2026-12-27T09:00:00Z',status:'completed',tokens:{input:192380,total:205000}}],
  ...overrides,
});
describe('compact usage meter',()=>{
  it('draws reporting coverage, not a fake input/total or quota percentage',()=>{
    const view=usageMeterSummary(usage());
    expect(view).toMatchObject({total:299311,recentInput:192380,coverage:5/8,display:'299,311',exact:'299,311',state:'partial',coverageLabel:'5 / 8 次调用'});
    const html=renderToStaticMarkup(<TokenUsageMeter data={usage()}/>);
    expect(html).toContain('data-usage-coverage="0.625"');
    expect(html).toContain('stroke-dasharray="62.5 100"');
    expect(html).toContain('>299,311</strong>');
    expect(html).toContain('>部分</span>');
    expect(html).toContain('最近有记录的输入 192,380');
    expect(html).toContain('仪表不是上下文占用比例');
    expect(html).not.toContain('>192,380<');
  });
  it('does not label a meeting with an unknown historical denominator as fully reported',()=>{
    const history=usage({tracked:2,reported:2,totalsReported:2,total:123,historyIncomplete:true,measurementIncomplete:false});
    expect(usageMeterSummary(history)).toMatchObject({state:'partial',label:'部分',coverage:undefined,coverageLabel:'历史记录不完整',knownCoverageLabel:'2 / 2 次调用'});
    const html=renderToStaticMarkup(<TokenUsageMeter scope="meeting" data={history}/>);
    expect(html).toContain('data-usage-scope="meeting"');
    expect(html).toContain('data-usage-coverage="unknown"');
    expect(html).toContain('已记录范围 2 / 2 次调用');
    expect(html).not.toContain('class="usage-dial-fill"');
    const legacy=usage({tracked:0,reported:0,totalsReported:0,total:undefined,rows:[],historyIncomplete:true});
    expect(usageMeterSummary(legacy)).toMatchObject({state:'unreported',label:'历史未报',display:'—',coverage:undefined});
  });
  it('shows even fully reported measured subtotals as partial while a meeting cannot be settled',()=>{
    const pending=usage({tracked:1,reported:1,totalsReported:1,total:15,measurementIncomplete:true});
    expect(usageMeterSummary(pending)).toMatchObject({state:'partial',display:'15',coverage:1});
    const html=renderToStaticMarkup(<TokenUsageMeter scope="meeting" data={pending}/>);
    expect(html).toContain('部分调用尚未结算或回执不完整');
    expect(html).toContain('没有价格数据，不代表实际费用');
  });
  it('preserves a true zero and records all-reported separately',()=>{
    const data=usage({tracked:1,reported:1,totalsReported:1,total:0,rows:[]});
    expect(usageMeterSummary(data)).toMatchObject({state:'complete',display:'0',coverage:1});
    expect(renderToStaticMarkup(<TokenUsageMeter data={data}/>)).toContain('>0</strong>');
  });
  it.each([
    [null,true,'loading'],
    [null,false,'unavailable'],
    [usage({tracked:0,reported:0,totalsReported:0,total:undefined,rows:[]}),false,'empty'],
    [usage({tracked:3,reported:0,totalsReported:0,total:undefined,rows:[]}),false,'unreported'],
  ] as const)('preserves missing usage accurately',(data,loading,state)=>{
    const view=usageMeterSummary(data,loading);
    expect(view).toMatchObject({display:'—',state});
    const html=renderToStaticMarkup(<TokenUsageMeter data={data} loading={loading}/>);
    expect(html).not.toContain('class="usage-dial-fill"');
    expect(html).not.toContain('>0</strong>');
  });
  it('keeps exact large token totals for details, compact in header and does not invent a valid coverage denominator',()=>{
    const data=usage({total:12345678,tracked:3,totalsReported:4});
    const view=usageMeterSummary(data);
    expect(view).toMatchObject({exact:'12,345,678',display:'12.3M',coverage:undefined,state:'unknown'});
    const html=renderToStaticMarkup(<TokenUsageMeter data={data}/>);
    expect(html).toContain('>12.3M</strong>');
    expect(html).toContain('12,345,678');
    expect(html).toContain('data-usage-coverage="unknown"');
    expect(html).not.toContain('class="usage-dial-fill"');
  });
});
