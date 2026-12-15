import { describe, expect, it } from 'vitest';
import { deriveRecovery } from '../src/lib/run-recovery';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

type Snapshot = Parameters<typeof deriveRecovery>[0];
function task(id: string, status: WorkflowNode['status'], dependsOn: string[] = [],
  extra: Partial<WorkflowNode> = {}): WorkflowNode {
  return { id, title: id, status, type: 'implement', dependsOn, agent: '', description: '', files: [], attempts: 0, ...extra };
}
function snapshot(nodes: WorkflowNode[], patch: Partial<WorkflowRunDetail> = {}): Snapshot {
  const edges = nodes.flatMap(({ id, dependsOn }) => [...new Set(dependsOn)].map(source =>
    ({ id: source + '-' + id, source, target: id })));
  return { nodes, edges, nodeCount: nodes.length, status: 'running', ...patch };
}
const ids = (nodes: WorkflowNode[]) => nodes.map(n => n.id).sort();
const gate = { artifactGate: 'nonempty-files-v1' } as const;

describe('recovery: current waits, not hypothetical reset scope', () => {
  it('finds independent and shared branches without double counting a diamond or repeated dependencies', () => {
    const input = snapshot([
      task('final', 'pending', ['join', 'signoff']), task('join', 'pending', ['left', 'right']),
      task('signoff', 'waiting_approval', [], { type: 'approval' }),
      task('left', 'pending', ['build', 'build']), task('right', 'pending', ['build']),
      task('build', 'failed'), task('live', 'running'), task('another', 'pending', ['live']), task('done', 'completed'),
    ], { planFailure: { at: '', message: 'old' } });
    const before = JSON.stringify(input);
    const report = deriveRecovery(input);
    expect(report.unavailable).toBeUndefined();
    expect(report.blockers.map(b => b.kind)).toEqual(['failed', 'approval']);
    expect(ids(report.blockers[0]!.direct)).toEqual(['left', 'right']);
    expect(ids(report.blockers[0]!.downstream)).toEqual(['final', 'join', 'left', 'right']);
    expect(ids(report.affected)).toEqual(['final', 'join', 'left', 'right']);
    expect(ids(report.shared)).toEqual(['final']);
    expect(ids(report.independent)).toEqual(['another', 'live']);
    expect(report.completed).toBe(1);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('does not propagate a stale failure across an already running or finished stage or another issue', () => {
    const report = deriveRecovery(snapshot([
      task('a', 'failed'), task('b', 'completed', ['a'], { interruptedAt: 'old' }),
      task('c', 'running', ['a'], { interruptedAt: 'old' }), task('d', 'pending', ['b', 'c']),
      task('e', 'failed', ['a']), task('f', 'pending', ['e']),
    ]));
    expect(ids(report.independent)).toEqual(['c', 'd']);
    expect(report.blockers.map(b => [b.node.id, ids(b.downstream)])).toEqual([['e', ['f']], ['a', []]]);
    expect(report.completed).toBe(1);
  });

  it('distinguishes a stopped task from a failed call or a previously returned task', () => {
    const report = deriveRecovery(snapshot([
      task('one', 'ready', [], { interruptedAt: 'now' }), task('two', 'pending', [], { interruptedAt: 'now' }),
      task('three', 'interrupted'), task('four', 'retry'), task('five', 'waiting_approval'),
      task('free', 'ready', [], { waitingOnWrite: { nodeId: 'other', title: '' } }),
    ], { status: 'paused' }));
    expect(report.blockers.map(b => b.kind)).toEqual(['interrupted', 'interrupted', 'interrupted', 'retry', 'approval']);
    expect(report.blockers[4]!.evidence.join('')).toContain('暂停');
    expect(report.blockers[3]!.evidence.join('')).toContain('退回');
    expect(ids(report.independent)).toEqual(['free']);
  });

  it('does not assign ownership to a missing or ambiguous approval request', () => {
    const request = { id: 'ticket', nodeId: 'gate', requestedAt: '', handedOffTo: 'private-person' };
    const review = (pendingApprovals: WorkflowRunDetail['pendingApprovals']) =>
      deriveRecovery(snapshot([task('gate', 'waiting_approval')], { pendingApprovals })).blockers[0]!.evidence.join('');
    expect(review(undefined)).toContain('没有唯一');
    expect(review([request, request])).toContain('没有唯一');
    expect(review([{ ...request, id: ' ' }])).toContain('没有唯一');
    expect(review([{ ...request, id: 42 as unknown as string }])).toContain('没有唯一');
    expect(review([request])).toContain('本次审批');
    expect(review([request])).not.toContain('private-person');
  });

  it('never promotes a draft, pending publication or old passed receipt to current delivery', () => {
    const receipt = { rule: gate.artifactGate, status: 'passed', at: '', commit: 'other', checks: [] } as const;
    const report = deriveRecovery(snapshot([
      task('a', 'failed', [], { failureReason: 'private-message', publishedCommit: 'current',
        verification: { ...receipt, checks: [] }, recovery: { revision: 'private-path', files: [], fileCount: 0, removed: [] } }),
      task('b', 'failed', [], { pendingPublication: 'private-sha', deliveryEvidence: 'stale' }),
      task('c', 'failed', [], { verification: { ...receipt, checks: [] } }),
      task('d', 'failed', [], { verification: { ...receipt, status: 'failed', checks: [] } }),
    ]));
    const notes = report.blockers.map(b => b.evidence.join(''));
    expect(notes[0]).toContain('旧版本');
    expect(notes[0]).toContain('待验收草稿');
    expect(notes[1]).toContain('发布记录仍待核验');
    expect(notes[2]).toContain('凭证不足');
    expect(notes[3]).toContain('规则未通过');
    expect(notes.join('')).not.toMatch(/private-|已通过|可以重跑/);
  });

  it('tracks gate-only waits separately from visible direct and transitive edges', () => {
    const nodes = [task('a', 'failed'), task('b', 'waiting_approval', [], { type: 'approval' }),
      task('c', 'pending', ['b']), task('merged', 'pending', ['a'], { type: 'route', action: 'merge' }),
      task('ship', 'pending', ['merged'], { type: 'approval' })];
    const plain = deriveRecovery(snapshot(nodes));
    expect(plain.shared).toHaveLength(0);
    expect(plain.blockers.every(b => !b.gateOnly.length)).toBe(true);
    const gated = deriveRecovery(snapshot(nodes, gate));
    expect(ids(gated.shared)).toEqual(['merged', 'ship']);
    const approval = gated.blockers.find(b => b.kind === 'approval')!;
    expect(ids(approval.direct)).toEqual(['c']);
    expect(ids(approval.gateOnly)).toEqual(['merged', 'ship']);
    expect(approval.evidence.join('')).toContain('交付核验');
    expect(ids(gated.blockers.find(b => b.kind === 'failed')!.gateOnly)).toEqual([]);
  });

  it('mirrors the upstream producer check even across an older completed review', () => {
    const nodes = [task('a', 'failed'), task('check', 'completed', ['a'], { type: 'review' }),
      task('sign', 'pending', ['check'], { type: 'approval' })];
    expect(deriveRecovery(snapshot(nodes)).affected).toHaveLength(0);
    const row = deriveRecovery(snapshot(nodes, gate)).blockers[0]!;
    expect(ids(row.gateOnly)).toEqual(['sign']);
    expect(row.direct).toHaveLength(0);
  });
});

describe('recovery: no fabricated or partial scope', () => {
  it('prioritizes a journal hold and distinguishes an empty plan from a completed graph', () => {
    const issue = { kind: 'foreign-run', line: 5, shard: 'private-path' } as const;
    const held = deriveRecovery(snapshot([task('hold', 'failed')], { recoveryIssue: issue }));
    expect(held.blockers).toHaveLength(0);
    expect(held.unavailable).toContain('已保存事件');
    expect(held.unavailable).not.toContain(issue.shard);
    expect(deriveRecovery(snapshot([], { status: 'failed' })).unavailable).toContain('拆解');
    expect(deriveRecovery(snapshot([], { planDraft: { revision: '1', at: '' } })).unavailable).toContain('草案');
    expect(deriveRecovery(snapshot([], { status: 'draft' })).unavailable).toContain('还没有任务图');
    expect(deriveRecovery(snapshot([task('x', 'completed')], { status: 'completed' })))
      .toMatchObject({ completed: 1, blockers: [], independent: [], affected: [] });
  });

  const base = [task('a', 'failed'), task('b', 'pending', ['a'])];
  const edge = { id: 'one', source: 'a', target: 'b' };
  it.each([
    snapshot(base, { nodeCount: 9 }), snapshot(base, { status: 'completed' }), snapshot(base, { edges: [] }),
    snapshot([task('a', 'failed'), task('b', 'ready', ['a'])]),
    snapshot([task('a', 'failed'), task('b', 'ready', [], { type: 'route', action: 'merge' })], gate),
    snapshot([task('a', 'failed'), task('b', 'completed', ['a'], { type: 'review' }), task('c', 'ready', ['b'])], gate),
    snapshot(base, { edges: [edge, edge] }), snapshot(base, { edges: [{ ...edge, source: 'other' }] }),
    snapshot([task('x', 'failed'), task('x', 'pending')]), snapshot([task('y', 'pending', ['ghost'])]),
    snapshot([task('x', 'failed', ['x'])]), snapshot([task('a', 'failed', ['b']), task('b', 'pending', ['a'])]),
    snapshot([task('bad/id', 'failed')]), snapshot([task('x', 'constructor' as WorkflowNode['status'])]),
    snapshot([task('x', 'failed', ['merge']), task('merge', 'pending', [], { type: 'route', action: 'merge' })], gate),
  ])('rejects inconsistent graph #%#', (input) => {
    const result = deriveRecovery(input);
    expect(result.unavailable).toBeTruthy();
    expect([result.blockers, result.independent, result.affected, result.shared]).toEqual([[], [], [], []]);
  });

  it('handles a reverse-ordered deep chain; refuses excessive nodes or declared edges before traversing', () => {
    const nodes = Array.from({ length: 500 }, (_, i) =>
      task(String(i), i ? 'pending' : 'failed', i ? [String(i - 1)] : []));
    expect(deriveRecovery(snapshot([...nodes].reverse())).affected).toHaveLength(499);
    expect(deriveRecovery(snapshot([...nodes, task('extra', 'ready')])).unavailable).toContain('过大');
    expect(deriveRecovery(snapshot([nodes[0]!, task('x', 'pending', Array(10001).fill('0'))])).unavailable).toContain('过大');
  });
});
