import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes, StaticRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { validReceiptList } from '../src/components/run/NodeRetryPreview';
import { RunListContext } from '../src/lib/run-list-source';
import { RecoveryResults, RecoveryWorkbenchPage, revealRecoveryHeading } from '../src/pages/RecoveryWorkbenchPage';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const node = (id: string, status: WorkflowNode['status'], dependsOn: string[] = []): WorkflowNode => ({
  id, title: '任务 ' + id, status, dependsOn, type: status === 'waiting_approval' ? 'approval' : 'implement',
  agent: '本地', files: [], description: 'private-description', attempts: 1,
});
const fixture = (nodes: WorkflowNode[]): WorkflowRunDetail => ({
  id: 'run-check', title: '巡点 · 恢复', nodeCount: nodes.length, nodes,
  edges: nodes.flatMap(n => n.dependsOn.map(source => ({ id: source + '-' + n.id, source, target: n.id }))),
  status: 'running', stage: 'execute', progress: 0, summary: '', goal: 'private-goal',
  specVersion: '1', updatedAt: '2026-12-15T00:00:00Z', events: [], nodeConversations: {},
  conversation: [{ id: 'example', role: 'agent', at: '', text: 'private-conversation' }],
});
const sample = () => fixture([
  { ...node('first', 'failed'), failureReason: 'private-failure' },
  node('gate', 'waiting_approval'), node('next', 'pending', ['first']),
  node('joint', 'pending', ['next', 'gate']), node('free', 'running'), node('done', 'completed'),
]);
const render = (run: WorkflowRunDetail) => renderToStaticMarkup(
  <StaticRouter><RecoveryResults run={run} /></StaticRouter>);
const renderPage = (location: string, source: 'live' | 'checking' | 'offline' | 'demo' = 'live',
  runs: WorkflowRunDetail[] = [sample()]) => renderToStaticMarkup(
    <StaticRouter location={location}>
      <RunListContext.Provider value={{ source, runs, reload: vi.fn(), path: p => p }}>
        <Routes><Route path="/runs/:runId/recovery" element={<RecoveryWorkbenchPage />} /></Routes>
      </RunListContext.Provider>
    </StaticRouter>);

