import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { affectsDeliveryIndex, clearDeliveryPin, deliveryDeskQuery, deliveryLink, deliveryMatches, matchesDeliveryVersion, type DeliveryIndex, type DeliveryItem } from '../src/lib/delivery-library';
import { fetchDeliveryIndex } from '../src/lib/api';
import { PublishedTasks } from '../src/pages/DeliveryLibraryPage';
import type { WorkflowRunDetail } from '../src/types/workflow';

const snapshot = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/use-live-snapshot', () => ({ useLiveSnapshot: snapshot }));

const item: DeliveryItem = {
  runId: 'inspection-7', runTitle: '巡点 APP', nodeTitle: '照片上传', nodeId: 'i-2',
  at: '2026-12-10T05:00:00.000Z', fileCount: 3, removedCount: 1,
  commit: 'a'.repeat(40), revision: 'deliver-5', evidence: 'passed',
};
const index: DeliveryIndex = { items: [item], total: 1, unavailableCount: 0, frozenCount: 0, runner: 'real' };
const run = {
  id: item.runId, nodes: [{ id: item.nodeId, type: 'implement', status: 'completed', finishedAt: item.at, publishedCommit: item.commit, delivery: { revision: item.revision } }],
} as WorkflowRunDetail;
const url = (target: 'review' | 'evidence') => new URL(deliveryLink(item, target), 'https://local.test');
function render(data: DeliveryIndex | null, path = '/preview', loading = false) {
  snapshot.mockReturnValue({ data, loading, connected: !!data, reload: vi.fn(), refresh: vi.fn() });
  return renderToStaticMarkup(<StaticRouter location={path}><PublishedTasks runId={item.runId} /></StaticRouter>);
}
afterEach(() => { vi.unstubAllGlobals(); snapshot.mockReset(); });

describe('任务清单', () => {
  it('reads one no-store summary, never individual runs', async () => {
    const fetch = vi.fn(async () => Response.json(index));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchDeliveryIndex()).toEqual(index);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/deliveries', expect.objectContaining({ cache: 'no-store' }));
  });

  it('matches multiple terms across titles, specific task IDs, short SHAs and version IDs in source order', () => {
    const older = { ...item, nodeId: 'i-1', revision: 'deliver-2' };
    const rows = [item, older];
    expect(deliveryMatches(rows, ' App   照片 AaAaaAa i-2 ')).toEqual([item]);
    expect(deliveryMatches(rows, 'inspection-7 DELIVER-2')).toEqual([older]);
    expect(deliveryMatches(rows, '未发布')).toEqual([]);
    expect(deliveryMatches(rows, '')).toEqual(rows);
  });

  it('keeps evidence distinct from approval, shows exclusions and does not mount mutation forms', () => {
    const items = (['failed', 'stale', 'unverified', 'passed'] as const).map((evidence, i) => ({ ...item, evidence, nodeId: 'i-' + i }));
    const page = render({ ...index, items, total: 525, runner: 'mock', frozenCount: 2, unavailableCount: 1 });
    for (const text of ['规则通过', '规则未通过', '未核验', '凭证已过期', '不代表人工批准', '回放模式', '2 条', '1 条未载入', '525 项', '删除 1 个'])
      expect(page).toContain(text);
    expect(page.match(/data-delivery-item=/g)).toHaveLength(items.length);
    expect(page).toContain('<summary>');
    expect(page).toContain('data-delivery-jump="workbench"');
    expect(page).toContain(deliveryLink(items[0]!, 'workbench').replaceAll('&', '&amp;'));
    expect(page).not.toMatch(/已批准|<form|重跑任务/);
  });

  it('never shows another run’s published files even on a shared delivery index', () => {
    const page = render({ ...index, items: [item, { ...item, runId: 'another', nodeTitle: '其他运行的任务' }] });
    expect(page).toContain(item.nodeTitle);
    expect(page).not.toContain('其他运行的任务');
  });

  it('limits visible rows and keeps version links independent of title text', () => {
    const items = Array.from({ length: 24 }, (_, i) => ({ ...item, nodeId: 'i-' + i, nodeTitle: '<script>' }));
    const page = render({ ...index, items, total: items.length });
    expect(page.match(/data-delivery-item=/g)).toHaveLength(20);
    expect(page).toContain('显示更多');
    expect(page).not.toContain('<script>');
    expect(page).toContain('expectedCommit=' + item.commit);
    expect(page).toContain('expectedRevision=' + item.revision);
  });

  it('does not read local deliveries in demo or show an empty library for offline/loading', () => {
    const demo = render(index, '/preview?demo=1');
    expect(demo).toContain('示例回放不读取本机交付记录');
    expect(snapshot).not.toHaveBeenCalled();
    expect(demo).not.toContain(item.nodeTitle);
    const offline = render(null);
    expect(offline).toContain('暂时无法读取任务清单');
    expect(offline).not.toContain('未找到本次运行的已发布任务');
    expect(render(null, '/preview', true)).toContain('正在读取任务清单');
    expect(render({ ...index, items: [], total: 0 })).toContain('未找到本次运行的已发布任务');
  });
});

