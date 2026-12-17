import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { WorkspaceCompanion } from '../src/components/layout/WorkspaceCompanion';
import { seedRuns } from '../src/data/seed';
import { RunListContext } from '../src/lib/run-list-source';
import type { WorkflowNode } from '../src/types/workflow';

const liveRun = { ...seedRuns[0]!, status: 'running' as const, recoveryIssue: undefined };
const task: WorkflowNode = {
  id: 'one', title: '实际任务', status: 'running', attempts: 1, type: 'implement',
  agent: 'same-client', description: '', files: [], dependsOn: [],
};
const render = (source: 'live' | 'offline' | 'checking' | 'demo', nodes: WorkflowNode[], held = false) =>
  renderToStaticMarkup(<StaticRouter location="/">
    <RunListContext.Provider value={{ source, runs: [liveRun], reload: async () => {}, path: p => p }}>
      <WorkspaceCompanion current={{ monitor: false, onOpen: () => {}, run: {
        ...liveRun, nodes, recoveryIssue: held ? { kind: 'inconsistent-completion', eventNumber: 4 } : undefined,
      } }} />
    </RunListContext.Provider>
  </StaticRouter>);
const queued: WorkflowNode = { ...task, id: 'queued', status: 'ready' };
const waiting: WorkflowNode = { ...task, id: 'approval', status: 'waiting_approval', type: 'approval' };

it('uses actual active nodes, not providers or ready tasks, for the dock expression', () => {
  expect(render('live', [task, queued])).toContain('data-lop-state="running"');
  const multiple = render('live', [task, { ...task, id: 'two' }, waiting]);
  expect(multiple).toContain('data-lop-state="parallel"');
  expect(multiple).toContain('2 个任务并行中 · 1 项待审批');
  expect(render('live', [{ ...task, type: 'review' }])).toContain('data-lop-state="reviewing"');
  const retried = render('live', [{ ...task, attempts: 2 }]);
  expect(retried).toContain('data-lop-state="retrying"');
  expect(retried).toContain('任务正在重试');
  expect(render('live', [waiting])).toContain('data-lop-state="waiting"');
});

it('never lets retained work or a recovery hold look live beyond its verified source', () => {
  expect(render('live', [task], true)).toContain('data-lop-state="checking"');
  expect(render('live', [task], true)).toContain('恢复待核验');
  expect(render('offline', [task], true)).toContain('data-lop-state="offline"');
  expect(render('offline', [task], true)).not.toContain('恢复待核验');
  expect(render('checking', [task])).toContain('data-lop-state="checking"');
  expect(render('checking', [task])).not.toContain('本次运行中');
  expect(render('demo', [task])).toContain('data-lop-state="idle"');
});
