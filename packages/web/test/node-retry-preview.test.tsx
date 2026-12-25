import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { confirmRetryWithReceipt, type NodeRetryPreview } from '../src/lib/api';
import {
  FailedNodeRetryButton,
  extractCleanupPaths,
  InterruptedArtifactSummary,
  NodeRetryPreviewButton,
  RetryExecutionSummary,
  RetryOverrideWarning,
  RetryPreviewActions,
  RetryScopeSummary,
  isFailedNodeRetryRequest,
  retrySubmissionAllowed,
} from '../src/components/run/NodeRetryPreview';

afterEach(() => vi.unstubAllGlobals());

it.each(['继续跑', '继续执行', '接着跑', '继续重试', '恢复执行', '重新运行'])('routes explicit continuation wording to failed-node retry: %s', (text) => {
  expect(isFailedNodeRetryRequest(text)).toBe(true);
});

it('does not classify ordinary PM conversation as a failed-node retry', () => {
  expect(isFailedNodeRetryRequest('请把这个节点的依赖关系说明一下')).toBe(false);
});

const allowedPreview: NodeRetryPreview = {
  nodeId: 'calculator', token: 'server-token', allowed: true,
  nodes: [{ id: 'calculator', title: '计算器', status: 'failed', effect: 'retry' }],
};
const overridePreview: NodeRetryPreview = {
  ...allowedPreview,
  allowed: false,
  overrideAllowed: true,
  interruptedArtifacts: { status: 'unavailable', reason: '无法读取声明产物' },
  blockReason: '无法完整核验声明产物，已暂停重跑：无法读取声明产物。',
};
const conflictPreview: NodeRetryPreview = {
  ...allowedPreview,
  allowed: false,
  overrideAllowed: false,
  interruptedArtifacts: { status: 'conflict', reason: '工作区归属冲突' },
  blockReason: '工作区归属或文件状态存在冲突，请人工核对后再试：工作区归属冲突',
};
const actions = (preview: NodeRetryPreview, reset = false) => renderToStaticMarkup(
  <RetryPreviewActions preview={preview} reset={reset} submitting={false} loading={false}
    onClose={() => {}} onRefresh={() => {}} onSubmit={() => {}} />,
);

it('distinguishes the selected task, invalid evidence, waiting dependants and independent task', () => {
  const markup = renderToStaticMarkup(<RetryScopeSummary preview={{ nodeId: 'calculator', token: 'server-token', allowed: true, nodes: [
    { id: 'calculator', title: '计算器', status: 'failed', effect: 'retry' },
    { id: 'review', title: '集成复核', status: 'completed', effect: 'invalidate' },
    { id: 'approval', title: '人工放行', status: 'pending', effect: 'wait' },
    { id: 'docs', title: '独立文档', status: 'completed', effect: 'preserve' },
  ] }} />);
  expect(markup).toContain('已有结果作废');
  expect(markup).toContain('下游等待');
  expect(markup).toContain('保持不变');
  expect(markup).toContain('独立文档');
  expect(markup).not.toContain('server-token');
});
it('renders read-only comparison with previous version gaps marked explicitly', () => {
  const mark=renderToStaticMarkup(<RetryExecutionSummary execution={{specVersion:'v2',
    current:{agentId:'agent',model:'current-model'}, modelChange:'unknown',inputChange:'unknown',
    previousInputsRecorded:false,currentInputsKnown:true,inputs:[{id:'a',title:'构建依赖',currentCommit:'a'.repeat(40)}]}} />);
  expect(mark).toContain('上轮没有可核对的上游版本记录');
  expect(mark).toContain('v2');
  expect(mark).toContain('current-model');
  expect(mark).toContain('a'.repeat(12));
  expect(mark).not.toContain('确认重跑');
});
it.each([
  ['changes', '发现 3 项未提交变更', '避免重跑覆盖文件'],
  ['clean', '未发现未提交变更', '文件可能已经提交'],
  ['conflict', '工作区归属不明或存在冲突', '处理冲突'],
  ['unavailable', '暂时无法核验', '无法读取不代表没有产物'],
] as const)('shows only read-only workspace signals: %s', (status, finding, guidance) => {
  const evidence = { status, count: 3, path: 'private-file.txt' };
  const html = renderToStaticMarkup(<InterruptedArtifactSummary evidence={evidence} />);
  expect(html).toContain(finding);
  expect(html).toContain(guidance);
  expect(html).toContain('文件存在不代表内容正确，也不代表已通过验收');
  expect(html).not.toMatch(/private-file|<button|<form/);
  if (status !== 'changes') expect(html).not.toContain('3 项');
});

