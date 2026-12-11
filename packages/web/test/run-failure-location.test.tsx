import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { RunOverview } from '../src/components/home/RunOverview';
import { RunSourceNotice } from '../src/components/runs/RunSourceNotice';
import { RunFailurePanel } from '../src/components/run/RunFailurePanel';
import { getRunDetail } from '../src/data/run-detail';
import { latestFailedNode, matchingFailedAttempt, runRecordHref } from '../src/lib/failure-location';
import type { RunStatus } from '../src/types/workflow';

const run = getRunDetail('run-collab-core')!;
const finish = '2026-12-11T09:00:02Z';
const later = '2026-12-11T09:00:03Z';
const noop = () => {};
describe('P1 dashboard and failure triage', () => {
  it('links all six statuses to their own record filter', () => {
    const statuses: RunStatus[] = ['draft', 'running', 'waiting_for_boss', 'completed', 'paused', 'failed'];
    const html = renderToStaticMarkup(<StaticRouter><RunOverview runs={statuses.map(status => ({ ...run, status }))} /></StaticRouter>);
    for (const status of statuses) expect(html).toContain('href="/runs?status=' + status + '"');
    expect(html).toContain('共 6 个');
  });
  it('uses a stable failed route and leaves ordinary records alone', () => {
    expect(runRecordHref({ id: 'a ? /', status: 'failed' })).toBe('/runs/a%20%3F%20%2F?view=events&focus=failure');
    expect(runRecordHref({ id: 'a', status: 'completed' })).toBe('/runs/a');
  });
  it('selects only a unique recorded failed attempt at the terminal timestamp', () => {
    const rows = [{ number: 1, scope: 'failed', finishedAt: finish }, { number: 2, scope: 'published', finishedAt: later }];
    expect(matchingFailedAttempt(rows, finish)).toBe(1);
    expect(matchingFailedAttempt(rows, later)).toBeUndefined();
    expect(matchingFailedAttempt(rows)).toBeUndefined();
    expect(matchingFailedAttempt([...rows, { number: 3, scope: 'rejected', finishedAt: finish }], finish)).toBeUndefined();
  });
  it('places the latest failed node first without treating its candidate verification as success', () => {
    const base = run.nodes[0]!;
    const nodes = [{ ...base, id: 'older', status: 'failed' as const, finishedAt: finish },
      { ...base, id: 'newer', type: 'implement' as const, status: 'failed' as const, finishedAt: later, title: '结果校验', failureReason: '结果不一致',
        verification: { schema: 'artifact-check-v1' as const, status: 'failed' as const, at: later, commit: 'a'.repeat(40),
          checks: [{ path: 'result.json', field: 'result', expected: 220, actual: 200.1, status: 'failed' as const, reason: '值不符' }] } }];
    expect(latestFailedNode(nodes)?.id).toBe('newer');
    const html = renderToStaticMarkup(<StaticRouter><RunFailurePanel run={{ ...run, status: 'failed', nodes }} onNode={noop} /></StaticRouter>);
    expect(html).toContain('结果不一致');
    expect(html).toContain('检查未通过');
    expect(html).toContain('200.1');
  });
  it('labels offline data without calling it an empty workspace; examples require a link', () => {
    const html = renderToStaticMarkup(<StaticRouter location="/runs?status=failed"><RunSourceNotice source="offline" reload={noop} /></StaticRouter>);
    expect(html).toContain('尚未读到本地数据');
    expect(html).toContain('重试读取');
    expect(html).toContain('status=failed&amp;demo=1');
  });
});