describe('恢复工作台 · 只读呈现', () => {
  it('counts a join once, shows both causes and separates active branches from history', () => {
    const html = render(sample());
    expect(html).toContain('data-recovery-state="ready"');
    expect(html).toContain('aria-label="查看影响 · 下游 2 项：first"');
    expect(html).toContain('aria-label="查看影响 · 下游 1 项：gate"');
    expect(html.match(/data-recovery-blocker="/g)).toHaveLength(2);
    expect(html.match(/data-recovery-affected="/g)).toHaveLength(2);
    expect(html).toContain('data-recovery-affected="next" data-recovery-depth="direct"');
    expect(html).toContain('data-recovery-shared="true"');
    expect(html).toContain('data-recovery-affected="joint" data-recovery-depth="mixed"');
    expect(html).toContain('直接等待：gate · 间接等待：first');
    expect(html).toContain('data-recovery-independent="free"');
    expect(html).not.toContain('任务 done');
    expect(html).toContain('不代表可以立即执行');
  });

  it('labels an implicit merge gate separately from a direct dependency', () => {
    const run = fixture([
      node('producer', 'failed'), node('audit', 'waiting_approval'),
      { ...node('combine', 'pending', ['audit']), type: 'route', action: 'merge' },
    ]);
    const html = render({ ...run, artifactGate: 'nonempty-files-v1' });
    expect(html).toContain('直接等待：audit · 验收约束：producer');
    expect(html).not.toContain('直接等待：producer');
  });

  it('opens the exact evidence without showing commands, activities, private fields or mutation controls', () => {
    const html = render(sample());
    expect(html).toContain('href="/runs/run-check?view=events&amp;focus=failure&amp;failedNode=first"');
    expect(html).toContain('href="/runs/run-check?node=gate"');
    expect(html).toContain('href="/runs/run-check?node=first&amp;section=delivery"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('操作回执');
    expect(html).not.toMatch(/private-|<form|>批准<|>驳回<|>运行此节点<|>确认重跑<|data-retry-effect/);
  });

  it('keeps stopped nodes distinct and never suggests a paused approval is actionable', () => {
    const run = fixture([
      { ...node('halt', 'ready'), interruptedAt: '2026-12-15T00:00:00Z' },
      node('child', 'pending', ['halt']), node('later', 'pending', ['child']), node('gate', 'waiting_approval'),
    ]);
    const html = render({ ...run, status: 'paused' });
    expect(html).toContain('data-recovery-blocker="halt"');
    expect(html).toContain('data-recovery-affected="later" data-recovery-depth="transitive"');
    expect(html).toContain('不代表任务能继续执行或审批');
    expect(html).not.toContain('data-recovery-failure');
  });

  it('does not infer progress from an invalid graph or damaged journal', () => {
    const run = sample();
    for (const bad of [{ ...run, nodeCount: 0 }, { ...run, edges: [] },
      { ...run, recoveryIssue: { kind: 'inconsistent-completion' as const, eventNumber: 5 } },
      { ...fixture([]), status: 'failed' as const }]) {
      const html = render(bad);
      expect(html).toContain('data-recovery-state="unavailable"');
      expect(html).toContain('href="/runs/run-check?view=events"');
      expect(html).not.toMatch(/data-recovery-(blocker|affected|independent)|操作回执/);
    }
  });

  it('caps large lists and makes the remainder available on demand', () => {
    const nodes = Array.from({ length: 23 }, (_, i) => node('task-' + i, 'pending', ['first']));
    const html = render(fixture([node('first', 'failed'), ...nodes]));
    expect(html.match(/data-recovery-affected="/g)).toHaveLength(20);
    expect(html).toContain('显示更多（20 / 23）');
    expect(html).not.toContain('任务 task-22');
  });

  it('gates demo, missing, offline and invalid URLs before reading any task details', () => {
    const path = '/runs/run-check/recovery';
    expect(renderPage(path + '?demo=0&demo=1')).toContain('data-recovery-state="demo"');
    expect(renderPage(path, 'demo')).toContain('data-recovery-state="demo"');
    expect(renderPage(path, 'checking')).toContain('data-recovery-state="checking"');
    expect(renderPage(path, 'offline')).toContain('data-recovery-state="offline"');
    expect(renderPage(path, 'live', [])).toContain('data-recovery-state="unavailable"');
    expect(renderPage('/runs/bad%20name/recovery')).toContain('data-recovery-state="invalid"');
    const journal = renderPage(path, 'live', [{ ...sample(), recoveryIssue: { kind: 'inconsistent-completion', eventNumber: 4 } }]);
    expect(journal).toContain('日志待核验');
    expect(journal).toContain('href="/runs/run-check?view=events"');
    expect(journal).not.toContain('data-recovery-blocker');
    expect(renderPage(path)).toContain('data-recovery-state="loading"');
  });
});

describe('操作回执 · 读取边界', () => {
  const row = {
    runId: 'run-check', nodeId: 'first', requestId: 'a1234567-43a5-4578-8a23-05db47f82039',
    state: 'unknown', createdAt: '2026-12-14T12:00:00Z', updatedAt: '2026-12-14T12:00:01Z',
    message: '结果待核实',
  };
  const valid = (value: unknown) => validReceiptList(value, row.runId, row.nodeId);
  it('keeps unknown, reset and empty distinct from read errors', () => {
    expect(valid([])).toBe(true);
    expect(valid([row])).toBe(true);
    expect(valid([{ ...row, state: 'succeeded', operation: 'reset' }])).toBe(true);
  });
  it('rejects cross-task, cross-run, duplicate and malformed receipts without partial display', () => {
    for (const bad of [undefined, null, {}, [null], [{ ...row, nodeId: 'other' }], [{ ...row, runId: 'other' }],
      [row, { ...row, requestId: row.requestId.toUpperCase() }], [{ ...row, operation: 'other' }],
      [{ ...row, requestId: '' }], [{ ...row, updatedAt: 'invalid' }], [{ ...row, message: {} }],
      [{ ...row, state: 'toString' }], Array(21).fill(row)]) expect(valid(bad)).toBe(false);
  });
});

describe('恢复工作台 · 长列表定位', () => {
  it('reveals a hidden result above or below the viewport without moving a visible heading', () => {
    const focus = vi.fn(), scrollBy = vi.fn();
    const heading = (top: number, connected = true) => ({
      isConnected: connected, focus, getBoundingClientRect: () => ({ top, bottom: top + 32 }),
    }) as unknown as HTMLHeadingElement;
    try {
      vi.stubGlobal('document', { querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 84 }) }) });
      vi.stubGlobal('window', { innerHeight: 860, scrollBy });
      revealRecoveryHeading(null);
      revealRecoveryHeading(heading(-8000, false));
      revealRecoveryHeading(heading(120));
      expect(focus).not.toHaveBeenCalled();
      expect(scrollBy).not.toHaveBeenCalled();
      revealRecoveryHeading(heading(-8354));
      revealRecoveryHeading(heading(2034));
      revealRecoveryHeading(heading(18));
      expect(focus).toHaveBeenCalledTimes(3);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(scrollBy.mock.calls).toEqual([
        [{ top: -8454, behavior: 'instant' }], [{ top: 1934, behavior: 'instant' }], [{ top: -82, behavior: 'instant' }],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
