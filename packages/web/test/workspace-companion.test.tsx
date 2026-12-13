import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { InboxContext } from '../src/components/home/WorkbenchInbox';
import { RunCompanion, WorkspaceCompanion } from '../src/components/layout/WorkspaceCompanion';
import { seedRuns } from '../src/data/seed';
import { RunListContext } from '../src/lib/run-list-source';

const running = { ...seedRuns[0]!, id: 'a/b', status: 'running' as const };
function render(source: 'live' | 'demo' | 'checking' | 'offline', runs = [running]) {
  return renderToStaticMarkup(<StaticRouter location="/">
    <RunListContext.Provider value={{ runs, source, reload: async () => {}, path: p => source === 'demo' ? p + '?demo=1' : p }}>
      <InboxContext.Provider value={{ open: () => true, data: {
        entries: [{ kind: 'meeting', at: '', evidence: '', title: '讨论', id: 'x', href: '/meetings/x' }],
        message: null, ready: true, loading: false, unavailable: false, refresh: () => {},
      } }}>
        <WorkspaceCompanion />
      </InboxContext.Provider>
    </RunListContext.Provider>
  </StaticRouter>);
}

describe('workspace companion', () => {
  it('opens one monitor directly or the running list when there are several', () => {
    expect(render('live')).toContain('href="/runs/a%2Fb?view=monitor"');
    expect(render('live', [running, { ...running, id: 'next' }])).toContain('href="/runs?status=running"');
    expect(render('live', [])).toContain('aria-haspopup="dialog"');
  });
  it('never presents demo, stale snapshots or recovery holds as running', () => {
    for (const source of ['offline', 'checking', 'demo'] as const) {
      expect(render(source)).not.toContain('data-mood="running"');
      expect(render(source)).not.toContain('aria-haspopup');
    }
    expect(render('demo')).toContain('href="/runs?demo=1"');
    expect(render('live', [{ ...running, recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 3 } }])).not.toContain('data-mood="running"');
  });
  it('links the current run to monitoring and events without issuing a command', () => {
    const face = (monitor: boolean) => renderToStaticMarkup(<RunCompanion onOpen={() => {}} run={running} monitor={monitor} />);
    expect(face(false)).toContain('aria-label="打开本次 Agent 监控"');
    expect(face(true)).toContain('aria-label="打开本次事件流"');
    expect(face(true)).toContain('data-mood="running"');
  });
});
