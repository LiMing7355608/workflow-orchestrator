import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  matchesFilter, readBaseline, readCandidates, readComparison, type RunComparison, type TaskSummary,
} from '../src/lib/run-comparison';
import { ComparisonResults, RunComparisonPage } from '../src/pages/RunComparisonPage';

const task: TaskSummary = {
  type: 'implement', title: '保存草稿', attempts: 1, dependencies: 0, status: 'completed', verification: 'passed',
};
const base = {
  id: 'run-first', title: '巡点 · 初版', status: 'completed', updatedAt: '', nodeCount: 2,
  completed: 2, failed: 0, attempts: 2, edges: 1, verified: 2,
} as const;
const target = {
  ...base, id: 'run-second', title: '巡点 · 新版', status: 'failed', completed: 1, failed: 1, attempts: 3, verified: 0,
} as const;
const pair: RunComparison = {
  baseline: base, current: target, relation: 'parent', rulesChanged: true,
  rows: [
    { nodeId: 'save', match: 'changed', before: task, changes: ['status', 'attempts', 'verification'],
      after: { ...task, status: 'failed', attempts: 2, verification: 'stale' } },
    { nodeId: 'export', match: 'removed', changes: [], before: { ...task, title: '导出', dependencies: 1 } },
    { nodeId: 'audit', match: 'added', changes: [], after: { ...task, title: '审核', verification: 'unverified', dependencies: 1 } },
  ],
};
const controller = new AbortController();
const read = () => readComparison(target.id, base.id, controller.signal);
const render = (data: RunComparison = pair) => renderToStaticMarkup(
  <StaticRouter><ComparisonResults data={data} readAt={1234} /></StaticRouter>);
const renderPage = (location: string) => renderToStaticMarkup(<StaticRouter location={location}>
  <Routes><Route path="/runs/:runId/compare" element={<RunComparisonPage />} /></Routes>
</StaticRouter>);
function serve(value: unknown, status = 200) {
  const fetch = vi.fn(async () => Response.json(value, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

describe('运行对比 / 只读边界', () => {
  it('distinguishes an omitted baseline from an invalid or duplicate one; never guesses', async () => {
    const fetch = serve(pair);
    expect(readBaseline(target.id, new URLSearchParams())).toBeUndefined();
    for (const query of ['baseline=', 'baseline=+', 'baseline=..', 'baseline=run-second', 'baseline=a&baseline=b']) {
      expect(readBaseline(target.id, new URLSearchParams(query))).toBeNull();
    }
    expect(readBaseline(target.id, new URLSearchParams('baseline=run-first'))).toBe(base.id);
    expect((await readComparison(target.id, target.id, controller.signal)).status).toBe('invalid');
    expect((await readCandidates('/', controller.signal)).status).toBe('invalid');
    expect(renderPage('/runs/first/compare?demo=0&demo=1')).toContain('示例回放不读取');
    expect(renderPage('/runs/bad%20name/compare')).toContain('data-comparison-state="invalid"');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reads only bounded candidates and a specific pair, not full run details', async () => {
    const list = { candidates: [{ ...base, relation: 'parent' }], truncated: false };
    const query = serve(list);
    expect(await readCandidates(target.id, controller.signal)).toEqual({ status: 'ready', value: list });
    expect(query).toHaveBeenCalledWith('/api/runs/run-second/compare', expect.objectContaining({ cache: 'no-store' }));
    const get = serve(pair);
    expect(await read()).toEqual({ status: 'ready', value: pair });
    expect(get).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith('/api/runs/run-second/compare?baseline=run-first',
      expect.objectContaining({ cache: 'no-store' }));
    serve({ ...list, candidates: [...list.candidates, ...list.candidates] });
    expect((await readCandidates(target.id, controller.signal)).status).toBe('inconsistent');
  });
  it('rejects stale identities, rows that contradict totals, unrecognized fields and repeated task ids', async () => {
    for (const bad of [
      { ...pair, current: base }, { ...pair, baseline: target },
      { ...pair, current: { ...target, failed: 0, completed: 2 } },
      { ...pair, current: { ...target, attempts: 99 } }, { ...pair, rulesChanged: undefined },
      { ...pair, rows: pair.rows.slice(1) }, { ...pair, rows: [pair.rows[0], pair.rows[0], pair.rows[2]] },
      { ...pair, rows: pair.rows.map(row => ({ ...row, changes: ['secrets'] })) },
      { ...pair, rows: pair.rows.map(row => ({ ...row, match: 'same' })) },
    ]) {
      serve(bad);
      expect((await read()).status).toBe('inconsistent');
    }
  });
  it.each([[400, 'invalid'], [404, 'unavailable'], [413, 'too_large'], [503, 'offline']] as const)(
    'does not retry or relay raw text on %i', async (status, code) => {
      const get = serve({ error: 'internal message' }, status);
      expect(await read()).toEqual({ status: code });
      expect(get).toHaveBeenCalledOnce();
    });
});

describe('运行对比 / 逐项核对', () => {
  it('shows both sides, only present task links, failure evidence and changed rules', () => {
    const html = render();
    expect(html).toContain('规则通过不代表人工批准');
    expect(html).toContain('验收规则不同');
    expect(html).toContain('时间未记录');
    expect(html).toContain('无此任务');
    expect(html).toContain('凭证已过期');
    expect(html).toContain('未核验');
    expect(html).toContain('/runs/run-first/compare?baseline=run-second');
    expect(html).toContain('/runs/run-second?view=events&amp;focus=failure&amp;failedNode=save');
    expect(html).toContain('/runs/run-first?node=export');
    expect(html).not.toContain('/runs/run-second?node=export');
    expect(html).not.toContain('/runs/run-first?node=audit');
    expect(html).not.toMatch(/重新执行|批准任务|自动通过/);
  });
  it('does not infer a regression for reused task ids; exposes no unescaped title markup', () => {
    const html = render({ ...pair, rows: [{
      nodeId: 'other', changes: ['definition'], match: 'replaced', before: task, after: { ...task, title: '<script>bad()</script>' },
    }] });
    expect(html).toContain('不能据此判断回归');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
  it('finds current issues even on an unchanged task without treating baseline-only failures as live', () => {
    const broken = { ...task, status: 'failed' } as const;
    expect(pair.rows.filter(r => matchesFilter(r, 'attention')).map(r => r.nodeId)).toEqual(['save']);
    expect(matchesFilter({ ...pair.rows[0]!, before: broken, after: task }, 'attention')).toBe(false);
    expect(matchesFilter({ nodeId: 'same', match: 'same', before: broken, after: broken, changes: [] }, 'attention')).toBe(true);
    expect(matchesFilter(pair.rows[1]!, 'removed')).toBe(true);
  });
});
