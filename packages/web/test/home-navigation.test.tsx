import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { HomePage } from '../src/pages/HomePage';
import { seedRuns } from '../src/data/seed';

const fixture = vi.hoisted(() => ({ source: 'live', empty: false, cached: false }));
vi.mock('../src/lib/run-list-source', () => ({
  useRunListSource: () => ({
    source: fixture.source,
    runs: fixture.empty ? [] : [{ ...seedRuns[0], id: 'paused-run', status: 'paused', progress: 27 }],
    lastReadAt: fixture.source === 'live' || fixture.cached ? 1 : undefined,
    reload() {},
    path: (url: string) => fixture.source === 'demo' ? url + (url.includes('?') ? '&' : '?') + 'demo=1' : url,
  }),
}));

function render(source: string, empty = false, cached = false) {
  Object.assign(fixture, { source, empty, cached });
  const html = renderToStaticMarkup(<StaticRouter location="/"><HomePage /></StaticRouter>);
  expect(html).not.toMatch(/流程导览|view=(plan|graph|monitor)/);
  expect(html.match(/href="\/new"/g)).toHaveLength(1);
  return html;
}

describe('home navigation', () => {
  it('opens the selected paused run without guessing the next action', () => {
    const html = render('live');
    expect(html).toContain('href="/runs/paused-run"');
    expect(html).toContain('27%');
    expect(html).toContain('已暂停');
    expect(html).toContain('data-workbench-inbox');
    expect(html).not.toContain('写下目标');
  });

  it('guides only a confirmed empty workspace', () => {
    expect(render('live', true)).toContain('写下目标');
    for (const source of ['offline', 'checking']) {
      expect(render(source, true)).not.toContain('data-home-recent');
      expect(render(source, true, true)).not.toContain('写下目标');
    }
    expect(render('offline', false, true)).toContain('工作区离线');
  });

  it('keeps example links in replay and excludes live inbox actions', () => {
    const html = render('demo');
    expect(html).toContain('href="/runs/paused-run?demo=1"');
    expect(html).toContain('href="/runs?demo=1"');
    expect(html).not.toContain('data-workbench-inbox');
  });
});
