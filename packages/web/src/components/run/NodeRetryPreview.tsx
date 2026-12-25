import { AlertTriangle, ArrowRight, GitBranch, Play, RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { fetchNodeResetPreview, confirmResetWithReceipt, fetchNodeRetryPreview, confirmRetryWithReceipt, getRetryReceipt, getRetryReceipts, type NodeRetryReceipt, type NodeRetryPreview } from '../../lib/api';
import { displayNodeStatus, nodeStatusMeta } from '../../lib/workflow-meta';
import type { WorkflowNode } from '../../types/workflow';
import { Button } from '../ui/Button';

const groups = [
  { effect: 'reset', label: '重置目标', detail: '清空本轮执行状态，保留历史记录。', tone: 'bg-accent-soft' },
  { effect: 'retry', label: '本次执行', detail: '现在只运行选中的节点。', tone: 'bg-accent-soft' },
  { effect: 'invalidate', label: '已有结果作废', detail: '旧结果不能继续作为验收或审批依据。', tone: 'bg-warning-soft' },
  { effect: 'wait', label: '下游等待', detail: '这些节点不会自动启动，恢复编排后按依赖推进。', tone: 'bg-subtle' },
  { effect: 'preserve', label: '保持不变', detail: '不修改这些节点的现有状态。', tone: 'bg-subtle' },
] as const;

type ArtifactCheck = NonNullable<NodeRetryPreview['interruptedArtifacts']>;

export function InterruptedArtifactSummary({ evidence }: { evidence: ArtifactCheck }) {
  const { status, count } = evidence;
  const changes = typeof count === 'number' && Number.isSafeInteger(count) && count > 0
    ? ' ' + count + ' 项未提交变更' : '未提交变更';
  const [finding, guidance] = {
    changes: ['声明范围内发现' + changes, '先检查工作区差异，确认是否已有本轮产物，避免重跑覆盖文件。'],
    clean: ['声明范围内未发现未提交变更', '文件可能已经提交。请对照提交记录与任务要求，再决定是否重跑。'],
    conflict: ['工作区归属不明或存在冲突', '先确认工作区属于本次任务并处理冲突，再刷新核验结果。'],
    unavailable: ['暂时无法核验', '请检查工作区是否可访问，再刷新。无法读取不代表没有产物。'],
  }[status] ?? ['核验状态未知', '请先手动检查工作区。'];
  return <section className="mt-3 rounded-xl border border-border px-3 py-2.5 text-xs" aria-label="中断后产物核验" data-interrupted-artifacts={status}>
    <h3 className="font-semibold">中断后产物核验</h3>
    <p role="status" className="!my-1.5 text-xs"><strong>{finding}。</strong>{guidance}</p>
    <div className="leading-5 text-muted">只检查任务声明范围内的文件。文件存在不代表内容正确，也不代表已通过验收。</div>
  </section>;
}

export function RetryExecutionSummary({execution}: {execution:NonNullable<NodeRetryPreview['execution']>}) {
  const {previous,current,inputs}=execution;
  const labels={same:'一致',changed:'已变化',unknown:'无法比较'};
  const modelLabel=(item:typeof current)=>item
    ? (item.agentLabel || item.agentId)+' · '+(item.model || '未指定模型')
    : '无记录';
  function revision(commit:string|undefined,known:boolean) {
    return commit ? <code title={commit}>{commit.slice(0,12)}</code> : known ? '未列入' : '无记录';
  }
  return <section className="mt-3 rounded-xl border border-border px-3 py-2.5 text-xs" aria-label="重跑输入核对">
    <h3 className="font-semibold">重跑输入核对</h3>
    <p className="!my-1.5 text-xs">使用当前规格 <strong>{execution.specVersion || '未标记'}</strong>，不是恢复旧版本。</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
      <dt className="text-muted">上次请求</dt><dd>{modelLabel(previous)}</dd>
      <dt className="text-muted">当前设置</dt><dd>{modelLabel(current)}</dd>
      <dt className="text-muted">模型请求</dt><dd>{labels[execution.modelChange]}</dd>
    </dl>
    <details className="mt-2">
      <summary className="cursor-pointer font-medium">上游发布版本 · {labels[execution.inputChange]}</summary>
      {!execution.previousInputsRecorded && <p className="!my-1 text-xs">上轮没有可核对的上游版本记录。</p>}
      {!execution.currentInputsKnown && <p className="!my-1 text-xs">当前有无法核对的上游版本。</p>}
      {!!inputs.length && <ul className="mt-1.5 max-h-32 space-y-1 overflow-auto">
        {inputs.map(item=><li key={item.id} className="rounded-lg bg-subtle px-2 py-1 [overflow-wrap:anywhere]">
          <strong>{item.title}</strong> · 上次 {revision(item.previousCommit,execution.previousInputsRecorded)} → 当前 {revision(item.currentCommit,execution.currentInputsKnown)}
        </li>)}
      </ul>}
      {!inputs.length && execution.currentInputsKnown && <p className="!my-1 text-xs">当前没有已发布的上游提交。</p>}
    </details>
  </section>;
}

export function RetryScopeSummary({ preview }: { preview: NodeRetryPreview }) {
  return <div className="mt-3 space-y-2" aria-label="影响范围">
    {!!preview.supersededApprovals && <p className="text-xs text-warning">同时撤销 {preview.supersededApprovals} 个待审批请求。</p>}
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

/**
 * 旧产物无法完整核验时的显式人工确认入口。
 *
 * 只在后端明确给出 `overrideAllowed: true` 且当前预览被挡下时出现；冲突、
 * 已交付等不可覆盖的场景不会出现，普通 allowed 场景也看不到这段警示。
 */
export function RetryOverrideWarning({ preview }: { preview: NodeRetryPreview }) {
  if (preview.allowed || preview.overrideAllowed !== true) return null;
  return <section role="alert" data-retry-override className="mt-3 rounded-xl border border-warning/35 bg-warning-soft/60 px-3 py-2.5 text-xs">
    <h3 className="flex items-center gap-1.5 font-semibold text-warning">
      <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.8} />
      旧产物尚未核验，仍要重跑？
    </h3>
    <p className="!my-1.5 leading-5 text-ink">
      无法完整核验声明产物。继续重跑可能覆盖工作区中未保存的改动，旧产物也不能继续作为验收或审批依据。
      请先人工检查工作区；确认后才会提交，不会自动重跑。
    </p>
  </section>;
}

/** 提交判定：普通 allowed 直接确认；只有 overrideAllowed + 显式人工确认才放行。 */
export function retrySubmissionAllowed(
  preview: NodeRetryPreview | null,
  reset: boolean,
  allowUnverified: boolean,
): boolean {
  if (!preview) return false;
  if (preview.allowed) return true;
  // A conflict may expose only literal host-derived candidates. The server
  // revalidates and removes them before taking a fresh evidence snapshot.
  if (!reset && !allowUnverified && (preview.cleanupCandidates?.length ?? 0) > 0) return true;
  return !reset && allowUnverified === true && preview.overrideAllowed === true;
}

export function RetryPreviewActions({
  preview,
  reset,
  disabled,
  submitting,
  loading,
  onClose,
  onRefresh,
  onSubmit,
}: {
  preview: NodeRetryPreview | null;
  reset: boolean;
  disabled?: boolean;
  submitting: boolean;
  loading: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onSubmit: (allowUnverified: boolean) => void;
}) {
  const override = Boolean(preview && !reset && !preview.allowed && preview.overrideAllowed === true);
  const cleanup = Boolean(preview && !reset && !preview.allowed && (preview.cleanupCandidates?.length ?? 0) > 0);
  return <>
    {!reset && preview && <RetryOverrideWarning preview={preview} />}
    <div className="studio-actions mt-4 justify-end">
      <Button size="sm" variant="secondary" autoFocus onClick={onClose} disabled={submitting}>返回</Button>
      {(!preview || !preview.allowed || (!reset && preview.interruptedArtifacts)) && !loading &&
        <Button size="sm" variant="secondary" onClick={onRefresh} disabled={submitting}>
          {!reset && preview?.interruptedArtifacts ? '刷新核验' : '刷新范围'}<ArrowRight className="size-3" aria-hidden="true" />
        </Button>}
      {(preview?.allowed || cleanup) && <Button size="sm" variant={reset ? 'danger' : 'primary'} data-retry-cleanup-submit={cleanup || undefined} onClick={() => onSubmit(false)} disabled={disabled || submitting || loading}>
        {reset ? <RotateCcw className="size-3" aria-hidden="true" /> : <Play className="size-3" aria-hidden="true" />}
        {submitting ? '正在处理…' : reset ? '确认重置' : '确认重跑此节点'}
      </Button>}
      {override && <Button size="sm" variant="danger" data-retry-override-submit onClick={() => onSubmit(true)} disabled={disabled || submitting || loading}>
        <AlertTriangle className="size-3" aria-hidden="true" />
        {submitting ? '正在处理…' : '未核验仍重跑'}
      </Button>}
    </div>
  </>;
}

/** 失败节点在画布/详情中的直接重跑入口；非失败节点不渲染任何东西。 */
export function FailedNodeRetryButton({
  runId,
  node,
  onDone,
  disabled,
  openSignal,
  reason,
  cleanupPaths,
}: {
  runId: string;
  node: Pick<WorkflowNode, 'id' | 'status' | 'interruptedAt'>;
  onDone?: () => void;
  disabled?: boolean;
  /** Increment to open the authoritative retry preview from a surrounding action. */
  openSignal?: number;
  reason?: string;
  cleanupPaths?: string[];
}) {
  if (displayNodeStatus(node) !== 'failed') return null;
  return <NodeRetryPreviewButton runId={runId} nodeId={node.id} onDone={onDone} disabled={disabled} openSignal={openSignal} reason={reason} cleanupPaths={cleanupPaths} />;
}

const phaseLabel:Record<NodeRetryReceipt['state'],string>={accepted:'已登记',running:'处理中',succeeded:'节点已完成',failed:'未通过',unknown:'结果待核实'};
/** User wording that means "run this already-failed node again". */
export function isFailedNodeRetryRequest(text: string): boolean {
  // Treat explicit continuation wording as execution recovery too.  These
  // messages must not fall through to the PM amendment parser, which is
  // intentionally unable to mutate an already-dispatched failed node.
  return /(?:重跑|重试|重新(?:运行|执行)|再跑|继续(?:跑|运行|执行|重试)|接着(?:跑|运行|执行)|恢复(?:运行|执行)|再试一次|rerun|retry)/i.test(text);
}

/** Extract relative path candidates from a retry instruction. The server
 * revalidates each candidate before deleting anything. */
export function extractCleanupPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\b[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.{}\[\]-]+)+/g)) found.add(match[0]!);
  return [...found];
}

