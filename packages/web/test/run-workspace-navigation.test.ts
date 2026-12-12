import { describe, expect, it } from 'vitest';
import { availableViews, nextView } from '../src/components/run/run-navigation';
import { filterTaskLayers } from '../src/components/run/task-search';

describe('manual activation run navigation', () => {
  it('skips unavailable views and wraps in both directions', () => {
    const views = availableViews(true, false);
    expect(views).toEqual(['monitor', 'events']);
    expect(nextView(views, 'events', 'ArrowLeft')).toBe('monitor');
    expect(nextView(views, 'monitor', 'ArrowRight')).toBe('events');
  });
  it('permits draft view only once available; does not intercept vertical scroll or Enter', () => {
    const views = availableViews(true, true);
    expect(nextView(views, 'monitor', 'Home')).toBe('plan');
    expect(nextView(views, 'plan', 'End')).toBe('events');
    expect(nextView(views, 'plan', 'Enter')).toBeUndefined();
    expect(nextView(views, 'plan', 'ArrowDown')).toBeUndefined();
    expect(availableViews(false, false)).toEqual(['plan', 'graph', 'board', 'monitor', 'events']);
  });
});
describe('task layer search', () => {
  const layers = [[{ id: 'draft', title: '初始化', files: [] }], [{ id: 'QA-2', title: '复核', files: ['src/foo.ts'], agent:'Ada', deliverables:[{path:'out/report.md'}] }]];
  it('keeps original dependency level numbers and matches across owner, id and planned path', () => {
    expect(filterTaskLayers(layers, '  ada   REPORT.MD ').map(group => group.index)).toEqual([1]);
    expect(filterTaskLayers(layers, 'qa-2 foo')[0]?.tasks[0]?.title).toBe('复核');
    expect(filterTaskLayers(layers, '条件不匹配')).toEqual([]);
    expect(filterTaskLayers(layers, ' ')[1]?.tasks).toBe(layers[1]);
  });
});
