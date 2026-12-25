import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PanelSurface } from '../src/components/run/OrchestratorPanel';
import { sendOrchestratorMessage } from '../src/lib/api';
import { getRunDetail } from '../src/data/run-detail';

const base = getRunDetail('run-collab-core')!;
const task = base.nodes[0]!;
const render = (run: typeof base, node?: string, draft?: { id: string; title: string; revision: string }) =>
  renderToStaticMarkup(
    <StaticRouter location="/runs/test">
      <PanelSurface run={run} topicNodeId={node} draftTopic={draft} onClose={() => {}} onRunChanged={() => {}} />
    </StaticRouter>,
  );

afterEach(() => vi.unstubAllGlobals());

describe('human feedback goes only to the PM', () => {
  it.each([true, false])('keeps the original node context in new and legacy runs (%s)', (enabled) => {
    const html = render({ ...base, status: 'running', supervisorEnabled: enabled }, task.id);
    expect(html).toContain(`data-pm-task="${task.id}"`);
    expect(html).toContain('只发给编排器');
    expect(html).not.toMatch(/快捷指令可直接发送|直接转告|重置此节点/);
  });

  it('pins draft context and disables stale or removed targets rather than silently sending global feedback', () => {
    const run = {
      ...base,
      nodes: [],
      nodeCount: 0,
      stage: 'orchestrate' as const,
      status: 'draft' as const,
      planDraft: { revision: 'r2', at: base.updatedAt },
    };
    expect(render(run, undefined, { id: 'draft-1', title: '草案节点甲', revision: 'r2' })).toContain('草案任务 · 草案节点甲');
    expect(render(run, undefined, { id: 'draft-1', title: '草案节点甲', revision: 'r1' })).toContain('关联任务已变化');
    expect(render({ ...base, status: 'running' }, 'removed')).toContain('关联任务已变化');
  });

  it('remains read-only after final acceptance and retains paused-run safety', () => {
    expect(render({ ...base, status: 'completed' }, task.id)).not.toContain('aria-label="发送给编排器"');
    expect(render({ ...base, status: 'paused' }, task.id)).toContain('先继续运行再修改');
  });

  it('offers terminal failed-node recovery through retry-failed instead of PM amendment', () => {
    const failedRun = {
      ...base,
      status: 'running' as const,
      nodes: base.nodes.map((node, index) =>
        index === 0 ? { ...node, status: 'failed' as const, failureReason: 'artifact scope rejected' } : node,
      ),
    };
    const html = render(failedRun, task.id);
    expect(html).toContain('data-pm-failed-retry');
    expect(html).toContain('预览重跑');
    expect(render(failedRun)).toContain('data-pm-failed-retry');
  });

  it('sends the literal user idea with a node ID and version, never a node mutation; conflict is not retried', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'stale_feedback_node', message: '该节点的草案已更新' }), { status: 409 }),
    );
    vi.stubGlobal('fetch', fetcher);
    const body = { text: '重试', nodeId: 'T3', draftRevision: 'rev-a' };
    const out = await sendOrchestratorMessage('run/a', body);
    expect(out?.failure).toBe('stale_feedback_node');
    expect(out?.reply).toBe('该节点的草案已更新');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/runs/run%2Fa/messages');
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual(body);
  });
});
