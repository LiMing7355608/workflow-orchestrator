import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activityViewForEvent,
  latestActivityEvent,
  OrchestratorActivityBar,
  resolveOrchestratorActivity,
} from '../src/components/run/OrchestratorActivity';
import { PanelSurface } from '../src/components/run/OrchestratorPanel';
import { sendOrchestratorMessage } from '../src/lib/api';
import type { WorkflowEvent, WorkflowNode, WorkflowRunDetail } from '../src/types/workflow';

const at = '2026-12-20T00:00:00.000Z';

function event(id: string, rest: Partial<WorkflowEvent> & Pick<WorkflowEvent, 'kind'>): WorkflowEvent {
  return { id, at, type: 'agent', message: '', ...rest };
}

function node(id: string, status: WorkflowNode['status']): WorkflowNode {
  return {
    id, title: id, description: '', type: 'implement', status, agent: 'Codex',
    dependsOn: [], files: [], attempts: 0,
  };
}

function makeRun(overrides: Partial<WorkflowRunDetail> = {}): WorkflowRunDetail {
  const nodes = overrides.nodes ?? [];
  return {
    id: 'run-1',
    title: '编排测试',
    summary: '',
    goal: '实现测试',
    status: 'draft',
    stage: 'orchestrate',
    progress: 0,
    nodeCount: nodes.length,
    specVersion: 'v1',
    updatedAt: at,
    nodes,
    edges: [],
    events: [],
    conversation: [{ id: 'conv-goal', at, role: 'user', text: '实现测试' }],
    nodeConversations: {},
    ...overrides,
    nodes,
    nodeCount: overrides.nodeCount ?? nodes.length,
  };
}

const toolStarted = event('tool-start', {
  kind: 'tool',
  toolName: 'Read',
  toolPhase: 'tool_started',
  // 旧事件可能把原始参数塞进 message；活动条绝不能读它。
  message: 'Read C:\\private\\secret.txt --token=PRIVATE_TOOL_ARGS',
});

afterEach(() => vi.unstubAllGlobals());

