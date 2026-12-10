import { ArrowRight, GitBranch, Play } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { fetchNodeRetryPreview, retryFailedNode, type NodeRetryPreview, type PullRetryGuard } from '../../lib/api';
import { nodeStatusMeta } from '../../lib/workflow-meta';
import { Button } from '../ui/Button';

const groups = [
  { effect: 'retry', label: '本次执行', detail: '现在只运行选中的节点。', tone: 'bg-accent-soft' },
  { effect: 'invalidate', label: '已有结果作废', detail: '旧结果不能继续作为验收或审批依据。', tone: 'bg-warning-soft' },
  { effect: 'wait', label: '下游等待', detail: '这些节点不会自动启动，恢复编排后按依赖推进。', tone: 'bg-subtle' },
  { effect: 'preserve', label: '保持不变', detail: '不清空这些节点的现有状态，也不会在本次重跑中启动。', tone: 'bg-subtle' },
] as const;

export function RetryScopeSummary({ preview }: { preview: NodeRetryPreview }) {
  return <div className="mt-3 space-y-2" aria-label="影响范围">
    {groups.map(({ effect, label, detail, tone }) => {
      const items = preview.nodes.filter((node) => node.effect === effect);
      if (!items.length) return null;
      const body = <><p className="!mb-1.5 !mt-1 text-[11px] leading-4">{detail}</p>
        <ul className="space-y-1" aria-label={label}>
          {items.map(({ id, title, status }) => <li key={id} className="flex items-baseline justify-between gap-2 text-xs">
            <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
            <span className="shrink-0 text-[11px] text-muted">{nodeStatusMeta[status]?.label ?? status}</span>
          </li>)}
        </ul></>;
      return <div key={effect} className={'rounded-xl px-3 py-2 ' + tone} data-retry-effect={effect}>
        {effect === 'preserve' && items.length > 3
          ? <details><summary className="cursor-pointer text-xs font-semibold">{label} · {items.length}</summary>{body}</details>
          : <><h3 className="text-xs font-semibold">{label} · {items.length}</h3>{body}</>}
      </div>;
    })}
  </div>;
}

export function NodeRetryPreviewButton({ runId, nodeId, onDone, disabled, prGuard }: {
  runId: string;
  nodeId: string;
  onDone?: () => void;
  disabled?: boolean;
  prGuard?: PullRetryGuard;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const descId = useId();
  const [preview, setPreview] = useState<NodeRetryPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [resultMessage, setResultMessage] = useState<string>();
  const revision = useRef(0);

  useEffect(() => () => { revision.current += 1; }, []);

  async function refresh() {
    const request = ++revision.current;
    setPreview(null);
    setLoading(true);
    setError(undefined);
    try {
      const next = await fetchNodeRetryPreview(runId, nodeId);
      if (revision.current === request) setPreview(next);
    } catch (cause) {
      if (revision.current === request) setError(cause instanceof Error ? cause.message : '暂时无法读取重跑影响。');
    } finally {
      if (revision.current === request) setLoading(false);
    }
  }

  function open() {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setResultMessage(undefined);
    dialog.showModal();
    void refresh();
  }

  function close() {
    if (submitting) return;
    revision.current += 1;
    dialogRef.current?.close();
  }

  async function submit() {
    if (!preview?.allowed || loading || submitting) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const response = await retryFailedNode(runId, nodeId, preview.token, prGuard);
      const node = response.run.nodes.find((item) => item.id === nodeId);
      if (node?.failureReason) setResultMessage('本次重跑仍未通过：' + node.failureReason);
      dialogRef.current?.close();
      onDone?.();
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : '定点重跑未完成，请刷新范围后再试。');
      onDone?.();
    } finally {
      setSubmitting(false);
    }
  }

  return <>
    <Button size="sm" aria-haspopup="dialog" onClick={open} disabled={disabled}>
      <GitBranch className="size-3.5" aria-hidden="true" />预览重跑
    </Button>
    {resultMessage && <span className="text-xs text-danger" role="status">{resultMessage}</span>}
    <dialog ref={dialogRef} className="studio-dialog !w-[min(35rem,calc(100%-1.75rem))]" data-node-retry-preview
      aria-labelledby={headingId} aria-describedby={descId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id={headingId} className="flex items-center gap-2"><GitBranch className="size-4 text-accent" aria-hidden="true" />重跑影响预览</h2>
      <p id={descId} className="!mb-2 text-xs">确认前不会启动节点。执行时会再次核对范围，避免沿用过期的预览。</p>
      {loading && <p role="status" className="!mb-1 text-xs">正在读取影响范围…</p>}
      {error && <p role="alert" className="!mb-1 !text-danger text-xs">{error}</p>}
      {preview && !preview.allowed && <p role="status" className="!mb-1 !text-warning text-xs">{preview.blockReason || '当前状态不能重跑。'}</p>}
      {preview && <RetryScopeSummary preview={preview} />}
      <div className="studio-actions mt-4 justify-end">
        <Button size="sm" variant="secondary" autoFocus onClick={close} disabled={submitting}>返回</Button>
        {(!preview || !preview.allowed) && !loading &&
          <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={submitting}>
            刷新范围<ArrowRight className="size-3" aria-hidden="true" />
          </Button>}
        {preview?.allowed && <Button size="sm" onClick={() => void submit()} disabled={submitting || loading}>
          <Play className="size-3" aria-hidden="true" />{submitting ? '正在执行…' : '确认重跑此节点'}
        </Button>}
      </div>
    </dialog>
  </>;
}