describe('档案版本定位', () => {
  it.each(['evidence', 'review'] as const)('targets one node and pins both version identifiers: %s', target => {
    const { searchParams: params, pathname } = url(target);
    expect(pathname).toBe('/runs/inspection-7');
    expect(params.get(target === 'review' ? 'deliveryNode' : 'node')).toBe(item.nodeId);
    expect(params.get('view')).toBe(target === 'review' ? 'plan' : 'graph');
    if (target === 'evidence') expect(params.get('section')).toBe('delivery');
    expect(matchesDeliveryVersion(run, params)).toBe(true);
    const current = run.nodes[0]!;
    for (const change of [
      { id: 'another' }, { type: 'review' }, { status: 'running' }, { interruptedAt: item.at },
      { finishedAt: undefined }, { failureReason: '实际失败' }, { pendingPublication: item.commit }, { publishedCommit: 'b'.repeat(40) }, { delivery: { revision: 'later' } },
      { handoff: { observed: { delivery: { revision: 'other' } } } },
      { handoff: { observed: { publishedCommit: 'b'.repeat(40) } } },
    ]) {
      expect(matchesDeliveryVersion({ ...run, nodes: [{ ...current, ...change }] } as WorkflowRunDetail, params)).toBe(false);
    }
    expect(matchesDeliveryVersion({ ...run, nodes: [current, current] }, params)).toBe(false);
    expect(matchesDeliveryVersion({ ...run, nodes: [] }, params)).toBe(false);
    params.append('expectedCommit', item.commit);
    expect(matchesDeliveryVersion(run, params)).toBe(false);
  });

  it('preserves the version when moving between two panels and clears it when switching tasks', () => {
    const params = url('evidence').searchParams;
    const review = new URLSearchParams(deliveryDeskQuery(params, item.nodeId));
    const log = new URLSearchParams(deliveryDeskQuery(review, item.nodeId, true));
    expect(log.get('expectedCommit')).toBe(item.commit);
    expect(log.get('expectedRevision')).toBe(item.revision);
    expect(matchesDeliveryVersion(run, log)).toBe(true);
    expect(deliveryDeskQuery(log, 'another')).toBe('?view=plan&deliveryNode=another');
    expect(clearDeliveryPin(log).has('expectedRevision')).toBe(false);
    expect(log.has('expectedCommit')).toBe(false);
  });

  it('allows a recorded completed delivery with stale proof even if the artifact gate derived a failure', () => {
    const gated = { ...run, nodes: [{ ...run.nodes[0]!, status: 'failed' as const }] };
    expect(matchesDeliveryVersion(gated, url('review').searchParams)).toBe(true);
  });

  it('refreshes for relevant state changes, not for every agent message', () => {
    for (const type of ['node.completed', 'node.published', 'node.reset', 'node.interrupted', 'run.deleted', 'dag.amended'])
      expect(affectsDeliveryIndex(type)).toBe(true);
    for (const type of ['agent.activity', 'agent.output', 'agent.usage', 'meeting.updated', 'node.message', 'role.message'])
      expect(affectsDeliveryIndex(type)).toBe(false);
  });

  it('rejects ambiguous or incomplete pinned links without breaking legacy routes', () => {
    const params = url('review').searchParams;
    params.append('node', 'another');
    expect(matchesDeliveryVersion(run, params)).toBe(false);
    params.delete('node');
    params.delete('expectedRevision');
    expect(matchesDeliveryVersion(run, params)).toBe(false);
    params.delete('expectedCommit');
    expect(matchesDeliveryVersion(run, params)).toBe(true);
  });
});