describe('PM 实时活动条', () => {
  it('shows tool start/completion/failure and retry status from safe public fields', () => {
    const started = renderToStaticMarkup(
      <OrchestratorActivityBar run={makeRun({ events: [toolStarted] })} pending={false} />,
    );
    expect(started).toContain('data-orchestrator-activity="tool_started"');
    expect(started).toContain('正在调用工具：Read');
    expect(started).not.toMatch(/PRIVATE_TOOL_ARGS|secret\.txt/);

    const completed = renderToStaticMarkup(<OrchestratorActivityBar
      run={makeRun({ events: [toolStarted, { ...toolStarted, id: 'tool-end', toolPhase: 'tool_completed' }] })}
      pending={false}
    />);
    expect(completed).toContain('data-orchestrator-activity="tool_completed"');
    expect(completed).toContain('工具已完成：Read');

    const failed = renderToStaticMarkup(<OrchestratorActivityBar
      run={makeRun({ events: [toolStarted, { ...toolStarted, id: 'tool-failed', toolPhase: 'tool_failed' }] })}
      pending={false}
    />);
    expect(failed).toContain('data-orchestrator-activity="tool_failed"');
    expect(failed).toContain('工具失败：Read');

    const retry = event('retry', { kind: 'status', message: '第 1 次拆解未通过：缺少验收条件。正在重试。' });
    const thinking = event('thought', { kind: 'thinking', message: 'PRIVATE_THINKING_TEXT' });
    const status = renderToStaticMarkup(
      <OrchestratorActivityBar run={makeRun({ events: [retry, thinking] })} pending={false} />,
    );
    expect(status).toContain('data-orchestrator-activity="status"');
    expect(status).toContain('第 1 次拆解未通过：缺少验收条件。正在重试。');
    expect(status).not.toContain('PRIVATE_THINKING_TEXT');
  });

  it('ignores node-scoped tool events and falls back to the waiting copy', () => {
    const scoped = { ...toolStarted, nodeId: 'node-1', toolName: 'PowerShell' };
    const view = resolveOrchestratorActivity(makeRun({ events: [scoped] }), false);
    expect(view).toEqual({ phase: 'waiting', text: 'Agent 正在处理，等待公开输出…' });
    expect(latestActivityEvent([scoped])).toBeUndefined();
    expect(activityViewForEvent(latestActivityEvent([scoped])).text).toBe('Agent 正在处理，等待公开输出…');
    const html = renderToStaticMarkup(
      <OrchestratorActivityBar run={makeRun({ events: [scoped] })} pending={false} />,
    );
    expect(html).toContain('Agent 正在处理，等待公开输出…');
    expect(html).not.toContain('PowerShell');
  });

  it('keeps the activity bar after the no-graph message request stops pending, and hides when idle', () => {
    const draft = makeRun();
    expect(resolveOrchestratorActivity(draft, true)).not.toBeNull();
    expect(resolveOrchestratorActivity(draft, false)).not.toBeNull();
    expect(renderToStaticMarkup(<OrchestratorActivityBar run={draft} pending={false} />))
      .toContain('Agent 正在处理，等待公开输出…');
    const panel = renderToStaticMarkup(
      <PanelSurface run={draft} onClose={() => {}} onRunChanged={() => {}} />,
    );
    expect(panel).toContain('data-orchestrator-activity="waiting"');

    const done = makeRun({
      status: 'completed',
      nodes: [node('impl', 'completed')],
      conversation: [
        { id: 'conv-goal', at, role: 'user', text: '实现测试' },
        { id: 'conv-1', at, role: 'system', text: '完成', tone: 'success' },
      ],
      events: [toolStarted],
    });
    expect(resolveOrchestratorActivity(done, false)).toBeNull();
    expect(renderToStaticMarkup(<OrchestratorActivityBar run={done} pending={false} />)).toBe('');

    const draftReady = makeRun({
      status: 'waiting_for_boss',
      planDraft: { revision: 'rev-1', at },
      conversation: [
        { id: 'conv-goal', at, role: 'user', text: '实现测试' },
        { id: 'conv-1', at, role: 'system', text: '任务草案已就绪', tone: 'info' },
      ],
    });
    expect(resolveOrchestratorActivity(draftReady, false)).toBeNull();
    expect(renderToStaticMarkup(<OrchestratorActivityBar run={draftReady} pending={false} />)).toBe('');
  });

  it('shows the paused notice and disables the composer input and send button', () => {
    const paused = makeRun({
      status: 'paused',
      nodes: [node('impl', 'ready')],
      conversation: [
        { id: 'conv-goal', at, role: 'user', text: '实现测试' },
        { id: 'conv-1', at, role: 'system', text: '运行已暂停', tone: 'warning' },
      ],
    });
    const html = renderToStaticMarkup(
      <PanelSurface run={paused} onClose={() => {}} onRunChanged={() => {}} />,
    );
    expect(html).toContain('运行已暂停，先继续运行再修改');
    expect(html).toContain('data-pm-paused');
    expect(html).toMatch(/<textarea[^>]*\bdisabled\b/);
    expect(html).toMatch(/<button[^>]*aria-label="发送给编排器"[^>]*\bdisabled\b/);
    expect(html).not.toContain('data-orchestrator-activity');
  });

  it('shows the backend run_paused message and never renders private thinking or tool arguments', async () => {
    const fetchMock = vi.fn(async () => Response.json(
      { error: 'run_paused', message: '运行已暂停，请先继续运行再修改计划。' },
      { status: 409 },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const result = await sendOrchestratorMessage('run-1', { text: '改一下' });
    expect(result).toMatchObject({
      failure: 'run_paused',
      reply: '运行已暂停，请先继续运行再修改计划。',
    });

    const privateEvents: WorkflowEvent[] = [
      event('thinking', { kind: 'thinking', message: 'PRIVATE_THINKING_TEXT' }),
      toolStarted,
      event('status', { kind: 'status', message: '第 2 次拆解未通过，正在重试。' }),
    ];
    const html = renderToStaticMarkup(<PanelSurface
      run={makeRun({ events: privateEvents })}
      onClose={() => {}}
      onRunChanged={() => {}}
    />);
    expect(html).toContain('正在重试');
    expect(html).not.toMatch(/PRIVATE_THINKING_TEXT|PRIVATE_TOOL_ARGS|secret\.txt/);
  });
});
