import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { DeliveryReviewDesk, deliveryDiffScope, deliveryReviewNodes, reviewsForDelivery } from '../src/components/run/DeliveryReviewDesk';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const item = (id: string, extra: Partial<WorkflowNode>): WorkflowNode => ({
  id, title: id, description: '', type: 'implement', status: 'completed', agent: 'fixture', files: [],
  dependsOn: [], attempts: 0, ...extra,
});
const sha = 'b'.repeat(40);
const delivery = { revision: 'v2', files: [{ path: 'a.js', bytes: 100 }], removed: [], fileCount: 1 };
const run = (nodes: WorkflowNode[]) => ({ nodes }) as WorkflowRunDetail;
describe('delivery review desk', () => {
  it('puts blocked and stale evidence before other completed and untouched tasks', () => {
    const data = run([
      item('waiting', { status: 'ready' }), item('validation-approval', { type: 'approval' }),
      item('current', { delivery }), item('stale', {
        delivery, publishedCommit: sha, verification: { rule: 'nonempty-files-v1', status: 'passed', at: '2026-12-10',
          commit: 'a'.repeat(40), revision: 'v1', checks: [{ path: 'a.js', reason: 'not empty', status: 'passed' }] },
      }), item('blocked', { status: 'failed' }),
    ]);
    expect(deliveryReviewNodes(data).map(node => node.id)).toEqual(['blocked', 'stale', 'current', 'waiting']);
  });

  it('does not relabel an in-flight response after a retry changes the commit', () => {
    const old = 'a'.repeat(40);
    const response = { comparison: { baseCommit: 'c'.repeat(40), commit: old }, scope: 'published' as const, diff: '+old', files: ['a.js'], bytes: 4 };
    expect(deliveryDiffScope(item('impl', { publishedCommit: old }), response)).toBe('published');
    expect(deliveryDiffScope(item('impl', { publishedCommit: sha }), response)).toBe('outdated');
    expect(deliveryDiffScope(item('impl', { publishedCommit: old, status: 'running' }), response)).toBe('outdated');
    expect(deliveryDiffScope(item('impl', { publishedCommit: sha }), { ...response, comparison: undefined })).toBe('legacy');
  });

  it('identifies review verdict scope by exact published commit, never by a matching task name', () => {
    const target = item('impl', { publishedCommit: sha });
    const data = run([
      target, item('old', { type: 'review', reviewVerdict: 'approved', verifiedInputs: [{ nodeId: 'impl', commit: 'a'.repeat(40) }] }),
      item('new', { type: 'review', reviewVerdict: 'changes_requested', verifiedInputs: [{ nodeId: 'impl', commit: sha }] }),
      item('claim', { type: 'review', reviewVerdict: 'approved' }),
    ]);
    expect(reviewsForDelivery(data, target).map(row => [row.id, row.current])).toEqual([['old', false], ['new', true]]);
  });
});

describe('delivery review deep links', () => {
  const nodes = [item('first', { delivery, publishedCommit: sha }), item('second', { publishedCommit: 'c'.repeat(40) })];
  const render = (query: string, available = nodes) => renderToStaticMarkup(createElement(
    StaticRouter, { location: '/runs/example?view=plan' + query },
    createElement(DeliveryReviewDesk, { run: run(available), live: true, fixedBehaviorRevision: 'v1' }),
  ));

  it('follows the current URL and defaults only when no node was requested', () => {
    expect(render('')).toContain('a.js');
    const second = render('&deliveryNode=second');
    expect(second).toContain('c'.repeat(40));
    expect(second).not.toContain('a.js');
    expect(render('&deliveryNode=first')).toContain('a.js');
    expect(render('', [])).toBe('');
  });

  it.each(['&deliveryNode=missing', '&deliveryNode=', '&deliveryNode=second&deliveryNode=first'])(
    'requires an explicit replacement for %s instead of leaking another task', query => {
      const html = render(query);
      expect(html).toContain('指定的交付节点不可用');
      expect(html).toContain('请选择交付节点');
      expect(html).toMatch(/<select[^>]*required/);
      expect(html).toContain('查看验收');
      for (const text of [sha, 'a.js', 'data-delivery-diff', '查看节点记录', '审查记录', '当前交付提交']) {
        expect(html).not.toContain(text);
      }
    });

  it('removes evidence when a selected node disappears, even if no other deliveries remain', () => {
    expect(render('&deliveryNode=second', nodes.slice(0, 1))).toContain('data-delivery-unavailable');
    const html = render('&deliveryNode=second', []);
    expect(html).toContain('暂无可验收的节点');
    expect(html).not.toContain('<select');
  });
});
