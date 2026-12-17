import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { MeetingDecisionDesk } from '../src/components/meetings/MeetingDecisionDesk';
import type { MeetingView } from '../src/types/operations';
import { MonitorCoordinator } from '../src/components/monitor/MonitorCoordinator';
import { RecentRunItem } from '../src/components/home/RecentRunItem';
import { RunRecordRow } from '../src/components/runs/RunRecordRow';
import { describe, expect, it } from 'vitest';
import { getRunDetail } from '../src/data/run-detail';
import { ViewBar } from '../src/components/run/ViewBar';
import { RunBoard } from '../src/components/run/RunBoard';
import { RunPlanPanel } from '../src/components/run/PlanReviewPanel';
import { EventStream } from '../src/components/run/EventStream';

const example = getRunDetail('run-collab-core')!;
const noop = () => {};
describe('run workspace with the built-in collaboration example', () => {
  it('renders the five labelled views, a single selected tab and real fixture counts', () => {
    const html = renderToStaticMarkup(<ViewBar value="board" onChange={noop} onOpenDialogue={noop} onOpenContext={noop} contextOpen={false} nodeCount={example.nodes.length} eventCount={example.events.length} />);
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain('aria-controls="run-panel-board"');
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(2);
    expect(html).toContain('aria-expanded="false" aria-controls="run-context-panel"');
    expect(html).toMatch(/class="run-view-actions" role="group" aria-label="运行操作"><button[^>]+class="run-view-dialogue"[^>]+aria-haspopup="dialog"[^>]*>.*<span>PM 对话<\/span><\/button>/);
    expect(html).toContain(example.nodes.length + ' 个节点');
  });
  it('includes fixture cards and searchable original layers, without loading a live run', () => {
    const board = renderToStaticMarkup(<RunBoard run={example} selectedNodeId={null} onSelectNode={noop} />);
    expect(board).toContain('账号与登录');
    expect(board.match(/class="run-lane flex flex-col"/g)).toHaveLength(4);
    const plan = renderToStaticMarkup(<RunPlanPanel run={example} live={false} onSelectNode={noop} />);
    expect(plan).toContain('查找任务');
    expect(plan).toContain('依赖层 2');
  });
  it('shows a neutral empty event view rather than telling the user to change an inactive filter', () => {
    const html = renderToStaticMarkup(<EventStream events={[]} nodes={[]} onSelectNode={noop} />);
    expect(html).toContain('暂无可展示的事件');
    expect(html).not.toContain('查看全部事件');
  });
});

describe('compact run labels', () => {
  const run = { ...example, title: '桌面方案 · 试运行', summary: '## 本次试运行范围' };
  it('keeps the run title but never prints a raw specification excerpt in compact lists', () => {
    const html = renderToStaticMarkup(<StaticRouter location="/runs"><RunRecordRow run={run} /><RecentRunItem run={run} /></StaticRouter>);
    expect(html).toContain(run.title);
    expect(html).not.toContain(run.summary);
  });
  it('keeps only the active title during normal monitoring', () => {
    const html = renderToStaticMarkup(<MonitorCoordinator run={run} calls={[]} tasks={[]} coordinationCalls={[]} onCall={noop} onTask={noop} onDelivery={noop} />);
    expect(html).toContain('aria-label="当前总体任务"');
    expect(html).toContain(run.title);
    expect(html).not.toContain(run.summary);
  });
});

it('uses the shared secondary button for expanding meeting disputes', () => {
  const room = { messages: [], status: 'running', revision: 1, focused: {
    number: 2, phase: 'issues', evidence: [], checks: [], investigations: [],
    issues: Array.from({ length: 5 }, (_, i) => ({ id: String(i), title: '争议 ' + i, question: '核对范围', sources: [] })),
  } } as unknown as MeetingView;
  const html = renderToStaticMarkup(<MeetingDecisionDesk room={room} onReview={noop} onAdjudicate={noop} />);
  expect(html).toMatch(/<button[^>]*class="[^"]*studio-button[^"]*"[^>]*>查看全部 5 项/);
  expect(html).not.toContain('争议 4');
});

it('renders public stream controls and merges only adjacent public fragments from the same call', () => {
  const frame = { at: '2026-12-01T12:00:00Z', type: 'agent' as const, kind: 'text' as const, agent: 'cli', callId: 'one' };
  const html = renderToStaticMarkup(<EventStream events={[
    { ...frame, id: '1', message: '开始' },
    { ...frame, id: '2', message: '检查' },
    { ...frame, id: '3', callId: 'two', message: '已验证' },
    { ...frame, id: '4', kind: 'thinking', message: '不应展示的内部片段' },
  ]} />);
  expect(html).toContain('暂停跟随');
  expect(html).toContain('1 组 · 2 条事件');
  expect(html).toContain('开始检查');
  expect(html).toContain('已验证');
  expect(html).not.toContain('不应展示的内部片段');
});

it('keeps a long task identifier inside the swimlane without printing a fabricated branch', () => {
  const title = 'LongIdentifier'.repeat(15);
  const run = { ...example, nodes: example.nodes.map(n => n.type === 'implement' ? { ...n, title } : n) };
  const html = renderToStaticMarkup(<RunBoard run={run} selectedNodeId={null} onSelectNode={noop} />);
  expect(html).toContain(title);
  expect(html).toContain('data-board-task=');
  expect(html).not.toContain('node/');
});

it('keeps parallel approvals individually reachable without duplicating the implementation card', () => {
  const task = example.nodes.find(n => n.type === 'implement')!;
  const gates = ['资料审批', '上线审批'].map(id => ({...task, id, title:id, type:'approval' as const, status:'waiting_approval' as const}));
  const run = {...example, nodes: [{...task, status:'completed' as const}, ...gates],
    edges: gates.map(item => ({id:item.id, source:task.id, target:item.id}))};
  const html = renderToStaticMarkup(<RunBoard run={run} selectedNodeId="上线审批" onSelectNode={noop} />);
  expect(html.match(/data-board-task=/g)).toHaveLength(1);
  expect(html).toContain('2 项待审批');
  for (const gate of gates) expect(html).toContain('data-board-check="' + gate.id + '"');
});