const receiptLabel = (receipt: NodeRetryReceipt) => receipt.operation === 'reset' && receipt.state === 'succeeded'
  ? '已重置' : phaseLabel[receipt.state];
const inMemoryKeys=new Map<string,{scope:string;id:string}>();
function retryKey(key:string,scope:string){
  let last=inMemoryKeys.get(key);
  try{const raw=localStorage.getItem(key);if(raw)last=JSON.parse(raw);}catch{/* browser storage unavailable */}
  if(last?.scope===scope && typeof last.id==='string')return last.id;
  const next={scope,id:crypto.randomUUID()};
  inMemoryKeys.set(key,next);try{localStorage.setItem(key,JSON.stringify(next));}catch{/* retain in-memory fallback */}
  return next.id;
}
function forgetKey(key:string,id:string){
  if(inMemoryKeys.get(key)?.id===id)inMemoryKeys.delete(key);
  try{if(JSON.parse(localStorage.getItem(key)??'null')?.id===id)localStorage.removeItem(key);}catch{/* optional */}
}

// Reject the entire list before rendering: a misplaced or duplicated receipt
// must never look like evidence about the currently selected task.
export function validReceiptList(value: unknown, runId: string, nodeId: string): value is NodeRetryReceipt[] {
  if (!Array.isArray(value) || value.length > 20) return false;
  const seen = new Set<string>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || row.runId !== runId || row.nodeId !== nodeId ||
        typeof row.requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.requestId) ||
        typeof row.state !== 'string' || !Object.hasOwn(phaseLabel, row.state) ||
        (row.operation !== undefined && row.operation !== 'reset') ||
        typeof row.message !== 'string' || typeof row.createdAt !== 'string' || typeof row.updatedAt !== 'string' ||
        !Number.isFinite(Date.parse(row.createdAt)) || !Number.isFinite(Date.parse(row.updatedAt))) return false;
    const id = row.requestId.toLowerCase();
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function NodeRetryReceiptHistory({runId,nodeId}:{runId:string;nodeId:string}){
  const dialog=useRef<HTMLDialogElement>(null),title=useId(),request=useRef(0);
  const [list,setList]=useState<NodeRetryReceipt[]|null>(null),[error,setError]=useState('');
  useEffect(()=>{request.current++;setList(null);setError('');dialog.current?.close();},[runId,nodeId]);
  async function refresh(){
    const seq=++request.current;setList(null);setError('');
    try {
      const page = await getRetryReceipts(runId, nodeId);
      if (seq !== request.current) return;
      if (!validReceiptList(page?.receipts, runId, nodeId)) {
        setError('回执内容或归属无法核实，请检查节点事件和交付证据。');
        return;
      }
      setList(page.receipts);
    } catch {
      if (seq === request.current) setError('未能读取操作回执，请刷新后重试。');
    }
  }
  return <><Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={()=>{dialog.current?.showModal();void refresh();}}>操作回执</Button>
    <dialog ref={dialog} className="studio-dialog !w-[min(33rem,calc(100%-1.75rem))]" aria-labelledby={title} data-node-retry-receipts>
      <h2 id={title}>操作回执</h2><p className="text-xs text-muted">最近 20 次重置和重跑。刷新只读取记录。</p>
      {error?<p role="alert">{error}</p>:list===null?<p role="status">正在读取…</p>:list.length===0?<p>暂无回执。早期版本的操作不会补记。</p>:
        <ol className="max-h-72 space-y-2 overflow-auto">{list.map(r=><li key={r.requestId} className="rounded-xl bg-subtle p-3 text-xs">
          <strong>{r.operation==='reset'?'重置':'重跑'} · {receiptLabel(r)}</strong> · <time dateTime={r.updatedAt}>{new Date(r.updatedAt).toLocaleString()}</time>
          <p>{r.message}</p><small className="select-all text-muted">请求编号：{r.requestId}</small>
        </li>)}</ol>}
      <div className="studio-actions justify-end"><Button size="sm" variant="secondary" onClick={()=>void refresh()}>刷新回执</Button><Button size="sm" onClick={()=>dialog.current?.close()}>关闭</Button></div>
    </dialog></>;
}

