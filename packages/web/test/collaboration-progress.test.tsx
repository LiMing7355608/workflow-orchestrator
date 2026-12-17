import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CollaborationProgress } from '../src/components/ui/CollaborationProgress';
import { Progress } from '../src/components/ui/Progress';

describe('Lop collaboration progress', () => {
  it('shows the confirmed task count and preserves intermediate precision in the rail', () => {
    const html = renderToStaticMarkup(<CollaborationProgress done={2} total={3} status="running" active />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuemax="3"');
    expect(html).toContain('aria-valuenow="2"');
    expect(html).toContain('aria-valuetext="2 / 3 项已完成"');
    expect(html).toContain('--progress-ratio:0.6666666666666666');
    expect(html).toContain('data-progress-active="true"');
    expect(html).toContain('data-mood="running"');
  });

  it('never simulates forward progress while work is running without a completed task', () => {
    const html = renderToStaticMarkup(<CollaborationProgress done={0} total={9} status="running" active />);
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('--progress-x:0%');
  });

  it.each([
    ['paused', 'interrupted'], ['waiting_for_boss', 'waiting'], ['failed', 'failed'], ['completed', 'completed'],
  ] as const)('uses a non-working mood when %s', (status, mood) => {
    const html = renderToStaticMarkup(<CollaborationProgress done={3} total={3} status={status} active />);
    expect(html).toContain('data-progress-active="false"');
    expect(html).toContain('data-mood="' + mood + '"');
    expect(html).toContain('aria-valuenow="3"');
  });

  it('does not claim progress when the confirmed task graph is still missing', () => {
    expect(renderToStaticMarkup(<CollaborationProgress done={0} total={0} status="draft" />)).toBe('');
  });
});

it('uses a visual transform and keeps the header percentage accessible', () => {
  const html = renderToStaticMarkup(<Progress value={35} label="整体运行进度" />);
  expect(html).toContain('aria-valuenow="35"');
  expect(html).toContain('transform:scaleX(0.35)');
  expect(html).toContain('motion-reduce:transition-none');
  expect(renderToStaticMarkup(<Progress value={Number.NaN} />)).toContain('aria-valuenow="0"');
});
