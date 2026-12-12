import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { RecentRunItem } from '../src/components/home/RecentRunItem';
import { RunOverview } from '../src/components/home/RunOverview';
import { inboxEntries, WorkbenchInbox } from '../src/components/home/WorkbenchInbox';
import type { WorkflowRunSummary, WorkflowRunDetail } from '../src/types/workflow';

const failed = {
  title: '交付核验', id: 'failed', status: 'failed', progress: 10, nodeCount: 2,
  updatedAt: '2026-12-10T16:01:44Z',
} as WorkflowRunSummary;

it('shows a single set of six filters, preserves demo mode and handles empty runs', () => {
  const html = renderToStaticMarkup(<StaticRouter>
    <RunOverview runs={[]} path={url => url + '&demo=1'} />
  </StaticRouter>);
  expect(html.match(/data-run-state=/g)).toHaveLength(6);
  expect(html.match(/demo=1/g)).toHaveLength(6);
  expect(html).not.toMatch(/NaN|Infinity/);
});

it('uses graph presence to distinguish planning failure from execution failure', () => {
  const render = (nodeCount: number) => renderToStaticMarkup(<StaticRouter>
    <RecentRunItem run={{ ...failed, nodeCount }} />
  </StaticRouter>);
  expect(render(3)).toContain('执行受阻');
  expect(render(0)).toContain('拆解失败');
  expect(render(3)).toContain('view=events&amp;focus=failure');
});

it('does not claim confirmed or empty when inbox data has not loaded', () => {
  for (const live of [true, false]) {
    const html = renderToStaticMarkup(<StaticRouter><WorkbenchInbox runs={[]} live={live} /></StaticRouter>);
    expect(html).not.toMatch(/项已确认|0 项待处理|暂无待处理事项/);
    expect(html).toContain(live ? '正在更新待办' : '工作区离线');
  }
});

it('includes an actionable draft once, not paused or already completed runs', () => {
  const record = { ...failed, id: 'draft 1', status: 'waiting_for_boss', nodes: [],
    planDraft: { revision: 'v1', at: failed.updatedAt } } as WorkflowRunDetail;
  const details = { [record.id]: record };
  expect(inboxEntries([record], details, [])).toMatchObject([
    { kind: 'draft', href: '/runs/draft%201?view=plan' },
  ]);
  expect(inboxEntries([{ ...record, status: 'paused' }], details, [])).toHaveLength(0);
});
