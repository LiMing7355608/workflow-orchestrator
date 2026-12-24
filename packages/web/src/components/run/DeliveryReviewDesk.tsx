import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { ClipboardCheck, FileDiff } from 'lucide-react';
import { deliveryDeskQuery, nodeWorkbenchLink } from '../../lib/delivery-library';
import { fetchNodeArtifact, type NodeArtifactView } from '../../lib/api';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { Badge } from '../ui/Badge';
import { Button, buttonStyles } from '../ui/Button';
import { NodeArtifactEvidence, artifactEvidenceState } from './NodeArtifactEvidence';
import { AttemptHistory } from './AttemptHistory';
import { DiffReviewLines } from './DiffReviewLines';
import { FixedBehaviorComparison } from './FixedBehaviorComparison';
import { VisualReviewPanel } from './VisualReviewPanel';

export function deliveryReviewNodes(run: WorkflowRunDetail) {
  const rank = (node: WorkflowNode) => {
    const status = artifactEvidenceState(node, run.artifactGate, run.artifactExpectation);
    return node.status === 'failed' || status === 'failed' ? 0 :
      status === 'stale' || status === 'unavailable' ? 1 :
        node.delivery || node.handoff?.observed.delivery ? 2 : 3;
  };
  return run.nodes.filter(node => node.type === 'implement' || node.verification)
    .sort((a, b) => rank(a) - rank(b));
}

export function reviewsForDelivery(run: WorkflowRunDetail, node: WorkflowNode) {
  const commit = node.handoff?.observed.publishedCommit ?? node.publishedCommit;
  return run.nodes.filter(n => n.type === 'review' && n.verifiedInputs?.some(input => input.nodeId === node.id))
    .map(n => ({ ...n, current: Boolean(commit && n.verifiedInputs?.some(input => input.nodeId === node.id && input.commit === commit)) }));
}

export function deliveryDiffScope(node: WorkflowNode, view: NodeArtifactView) {
  if (!view.comparison) return 'legacy';
  const commit = node.handoff?.observed.publishedCommit ?? node.publishedCommit;
  if (view.scope === 'published' && node.status === 'completed' && view.comparison.commit === commit) return 'published';
  if (view.scope === 'rejected-candidate' && node.status === 'failed' && view.comparison.commit === node.verification?.commit) return 'candidate';
  return 'outdated';
}

type DiffState = { kind: 'checking' } | { kind: 'missing' } | { kind: 'ready'; view: NodeArtifactView };

function DeliveryDiff({ runId, node, live }: { runId: string; node: WorkflowNode; live: boolean }) {
  const [diff, setDiff] = useState<DiffState>({ kind: 'checking' });
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!live) return;
    let active = true;
    setDiff({ kind: 'checking' });
    void fetchNodeArtifact(runId, node.id).then(view => {
      if (active) setDiff(view ? { kind: 'ready', view } : { kind: 'missing' });
    }, () => { if (active) setDiff({ kind: 'missing' }); });
    return () => { active = false; };
  }, [live, runId, node.id, refresh]);
  const delivery = node.handoff?.observed.delivery ?? node.delivery;
  const files = delivery?.files ?? [];
  const removed = delivery?.removed ?? [];
  const scope = diff.kind === 'ready' ? deliveryDiffScope(node, diff.view) : undefined;
  return <section className="min-w-0 space-y-2 rounded-xl border border-line bg-surface p-3" aria-label="文件差异">
    <h3 className="flex items-center gap-1.5 text-sm font-semibold"><FileDiff className="size-4 text-accent" />交付文件与差异</h3>
    {!delivery && <p className="text-xs text-muted">{node.recovery ? '有恢复草稿，尚未形成正式交付。' : '暂无正式交付文件。'}</p>}
    {delivery && <ul className="space-y-1 text-xs">
      {files.map(f => <li key={f.path} className="rounded-lg bg-subtle px-2 py-1 [overflow-wrap:anywhere]"><code>{f.path}</code> <span className="text-muted">· {f.bytes} 字节</span></li>)}
      {removed.map(path => <li key={'removed:' + path} className="rounded-lg bg-subtle px-2 py-1 [overflow-wrap:anywhere]"><code>{path}</code> <span className="text-muted">· 已删除</span></li>)}
    </ul>}
    {live && <details className="border-t border-line pt-2" data-delivery-diff>
      <summary className="cursor-pointer text-xs font-medium text-accent">查看采集到的代码差异</summary>
      <div className="mt-2 space-y-2 text-xs">
        <p className="text-muted">代码差异用于查看改动，不等于验收通过。</p>
        {diff.kind === 'checking' && <p role="status" className="text-muted">正在读取差异…</p>}
        {diff.kind === 'missing' && <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-muted">未读取到差异，不代表没有改动。</p>
          <Button size="sm" variant="secondary" onClick={() => setRefresh(value => value + 1)}>重读差异</Button></div>}
        {scope === 'outdated' && <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-muted">运行已切换版本，暂不显示这份差异。</p>
          <Button size="sm" variant="secondary" onClick={() => setRefresh(value => value + 1)}>重读差异</Button>
        </div>}
        {diff.kind === 'ready' && scope !== 'outdated' && <>
          <Badge tone={scope === 'published' ? 'neutral' : 'amber'}>{scope === 'published' ? '当前交付提交的差异' :
            scope === 'candidate' ? '未通过验收的候选差异' : '历史采集 · 未绑定提交'}</Badge>
          {diff.view.comparison && <p className="text-muted [overflow-wrap:anywhere]">
            基线 <code className="select-all">{diff.view.comparison.baseCommit}</code>{' → '}
            <code className="select-all">{diff.view.comparison.commit}</code>
          </p>}
          <p className="break-words text-muted [overflow-wrap:anywhere]">{diff.view.files.length} 个文件 · {diff.view.bytes} 字节</p>
          <DiffReviewLines key={JSON.stringify(diff.view.comparison ?? null)} patch={diff.view.diff}
            version={scope === 'published' || scope === 'candidate' ? diff.view.comparison : undefined}
            runId={runId} nodeId={node.id} agent={node.agent} />
        </>}
      </div>
    </details>}
  </section>;
}

