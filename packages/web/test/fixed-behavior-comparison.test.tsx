import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { FixedBehaviorEvidence, LiveBrowserEvidence } from '../src/components/run/FixedBehaviorComparison';

test('shows the observed disagreement, unknown downstream result, and binding separately', () => {
  const original = { over: true, score: '10' }, control = { over: false, score: '10' };
  const page = renderToStaticMarkup(<FixedBehaviorEvidence evidence={{
    browser: 'Edge', profile: 'fixed-v1', source: 'recorded-browser-run', archiveMatchedAt: '2026-12-10T01:00:00.000Z',
    binding: { commit: 'fixture-commit', revision: 'fixture-revision', zipSha256: 'fixture-zip' },
    originalSnapshotSha256: 'original-hash', controlSnapshotSha256: 'control-hash',
    rows: [{ name: '撞墙结束', expected: original, original, control, result: 'regressed' },
      { name: '重新开始', expected: original, original, control: null, result: 'unverified' }],
  }} />);
  for (const marker of ['退化', '10 分 · 已结束', '10 分 · 未结束', '未验证', '前置用例失败', 'fixture-commit', 'fixture-zip', 'control-hash', '本次未运行浏览器', '原版归档核对时间']) {
    expect(page).toContain(marker);
  }
});

test('fresh observations carry exact artifact binding and cannot imply release approval', () => {
  const score = { over: false, score: '10' };
  const page = renderToStaticMarkup(<LiveBrowserEvidence receipt={{
    schema: 'workflow-browser-evidence/v1', source: 'fresh-windows-edge',
    profile: 'fixed-v1', finishedAt: '2026-12-10T01:00:00.000Z', humanApproval: 'unchanged',
    binding: { commit: 'live-commit', revision: 'live-revision', zipSha256: 'live-zip' },
    status: 'unavailable', observations: [{
      variant: 'intentionally-no-wall-end', snapshotSha256: 'control', status: 'unavailable',
      checks: [{ name: 'startup', expected: score, actual: score, status: 'passed' }],
    }],
  }} />);
  for (const marker of ['未取得可验证的行为结果', '不替代人工审批', 'live-commit', 'live-revision', 'live-zip', '未执行', '实测 10 分']) {
    expect(page).toContain(marker);
  }
  expect(page).not.toContain('原版 5 项通过');
});
