import { describe, expect, it } from 'vitest';
import { quickMatches } from '../src/components/layout/WorkspaceShortcuts';
import { seedRuns } from '../src/data/seed';

const runs = Array.from({ length: 12 }, (_, index) => ({
  ...seedRuns[0]!,
  id: 'run-' + index, title: '巡点 App', goal: '未公开目标', summary: '内部摘要',
  updatedAt: new Date(2026, 0, index + 1).toISOString(),
  status: index === 2 ? 'failed' as const : 'paused' as const,
}));

describe('workspace quick jump', () => {
  it('keeps an empty query navigation-only and preserves command search', () => {
    expect(quickMatches('   ', runs).total).toBe(0);
    expect(quickMatches('管理 模型', []).pages.map(page => page.to)).toEqual(['/settings']);
  });

  it('intersects title, id and localized status without searching private fields', () => {
    expect(quickMatches('  失败   APP run-2 ', runs).matches).toEqual([runs[2]]);
    for (const term of ['未公开目标', '内部摘要']) expect(quickMatches(term, runs).total).toBe(0);
  });

  it('prioritizes an exact id over a newer prefix match', () => {
    expect(quickMatches('RUN-1', runs).matches.map(run => run.id)).toEqual(['run-1', 'run-11', 'run-10']);
  });

  it('routes scoped searches to the requested view without leaking other commands', () => {
    const events = quickMatches(' 事件：失败 巡点', runs);
    expect(events.pages).toEqual([]);
    expect(events.matches).toEqual([runs[2]]);
    expect(events.destination('a/b?#')).toBe('/runs/a%2Fb%3F%23?view=events');
    expect(quickMatches('监控: ', runs).total).toBe(12);
    expect(quickMatches('MONITOR:run-1', runs).destination('run-1')).toBe('/runs/run-1?view=monitor');
    expect(quickMatches('事件流：内部摘要', runs).total).toBe(0);
    expect(quickMatches('监控', runs).destination('run-1')).toBe('/runs/run-1');
  });

  it('limits results without reordering the original list or hiding the count', () => {
    const { matches, total } = quickMatches('巡点', Object.freeze(runs));
    expect(total).toBe(12);
    expect(matches).toHaveLength(8);
    expect(matches[0]).toBe(runs[11]);
    expect(runs[0]?.id).toBe('run-0');
  });
});
