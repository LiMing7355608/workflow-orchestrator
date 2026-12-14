import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { InterruptedArtifactSummary, NodeRetryPreviewButton, RetryExecutionSummary, RetryScopeSummary } from '../src/components/run/NodeRetryPreview';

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
