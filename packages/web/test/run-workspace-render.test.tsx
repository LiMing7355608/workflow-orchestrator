import { renderToStaticMarkup } from 'react-dom/server';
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
    const html = renderToStaticMarkup(<ViewBar value="board" onChange={noop} nodeCount={example.nodes.length} eventCount={example.events.length} />);
    expect(html.match(/role="tab"/g)).toHaveLength(5);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain('aria-controls="run-panel-board"');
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
