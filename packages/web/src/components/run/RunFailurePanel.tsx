import { AlertTriangle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { latestFailedNode } from '../../lib/failure-location';
import { formatDateTime } from '../../lib/format';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { AttemptHistory } from './AttemptHistory';
import { NodeArtifactEvidence } from './NodeArtifactEvidence';

export function RunFailurePanel({ run, onNode }: { run: WorkflowRunDetail; onNode: (id: string) => void }) {
  const node = latestFailedNode(run.nodes);
  const failure = run.planFailure;
  return <section aria-label="失败定位" data-failure-location tabIndex={0}
    className="workspace-scroll max-h-[48vh] shrink-0 space-y-2.5 overflow-y-auto border-b border-line bg-surface px-4 py-3 text-xs">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><AlertTriangle aria-hidden="true" className="size-4 text-danger" />失败定位</h2>
      <Link to="/runs?status=failed" className="text-accent underline underline-offset-2">返回失败记录</Link>
    </header>
    {node ? <>
      <div className="flex flex-wrap items-center gap-2">
        <strong>{node.title}</strong>
        {node.finishedAt && <time dateTime={node.finishedAt} className="text-muted">{formatDateTime(node.finishedAt)}</time>}
        <Button size="sm" variant="secondary" onClick={() => onNode(node.id)}>打开节点记录</Button>
      </div>
      <p className="whitespace-pre-wrap leading-5 text-danger [overflow-wrap:anywhere]">{node.failureReason ?? '没有记录到具体失败原因。'}</p>
      <div className="grid items-start gap-2.5 md:grid-cols-2 [&>*]:min-w-0">
      <AttemptHistory key={JSON.stringify([run.id, node.id, node.finishedAt])} runId={run.id} nodeId={node.id}
        revision={JSON.stringify([node.attempts, node.status, node.finishedAt])} failure={{ at: node.finishedAt }} />
      {node.verification || node.type === 'implement'
        ? <NodeArtifactEvidence node={node} gate={run.artifactGate} expectation={run.artifactExpectation} />
        : <p className="rounded-xl border border-line px-3.5 py-3 text-muted">此节点没有独立验收凭证。请查看下方原始事件。</p>}
      </div>
    </> : <>
      <p className="whitespace-pre-wrap leading-5 text-danger [overflow-wrap:anywhere]">
        {failure?.message ?? (run.status === 'failed' ? '运行失败，但没有可定位的节点。请查看下方运行事件。' : '当前运行已不处于失败状态。原历史可在下方事件流查看。')}
      </p>
      {Boolean(failure?.issues?.length) && <ul className="ml-4 list-disc space-y-1 text-muted [overflow-wrap:anywhere]">
        {failure?.issues?.map((issue, i) => <li key={i}>{issue.message}</li>)}
      </ul>}
    </>}
  </section>;
}
