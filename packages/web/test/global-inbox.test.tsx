import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { currentInboxItem, GlobalInbox, useGlobalInbox } from '../src/components/layout/GlobalInbox';
import type { InboxEntry, useInboxData } from '../src/components/home/WorkbenchInbox';

const approval: InboxEntry = {
  id: 'approval:fixture:release', kind: 'approval', title: '确认版本 A', evidence: '交付待确认',
  href: '/runs/fixture?view=graph&node=release', at: '2026-12-13T10:00:00Z',
};
function markup(data: ReturnType<typeof useInboxData>) {
  function View() {
    return <GlobalInbox state={useGlobalInbox()} data={data} reload={async () => {}} />;
  }
  return renderToStaticMarkup(<StaticRouter><View /></StaticRouter>);
}

it('opens exact approval evidence without rendering a parallel approval action', () => {
  const html = markup({ entries: [approval], message: null, ready: true, unavailable: false, loading: false, refresh() {} });
  expect(html).toContain('查看审批');
  expect(html).toContain('href="/runs/fixture?view=graph&amp;node=release"');
  expect(html).toContain('确认版本 A');
  expect(html).not.toMatch(/>批准<|>驳回<|批量通过/);
});

it('degrades unavailable details to a run link and never reports offline as empty', () => {
  const failed = { message: '无法确认', ready: false, unavailable: true, loading: false, refresh() {} };
  const html = markup({ ...failed, entries: [{ ...approval, href: '/runs/fixture?view=graph', exact: false }] });
  expect(html).toContain('查看运行');
  expect(html).not.toContain('查看审批');
  const offline = markup({ ...failed, entries: [] });
  expect(offline).toContain('待办状态尚未核实');
  expect(offline).not.toMatch(/0 项待处理|暂时没有需要你决定/);
});

it('never replaces an explicitly selected item with another action after an update', () => {
  const first = { ...approval, id: 'next' };
  expect(currentInboxItem([first], approval.id)).toBeUndefined();
  expect(currentInboxItem([first])).toBe(first);
});