export function NodeRetryPreviewButton({ runId, nodeId, onDone, disabled, reset = false, notify, openSignal, reason, cleanupPaths }: {
  reset?: boolean;
  notify?: (message:string) => void;
  runId: string;
  nodeId: string;
  onDone?: () => void;
  disabled?: boolean;
  openSignal?: number;
  /** The user's retry instruction, retained through preview/confirmation. */
  reason?: string;
  /** Relative path candidates extracted from that instruction. */
  cleanupPaths?: string[];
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
  const posting = useRef(false);
  const openedSignal = useRef<number | undefined>();
  const action = reset ? '重置' : '重跑';

  useEffect(() => () => { revision.current += 1; }, []);

  async function refresh() {
    const request = ++revision.current;
    setPreview(null);
    setLoading(true);
    setError(undefined);
    try {
      const next = await (reset ? fetchNodeResetPreview : fetchNodeRetryPreview)(runId, nodeId);
      if (revision.current === request) {
        const requested = reset ? [] : (cleanupPaths ?? []);
        const merged = [...new Set([...(next.cleanupCandidates ?? []), ...requested])];
        setPreview(merged.length ? {...next, cleanupCandidates: merged} : next);
      }
    } catch (cause) {
      if (revision.current === request) setError(cause instanceof Error ? cause.message : '暂时无法读取'+action+'影响。');
    } finally {
      if (revision.current === request) setLoading(false);
    }
  }

  function open() {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    notify?.('');
    setResultMessage(undefined);
    dialog.showModal();
    void refresh();
  }

  useEffect(() => {
    if (openSignal === undefined || openedSignal.current === openSignal) return;
    openedSignal.current = openSignal;
    open();
  }, [openSignal]);

  function close() {
    if (submitting) return;
    revision.current += 1;
    dialogRef.current?.close();
  }

  async function submit(allowUnverified = false) {
    if (disabled || loading || posting.current || !preview || preview.nodeId !== nodeId) return;
    if (!retrySubmissionAllowed(preview, reset, allowUnverified)) return;
    const override = !preview.allowed && allowUnverified === true;
    posting.current = true;
    setSubmitting(true);
    setError(undefined);
    const storageKey=(reset?'wf:node-reset:':'wf:node-retry:')+JSON.stringify([runId,nodeId]);
    let requestId='';
    try {
      requestId=retryKey(storageKey,JSON.stringify([preview.token,reason?.trim().slice(0,600) ?? null,null,null,...(override?['unverified']:[]),...(preview.cleanupCandidates ?? [])]));
      const {receipt}=await (reset
        ? confirmResetWithReceipt(runId,nodeId,preview.token,requestId)
        : confirmRetryWithReceipt(runId,nodeId,preview.token,requestId,override,preview.cleanupCandidates,reason));
      const message=receiptLabel(receipt)+'：'+receipt.message;
      if(notify)notify(message);else setResultMessage(message);
      if(receipt.state==='succeeded'||receipt.state==='failed')forgetKey(storageKey,requestId);
      dialogRef.current?.close();
      onDone?.();
    } catch (cause) {
      setPreview(null);
      if(!requestId){ setError('无法创建请求编号，本次未提交。'); return; }
      try{
        const {receipt}=await getRetryReceipt(runId,nodeId,requestId);
        if(receipt.state==='succeeded'||receipt.state==='failed')forgetKey(storageKey,requestId);
        const message=receiptLabel(receipt)+'：'+receipt.message+' 本次只查询回执，没有重新提交。';
        setError(message);
        notify?.(message);
      }catch{
        setError('暂时无法确认结果，请先查看节点的「操作回执」。没有自动重试。请求编号：'+requestId+
          (cause instanceof Error?'（'+cause.message+'）':''));
      }
      onDone?.();
    } finally {
      posting.current = false;
      setSubmitting(false);
    }
  }

  return <>
    <Button size="sm" variant={reset?'secondary':'primary'} aria-haspopup="dialog" data-node-retry-trigger={reset?'reset':'retry-failed'} onClick={open} disabled={disabled}>
      {reset?<RotateCcw className="size-3.5" aria-hidden="true" />:<GitBranch className="size-3.5" aria-hidden="true" />}预览{action}
    </Button>
    {resultMessage && <span className="text-xs text-muted" role="status">{resultMessage}</span>}
    <dialog ref={dialogRef} className="studio-dialog !w-[min(35rem,calc(100%-1.75rem))]" data-node-retry-preview={reset?undefined:true} data-node-reset-preview={reset?true:undefined}
      aria-labelledby={headingId} aria-describedby={descId}
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <h2 id={headingId} className="flex items-center gap-2"><GitBranch className="size-4 text-accent" aria-hidden="true" />{action}影响预览</h2>
      <p id={descId} className="!mb-2 text-xs">{reset?'确认后只重置状态，不会自动运行。下次执行需要手动启动。':'确认前不会启动节点。执行时会再次核对范围，避免沿用过期的预览。'}</p>
      {loading && <p role="status" className="!mb-1 text-xs">正在读取影响范围…</p>}
      {error && <p role="alert" className="!mb-1 !text-danger text-xs">{error}</p>}
      {preview && !preview.allowed && <p role="status" className="!mb-1 !text-warning text-xs">{preview.blockReason || '当前状态不能'+action+'。'}</p>}
      {!reset && preview?.interruptedArtifacts && <InterruptedArtifactSummary evidence={preview.interruptedArtifacts} />}
      {!reset && preview?.execution && <RetryExecutionSummary execution={preview.execution} />}
      {preview && <RetryScopeSummary preview={preview} />}
      <RetryPreviewActions
        preview={preview}
        reset={reset}
        disabled={disabled}
        submitting={submitting}
        loading={loading}
        onClose={close}
        onRefresh={() => void refresh()}
        onSubmit={(allowUnverified) => void submit(allowUnverified)}
      />
    </dialog>
  </>;
}
