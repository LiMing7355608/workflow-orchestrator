import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { NodeDetailPanel } from '../src/components/run/NodeDetailPanel';
import { getRunDetail } from '../src/data/run-detail';
import type { WorkflowNode } from '../src/types/workflow';

vi.mock('react-dom', async importOriginal => ({
  ...await importOriginal<typeof import('react-dom')>(),
  createPortal: (children: ReactNode) => children,
}));
afterEach(() => vi.unstubAllGlobals());

function header(overrides: Partial<WorkflowNode>) {
  vi.stubGlobal('document', { body: {} });
  const base = getRunDetail('run-collab-core')!;
  const node: WorkflowNode = { ...base.nodes[0]!, type: 'implement', failureReason: undefined, ...overrides };
  const html = renderToStaticMarkup(<StaticRouter location="/runs/example?view=graph"><NodeDetailPanel
    run={{ ...base, nodes: [node] }} node={node} onClose={() => {}} onSelectNode={() => {}} /></StaticRouter>);
  const match = /<header\b[^>]*>([\s\S]*?)<\/header>/.exec(html);
  expect(match).not.toBeNull();
  return match![1]!;
}

it('separates the concise reason from the node identity without dropping any delivery paths', () => {
  const summary = '节点产物保存失败：未找到已写入的交付文件。';
  const paths = ['visuals/captures/v2/candidate/chrome-1920-dashboard.png', 'visuals/captures/v2/candidate/chrome-390-dashboard.png'];
  const reason = summary + paths.join('、') + '\n  最后一项';
  const h = header({ title: '离线候选包', status: 'failed', failureReason: reason });
  const identity = h.split('<h2')[0];
  expect(identity).toContain('实现节点');
  expect(identity).toContain('失败');
  expect(identity).toContain('关闭节点详情');
  expect(identity).not.toContain(paths[0]);
  expect(h.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1]).toContain(summary);
  expect(h.match(/<summary\b[^>]*>([\s\S]*?)<\/summary>/)?.[1]).not.toContain(paths[0]);
  expect(h).toContain(reason);
  expect(h).toContain('复制完整失败原因');
});

it('keeps an unpunctuated error selectable and does not fabricate a shorter explanation', () => {
  const reason = 'captures/' + 'x'.repeat(350) + '/review.png';
  expect(header({ status: 'failed', failureReason: reason })).toContain(reason);
});

it.each([
  ['completed', 'approval', '审批节点', '已完成'],
  ['ready', 'implement', '实现节点', '就绪'],
  ['pending', 'route', '编排节点', '待执行'],
  ['running', 'review', '审查节点', '运行中'],
] as const)('retains the recorded %s status and no empty failure disclosure', (status, type, role, label) => {
  const h = header({ status, type });
  expect(h).toContain(role);
  expect(h).toContain(label);
  expect(h).not.toContain('复制完整失败原因');
  expect(h).not.toContain('<details');
});
