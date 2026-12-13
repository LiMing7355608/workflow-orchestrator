import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { FixedBehaviorEvidence } from '../src/components/run/FixedBehaviorComparison';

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
