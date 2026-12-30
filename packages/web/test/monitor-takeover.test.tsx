import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildTasks, monitorAgentViews, summarizeMonitorFlow } from '../src/components/monitor/monitor-data';
import { MonitorAgents } from '../src/components/monitor/MonitorAgents';
import { MonitorTimeline } from '../src/components/monitor/MonitorTimeline';
import { NodeDispatchCard } from '../src/components/run/NodeDispatchCard';
import { taskEvidence } from '../src/components/monitor/relay-model';
import type { AgentInterval } from '../src/types/operations';
import type { WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const current = 'fixture-A', other = 'fixture-B';
const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 8, 0, n)).toISOString();
const reviewer = 'provider/configured-reviewer', backup = 'other-model';
const node: WorkflowNode = { id: 'review', type: 'review', status: 'failed', title: '复核样例',
  agentId: 'opencode', agent: 'OpenCode', modelSlot: 'R1', executionModel: { model: reviewer },
  dependsOn: [], description: '', files: [], attempts: 1, startedAt: t(0), finishedAt: t(5) };
const gate: WorkflowNode = { ...node, id: 'human', type: 'approval', status: 'pending', dependsOn: ['review'],
  executionModel: undefined, agentId: undefined, agent: '人工审批', startedAt: undefined, finishedAt: undefined };
const run = { id: current, nodes: [node, gate], monitorHiddenCallIds: ['f-2', 'f-3'] } as WorkflowRunDetail;
const receipt: NonNullable<WorkflowNode['externalReview']> = { executor: '独立复核执行者', assignedModel: reviewer,
  verdict: 'approved', at: t(8), reviewHead: 'verified-head', receiptId: 'verified-receipt', reportSha256: 'a'.repeat(64) };
const call = (id: string, n: number, status: AgentInterval['status'], custom: Partial<AgentInterval> = {}): AgentInterval => ({
  id, runId: current, runTitle: '样例', nodeId: node.id, role: 'review', status, startedAt: t(n),
  finishedAt: status === 'running' ? undefined : t(n+1), agentId: 'codex', agentLabel: 'Codex CLI', model: backup,
  title: id, description: '', ...custom });
const calls = [call('f-3', 6, 'failed', { role: 'amend', nodeId: undefined }), call('f-2', 4, 'failed'),
  call('old-success', 0, 'completed', { role: 'plan', nodeId: undefined }),
  call('assigned-failure', 1, 'failed', { agentId: 'opencode', agentLabel: 'OpenCode', model: reviewer })];
const noop = () => {};

it('dismisses only the current orphan fleet alert; every original call survives in its audit lane', () => {
  const raw = JSON.stringify(calls);
  const { fleet, history } = monitorAgentViews(buildTasks(run), calls, run);
  expect(fleet.map(a => a.model)).toEqual([reviewer]);
  expect(fleet[0]?.state).toBe('failed');
  expect(history.find(a => a.model === backup)?.calls.map(c => [c.id,c.status])).toEqual([
    ['f-3','failed'], ['f-2','failed'], ['old-success','completed']]);
  const audit = renderToStaticMarkup(<MonitorTimeline agents={history} nodes={run.nodes} now={Date.parse(t(10))} onCall={noop}/>);
  expect(audit).toContain('f-3'); expect(audit).toContain('f-2'); expect(audit).toContain('old-success');
  expect(JSON.stringify(calls)).toBe(raw);
  expect(summarizeMonitorFlow(run).done).toBe(0);
  expect(buildTasks(run).find(t => t.id === 'human')?.statusLabel).toBe('等待依赖');
});

it('does not apply a dismissal across runs, to a success/live call, or to a later attempt', () => {
  const scoped = (list: AgentInterval[], ids = run.monitorHiddenCallIds) =>
    monitorAgentViews([], list, { id: current, monitorHiddenCallIds: ids });
  const foreign = scoped(calls.map(c => ({ ...c, runId: other })));
  expect(foreign.fleet).toBe(foreign.history);
  const plain = scoped(calls, []); expect(plain.fleet).toBe(plain.history);
  const completed = scoped([call('f-2', 1, 'completed')]); expect(completed.fleet).toBe(completed.history);
  const running = scoped([call('f-2', 2, 'running'), call('f-3', 5, 'failed')]);
  expect(running.fleet[0]?.currentCall?.id).toBe('f-2');
  expect(running.fleet[0]?.state).toBe('running');
  const unknown = scoped([call('not-dismissed', 1, 'failed'), call('f-3', 5, 'failed')]);
  expect(unknown.fleet[0]?.currentCall?.id).toBe('not-dismissed');
  const newCall = scoped([call('later', 9, 'completed'), ...calls]);
  expect(newCall.fleet.find(a => a.model === backup)?.currentCall?.id).toBe('later');
});

it('retains assigned cards, even when the only visible failed attempt was explicitly dismissed', () => {
  const { fleet } = monitorAgentViews(buildTasks(run), calls, { ...run, monitorHiddenCallIds: calls.map(c=>c.id) });
  expect(fleet.find(a => a.model === reviewer)).toMatchObject({ state: 'failed', calls: [] });
});