type DeskProps = { run: WorkflowRunDetail; live: boolean; fixedBehaviorRevision?: string };

export function DeliveryReviewDesk(props: DeskProps) {
  return props.live ? <LiveDeliveryDesk {...props} /> : null;
}

function LiveDeliveryDesk({ run, fixedBehaviorRevision }: DeskProps) {
  const [params, setParams] = useSearchParams();
  const { key, state } = useLocation();
  const heading = useRef<HTMLElement>(null);
  const requested = params.getAll('deliveryNode');
  const nodes = deliveryReviewNodes(run);
  const scoped = requested.length > 0;
  const node = !scoped ? nodes[0] : requested.length === 1 && requested[0]
    ? nodes.find(n => n.id === requested[0]) : undefined;
  // Once per navigation, not on stream updates or while a node modal is open.
  const reveal = scoped && !params.has('node');
  const workbench = node && !params.getAll('demo').includes('1') && nodeWorkbenchLink(run, node);
  useEffect(() => {
    if (!reveal) return;
    const frame = requestAnimationFrame(() => {
      const target = heading.current;
      if (!target || target.closest('[inert]') || document.querySelector('dialog[open]')) return;
      target.closest('details')?.setAttribute('open', '');
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [key, reveal]);
  if (!scoped && !node) return null;
  const blocked = nodes.filter(n => n.status === 'failed' || artifactEvidenceState(n, run.artifactGate, run.artifactExpectation) === 'failed').length;
  return <details key={JSON.stringify([run.id, requested])} className="rounded-2xl border border-line bg-surface p-3.5" data-delivery-review="" open={scoped || undefined}>
    <summary ref={heading} className="scroll-mt-4 cursor-pointer rounded text-sm font-semibold text-ink focus-visible:outline-accent">
      <ClipboardCheck className="mx-1 inline size-4 text-accent" aria-hidden="true" />交付验收台
      <span className="ml-2 text-xs font-normal text-muted">{nodes.length} 个节点{blocked > 0 ? ' · ' + blocked + ' 个受阻' : ''}</span>
    </summary>
    <div className="mt-3 space-y-3">
      {!node && <p role="status" data-delivery-unavailable="" className="rounded-xl bg-subtle px-3 py-2 text-sm text-ink">
        指定的交付节点不可用。{nodes.length ? '请选择其他节点查看验收。' : '本次运行暂无可验收的节点。'}
      </p>}
      {nodes.length > 0 && <header className="flex flex-wrap items-center justify-between gap-2">
        <form method="get" className="flex min-w-0 flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault();
          const id = new FormData(event.currentTarget).get('deliveryNode');
          if (typeof id === 'string' && id) setParams({ view: 'plan', deliveryNode: id }, { replace: true, state });
        }}>
          <input type="hidden" name="view" value="plan" />
          <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs font-medium">
            交付节点
            <select key={node?.id ?? null} name="deliveryNode" required defaultValue={node?.id ?? ''}
              className="min-w-0 max-w-full rounded-xl border border-line bg-surface px-2.5 py-1.5 text-sm focus-visible:outline-accent">
              {!node && <option value="" disabled>请选择交付节点</option>}
              {nodes.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <Button type="submit" size="sm" variant="secondary">查看验收</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {workbench && <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={workbench}>查看任务源码</Link>}
          {node && <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} replace state={state}
            to={deliveryDeskQuery(params, node.id, true)}>查看节点记录</Link>}
        </div>
      </header>}
      {node && <DeliveryEvidence key={JSON.stringify([run.id, node.id])} run={run} node={node} fixedBehaviorRevision={fixedBehaviorRevision} />}
    </div>
  </details>;
}

function DeliveryEvidence({ run, node, fixedBehaviorRevision }: Omit<DeskProps, 'live'> & { node: WorkflowNode }) {
  const reviews = reviewsForDelivery(run, node);
  const delivery = node.handoff?.observed.delivery ?? node.delivery;
  const commit = node.handoff?.observed.publishedCommit ?? node.publishedCommit;
  const criteria = node.handoff?.declared.acceptance ?? node.acceptance ?? [];
  return <>
      {fixedBehaviorRevision && <FixedBehaviorComparison key={fixedBehaviorRevision} runId={run.id} revision={fixedBehaviorRevision} />}
      <div className="rounded-xl bg-subtle px-3 py-2 text-xs text-muted [overflow-wrap:anywhere]">
        当前交付提交 <code className="select-all text-ink">{commit ?? '未取得'}</code>
        {' · '}产物版本 <code className="select-all text-ink">{delivery?.revision ?? '未取得'}</code>
      </div>
      {commit && delivery && nodeWorkbenchLink(run,node) && <VisualReviewPanel key={JSON.stringify([run.id,node.id,commit,delivery.revision])}
        pin={{runId:run.id,nodeId:node.id,commit,revision:delivery.revision}} messages={run.conversation} closed={run.status==='completed'} paused={run.status==='paused'} />}
      <AttemptHistory key={node.id} runId={run.id} nodeId={node.id} revision={JSON.stringify([node.attempts,node.status,node.finishedAt,commit])} />
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <DeliveryDiff key={JSON.stringify([node.id, commit, delivery?.revision, node.verification?.commit, node.attempts, node.finishedAt, node.status])}
          runId={run.id} node={node} live />
        <div className="min-w-0 space-y-2">
          {node.failureReason && <section aria-label="退回理由" className="rounded-xl border border-line p-3 text-xs [overflow-wrap:anywhere]">
            <h3 className="font-semibold text-danger">退回理由</h3>
            <p className="mt-1 text-danger">{node.failureReason}</p>
          </section>}
          <NodeArtifactEvidence node={node} gate={run.artifactGate} expectation={run.artifactExpectation} />
          <section aria-label="审查记录" className="rounded-xl border border-line p-3 text-xs">
            <h3 className="font-semibold">审查记录</h3>
            {!reviews.length && <p className="mt-1 text-muted">没有记录到对应的审查提交。</p>}
            {reviews.map(review => <div key={review.id} className="mt-1.5 flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
              <a className="text-accent underline" href={'?view=plan&deliveryNode=' + encodeURIComponent(node.id) + '&node=' + encodeURIComponent(review.id)}>{review.title}</a>
              <Badge tone={review.current ? 'neutral' : 'amber'}>{review.current ? '针对当前提交' : '不是当前提交'}</Badge>
              {review.reviewVerdict === 'approved' && <span>审查通过</span>}
              {review.reviewVerdict === 'changes_requested' && <span>审查要求修改</span>}
            </div>)}
            <p className="mt-1 text-muted">审查结论不等于自动验收结果。</p>
          </section>
          {criteria.length > 0 && <details className="rounded-xl border border-line p-3 text-xs">
            <summary className="cursor-pointer font-medium">规格里的验收条款（{criteria.length} 条）</summary>
            <ul className="ml-4 mt-2 list-disc space-y-1 [overflow-wrap:anywhere]">{criteria.map((item, i) => <li key={i}>{item}</li>)}</ul>
            <p className="mt-2 text-muted">规格列出的条款不代表已运行。</p>
          </details>}
        </div>
      </div>
  </>;
}