it('has no confirm action before an authoritative preview', () => {
  const markup = renderToStaticMarkup(<NodeRetryPreviewButton runId="example" nodeId="calculator" />);
  expect(markup).toContain('预览重跑');
  expect(markup).not.toContain('确认重跑此节点');
});
it('describes a reset without implying a new execution or allowing an unpreviewed submit', () => {
  const markup = renderToStaticMarkup(<NodeRetryPreviewButton reset runId="example" nodeId="calculator" />);
  expect(markup).toContain('重置影响预览');
  expect(markup).toContain('不会自动运行');
  expect(markup).not.toContain('确认重置');
  expect(markup).not.toContain('重跑');
  const scope = renderToStaticMarkup(<RetryScopeSummary preview={{ nodeId:'a', allowed:true, token:'t', supersededApprovals:1,
    nodes:[{id:'a',title:'计算器',status:'completed',effect:'reset'}] }} />);
  expect(scope).toContain('重置目标');
  expect(scope).toContain('撤销 1 个待审批请求');
});

it('shows an explicit warning and override button when only unverified artifacts are blocked', () => {
  const html = actions(overridePreview);
  expect(html).toContain('data-retry-override');
  expect(html).toContain('旧产物尚未核验');
  expect(html).toContain('可能覆盖工作区中未保存的改动');
  expect(html).toContain('未核验仍重跑');
  expect(html).toContain('刷新核验');
  expect(html).not.toContain('确认重跑此节点');
  expect(retrySubmissionAllowed(overridePreview, false, false)).toBe(false);
  expect(retrySubmissionAllowed(overridePreview, true, true)).toBe(false);
  expect(retrySubmissionAllowed(overridePreview, false, true)).toBe(true);
  expect(renderToStaticMarkup(<RetryOverrideWarning preview={overridePreview} />)).toContain('不会自动重跑');
});

it('keeps conflict/blocked previews without an override action and leaves normal allows unchanged', () => {
  const conflict = actions(conflictPreview);
  expect(conflict).not.toContain('data-retry-override');
  expect(conflict).not.toContain('未核验仍重跑');
  expect(conflict).not.toContain('确认重跑此节点');
  expect(conflict).toContain('返回');
  expect(conflict).toContain('刷新核验');

  const normal = actions(allowedPreview);
  expect(normal).toContain('确认重跑此节点');
  expect(normal).not.toContain('data-retry-override');
  expect(normal).not.toContain('未核验仍重跑');
  expect(retrySubmissionAllowed(allowedPreview, false, false)).toBe(true);
  expect(retrySubmissionAllowed(null, false, true)).toBe(false);
});

it('sends allowUnverified only for the explicit override confirmation', async () => {
  const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => Response.json({
    ok: true, reused: false,
    receipt: {
      requestId: '00000000-0000-4000-8000-000000000000', runId: 'run-1', nodeId: 'calculator',
      state: 'accepted', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
      message: '已登记',
    },
  }));
  vi.stubGlobal('fetch', fetchMock);
  await confirmRetryWithReceipt('run-1', 'calculator', overridePreview.token, '00000000-0000-4000-8000-000000000000', true);
  const overrideBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
  expect(overrideBody).toMatchObject({
    nodeId: 'calculator', previewToken: overridePreview.token, allowUnverified: true,
  });

  fetchMock.mockClear();
  await confirmRetryWithReceipt('run-1', 'calculator', allowedPreview.token, '00000000-0000-4000-8000-000000000000');
  const normalBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
  expect(normalBody).not.toHaveProperty('allowUnverified');
});

it('preserves a retry instruction and literal cleanup paths through confirmation', async () => {
  expect(extractCleanupPaths('重跑 server/{ 后再试')).toEqual(['server/{']);
  const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => Response.json({
    ok: true, reused: false,
    receipt: {
      requestId: '00000000-0000-4000-8000-000000000000', runId: 'run-1', nodeId: 'calculator',
      state: 'accepted', createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
      message: '已登记',
    },
  }));
  vi.stubGlobal('fetch', fetchMock);
  await confirmRetryWithReceipt('run-1', 'calculator', allowedPreview.token,
    '00000000-0000-4000-8000-000000000000', false, ['server/{'], '重跑 server/{ 后再试');
  const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
  expect(body).toMatchObject({
    nodeId: 'calculator', previewToken: allowedPreview.token,
    cleanupPaths: ['server/{'], reason: '重跑 server/{ 后再试',
  });
});

it('offers a direct retry entry for failed nodes on the canvas and hides it otherwise', () => {
  const failed = renderToStaticMarkup(
    <FailedNodeRetryButton runId="run-1" node={{ id: 'impl', status: 'failed' }} />,
  );
  expect(failed).toContain('预览重跑');
  expect(failed).toContain('aria-haspopup="dialog"');
  expect(failed).toContain('data-node-retry-trigger="retry-failed"');
  for (const status of ['completed', 'running', 'ready', 'pending'] as const) {
    expect(renderToStaticMarkup(
      <FailedNodeRetryButton runId="run-1" node={{ id: 'impl', status }} />,
    )).toBe('');
  }
  const interrupted = renderToStaticMarkup(
    <FailedNodeRetryButton runId="run-1" node={{ id: 'impl', status: 'ready', interruptedAt: '2026-12-20T00:00:00.000Z' }} />,
  );
  expect(interrupted).toBe('');
});