it('renders the independently reviewed task under its assigned model, without manufacturing a model reply', () => {
  const actual = { ...node, status: 'completed' as const, reviewVerdict: 'approved', externalReview: receipt };
  const after = { ...run, nodes: [actual, { ...gate, status: 'waiting_approval' as const }] };
  const tasks = buildTasks(after), views = monitorAgentViews(tasks, calls, after);
  const card = renderToStaticMarkup(<MonitorAgents fleetCompact agents={views.fleet} coordinationCalls={[]} onOpen={noop} onTask={noop} onCall={noop}/>);
  const detail = renderToStaticMarkup(<NodeDispatchCard node={actual}/>);
  expect(card).not.toContain('外部接管'); expect(card).not.toContain(receipt.executor); expect(card).toContain(reviewer);
  expect(detail).toContain('外部接管回执'); expect(detail).toContain(receipt.executor); expect(detail).toContain('原指派模型');
  expect(views.fleet[0]).toMatchObject({ model: reviewer, state: 'completed' });
  expect(views.history.flatMap(a => a.calls)).toHaveLength(calls.length);
  expect(views.history.flatMap(a => a.calls).filter(c => c.status === 'failed')).toHaveLength(3);
  expect(taskEvidence(tasks[0]!, current, calls)).toEqual({ sent: false });
  expect(detail).toContain(receipt.reviewHead); expect(detail).toContain(receipt.receiptId);
  expect(detail).toContain(receipt.reportSha256); expect(detail).toContain('复核通过');
  expect(detail).not.toContain('审查 Agent 建议通过');
  expect(tasks[1]?.state).toBe('waiting'); expect(summarizeMonitorFlow(after).done).toBe(1);
});

it('changes_requested is not painted as an approved review; a failed node remains failed', () => {
  const rejected = { ...node, externalReview: { ...receipt, verdict: 'changes_requested' as const } };
  const html = renderToStaticMarkup(<NodeDispatchCard node={rejected}/>);
  expect(html).toContain('要求修改'); expect(html).not.toContain('复核通过');
  expect(buildTasks({ ...run, nodes: [rejected] })[0]?.state).toBe('failed');
  expect(renderToStaticMarkup(<NodeDispatchCard node={node}/>)).not.toContain('外部接管');
});

it('settles completed coordination stages without recoloring their real historical failed calls', () => {
  const pm = [call('pm-failed', 8, 'failed', { role: 'amend', nodeId: undefined }),
    call('pm-success', 2, 'completed', { role: 'plan', nodeId: undefined })];
  const nodes = [{ ...node, status: 'completed' as const }, { ...gate, status: 'completed' as const }];
  const finished = { ...run, stage: 'execute' as const, status: 'waiting_for_boss' as const,
    supervisorAwaitingConfirmation: true, nodes };
  const oldFailed = call('worker-failed', 9, 'failed', { model: 'unassigned-execution' });
  const neverSucceeded = call('never-succeeded', 9, 'failed', { role: 'amend', nodeId: undefined, model: 'unresolved-coordinator' });
  const receipts = [...pm, oldFailed, neverSucceeded];
  const make = (r: typeof finished|WorkflowRunDetail, list = receipts) => monitorAgentViews(buildTasks(r), list, r);
  const views = make(finished);
  expect(views.fleet.find(a => a.model === backup)).toMatchObject({ state: 'completed', completedCoordination: true });
  expect(views.history.find(a => a.model === backup)).toMatchObject({ state: 'failed', currentCall: pm[0] });
  expect(views.fleet.find(a => a.model === 'unassigned-execution')?.state).toBe('failed');
  expect(views.fleet.find(a => a.model === 'unresolved-coordinator')?.state).toBe('failed');
  expect(views.fleet.find(a => a.model === backup)?.calls).toEqual(pm);
  const card = renderToStaticMarkup(<MonitorAgents fleetCompact agents={views.fleet} coordinationCalls={[]} onOpen={noop} onTask={noop} onCall={noop}/>);
  expect(card).toContain('编排阶段已完成，历史失败调用仍保留在时间轴');
  expect(card).not.toContain('外部接管');
  const history = renderToStaticMarkup(<MonitorTimeline agents={views.history} nodes={nodes} now={Date.parse(t(10))} onCall={noop}/>);
  expect(history).toContain('pm-failed'); expect(history).toContain('失败');
  for (const unsettled of [
    { ...finished, nodes: [{ ...node, status: 'failed' as const }, nodes[1]!] },
    { ...finished, nodes: [{ ...node, status: 'pending' as const }, nodes[1]!] },
    { ...finished, status: 'paused' as const, supervisorAwaitingConfirmation: false },
    { ...finished, status: 'running' as const, supervisorAwaitingConfirmation: false },
    { ...finished, stage: 'decompose' as const },
  ]) expect(make(unsettled).fleet.find(a => a.model === backup)?.state).toBe('failed');
  expect(make(finished, [...receipts, call('live', 9, 'running', { role: 'amend', model: 'another-coordinator' })]).fleet.find(a => a.model === backup)?.state).toBe('failed');
  expect(make(finished, [...receipts, call('queued', 9, 'running', { role: 'amend', model: 'another-coordinator', queue: {queuedAt:t(9),reason:'model'} })]).fleet.find(a => a.model === backup)?.state).toBe('failed');
  expect(make(finished, [...receipts, call('mixed-role', 5, 'failed')]).fleet.find(a => a.model === backup)?.state).toBe('failed');
});
