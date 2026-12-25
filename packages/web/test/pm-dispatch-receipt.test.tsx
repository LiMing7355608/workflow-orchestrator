import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConversationEntryItem } from '../src/components/run/ConversationBubbles';
import type { ConversationEntry } from '../src/types/workflow';

const entry = (supervisorAction?: ConversationEntry['supervisorAction']): ConversationEntry => ({
  id: 'entry-1', at: '2026-12-25T00:00:00Z', role: 'orchestrator',
  text: '已发布启动命令：节点 api-contract-prototype 开始执行（结果以节点事件为准）。',
  ...(supervisorAction ? { supervisorAction } : {}),
});
const render = (value: ConversationEntry) =>
  renderToStaticMarkup(<ConversationEntryItem entry={value} interruptLabel="打断拆解" outputsLabel="拆解过程" />);

describe('PM 启动回执', () => {
  it('标出宿主确认过的派发节点', () => {
    const html = render(entry({ kind: 'dispatch_node', phase: 'applied', requestId: 'r1', nodeId: 'api-contract-prototype' }));
    expect(html).toContain('data-dispatch-node="api-contract-prototype"');
    expect(html).toContain('已派发节点');
  });

  it('普通回复与用户发言都不带派发标记', () => {
    expect(render(entry({ kind: 'answer', phase: 'validated', requestId: 'r1' }))).not.toContain('data-dispatch-node');
    expect(render(entry())).not.toContain('data-dispatch-node');
  });
});
