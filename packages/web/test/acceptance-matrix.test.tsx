import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import type { WorkflowRunDetail, WorkflowNode, AcceptanceCase } from '../src/types/workflow';
import { AcceptanceMatrix, acceptanceMatrix, groupAcceptanceRows } from '../src/components/run/AcceptanceMatrix';
import { compareAcceptance } from '../src/components/run/acceptance-comparison';

const rule: AcceptanceCase = { scenario: '离线重传只生成一条记录', check: 'count', path: 'checks/log.json', field: '/records', equals: 1, blocking: true };
const sha = 'a'.repeat(40);
function fixture(): WorkflowRunDetail {
  const node = {
    id: 'upload&retry', title: '离线补传', status: 'completed', type: 'implement',
    deliverables: [{ path: rule.path }], publishedCommit: sha,
    delivery: { revision: 'v1', files: [], removed: [], fileCount: 1 },
    verification: { rule: 'nonempty-files-v1', status: 'passed', at: '2026-12-01', commit: sha, revision: 'v1',
      checks: [{ path: rule.path, field: rule.field, check: rule.check, scenario: rule.scenario,
        expected: 1, actual: 1, blocking: true, status: 'passed', reason: '数量一致' }] },
  } as WorkflowNode;
  return { id: 'v1', nodes: [node], artifactGate: 'nonempty-files-v1', acceptanceCases: [{ ...rule }] } as WorkflowRunDetail;
}
const state = (run: WorkflowRunDetail) => acceptanceMatrix(run)[0]!.state;
const render = (run: WorkflowRunDetail) => renderToStaticMarkup(<StaticRouter location="/runs/example?view=plan"><AcceptanceMatrix run={run} /></StaticRouter>);

it('first generation exposes only a matching published result, owner link and exact version', () => {
  const run = fixture();
  expect(state(run)).toBe('passed');
  const html = render(run);
  expect(html).toContain('本版通过 1 / 1');
  expect(html).toContain('?view=plan&amp;deliveryNode=upload%26retry');
  expect(html).toContain('数组数量');
  expect(html).toContain(sha);
  delete run.acceptanceCases;
  run.nodes[0]!.acceptance = ['功能符合要求'];
  expect(render(run)).toBe('');
});

it('never counts missing, multiply assigned or case-colliding rules as a pass', () => {
  const run = fixture();
  run.nodes.push({ ...run.nodes[0]!, id: 'other', deliverables: [{ path: 'CHECKS/log.json', kind: 'remove' }] });
  expect(state(run)).toBe('ambiguous');
  expect(render(run)).not.toContain('data-case-owner');
  run.nodes.shift();
  expect(state(run)).toBe('unassigned');
  run.nodes = [];
  expect(render(run)).toContain(rule.scenario);
});

it('stale commits, replaced artifacts and ongoing retries never inherit an earlier pass or failure', () => {
  const run = fixture(), n = run.nodes[0]!;
  n.publishedCommit = 'b'.repeat(40);
  expect(state(run)).toBe('stale');
  expect(render(run)).not.toContain(sha);
  n.verification!.status = 'failed';
  n.verification!.checks[0]!.status = 'failed';
  expect(state(run)).toBe('stale');
  n.publishedCommit = sha;
  n.delivery!.revision = 'v2';
  expect(state(run)).toBe('stale');
  delete n.delivery; delete n.publishedCommit;
  n.status = 'failed';
  expect(state(run)).toBe('rejected');
  n.status = 'running';
  expect(state(run)).toBe('unverified');
});

it('requires one exact check: method, scenario, blocking policy, typed expectation and observed value', () => {
  for (const patch of [{ check: 'sum' as const }, { scenario: 'other' }, { blocking: false }, { expected: '1' }, { actual: '1' }, { actual: undefined }]) {
    const run = fixture();
    Object.assign(run.nodes[0]!.verification!.checks[0]!, patch);
    expect(state(run)).toBe('unverified');
  }
  const run = fixture(), checks = run.nodes[0]!.verification!.checks;
  checks.push({ ...checks[0]! });
  expect(state(run)).toBe('unverified');
  checks.length = 0;
  expect(state(run)).toBe('unverified');
});

it('separates advisory failures and incompatible operators across two generations', () => {
  const current = fixture(), previous = fixture();
  current.acceptanceCases![0]!.check = 'sum';
  current.nodes[0]!.verification!.checks[0]!.check = 'sum';
  expect(compareAcceptance(previous, current).rows.find(r => r.field)?.change).toBe('different');
  current.acceptanceCases![0]!.blocking = false;
  Object.assign(current.nodes[0]!.verification!.checks[0]!, { blocking: false, status: 'failed', actual: 2 });
  expect(state(current)).toBe('failed');
  expect(render(current)).toContain('仅记录');
  expect(render(current)).toContain('本版通过 0 / 1');
});

it('includes legacy fixed results only for their explicitly identified owner', () => {
  const run = fixture();
  delete run.acceptanceCases;
  run.artifactExpectation = { path: rule.path, nodeId: run.nodes[0]!.id, field: rule.field, equals: 1 };
  const c = run.nodes[0]!.verification!.checks[0]!;
  delete c.check; delete c.scenario; delete c.blocking;
  expect(state(run)).toBe('passed');
  run.artifactExpectation.nodeId = 'missing';
  expect(state(run)).toBe('unassigned');
});

it('keeps mandatory and advisory attention lists separate without changing evidence or totals', () => {
  const run = fixture();
  run.acceptanceCases!.push({ ...rule, path: 'missing.json' }, { ...rule, path: 'optional.json', blocking: false });
  const rows = acceptanceMatrix(run);
  const groups = groupAcceptanceRows(rows);
  expect(groups.全部).toBe(rows);
  expect(groups.必过待处理).toEqual([rows[1]]);
  expect(groups.仅记录待查).toEqual([rows[2]]);
  expect(render(run)).toContain('本版通过 1 / 3');
  expect(render(run)).toContain('必过待处理 · 1');
  expect(render(run)).toContain('仅记录待查 · 1');
  expect(render(run)).toContain('aria-pressed="true"');
  expect(groupAcceptanceRows(acceptanceMatrix(fixture())).必过待处理).toEqual([]);
});
