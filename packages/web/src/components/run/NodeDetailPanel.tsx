import { shortcutModifier } from '../../lib/platform';
import { taskRole } from '../../lib/meeting-team';
import { taskCode } from '../../lib/task-code';
import { NodeControlFacts } from './GraphNodeControl';
import { AgentReply, ReplyScope } from './AgentReply';
import { NodeTimes, TaskBreakdown } from './TaskBreakdown';
import {
  Check,
  ChevronRight,
  Copy,
  GitBranch,
  ScrollText,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { deliveryDeskQuery, nodeWorkbenchLink } from '../../lib/delivery-library';
import { AttemptHistory } from './AttemptHistory';
import { NodeCallLog } from './NodeCallLog';
import { ConditionalMergeNodeRecord } from './TrialReception';
import { deliveryReviewNodes } from './DeliveryReviewDesk';
import {
  decideApproval,
} from '../../lib/api';
import { cn } from '../../lib/cn';
import { lockPanelBackground, panelOwnsKey, restorePanelFocus, trapTabKey } from '../../lib/focus-trap';
import { formatDuration } from '../../lib/format';
import { useIdentity } from '../../lib/identity-store';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type {
  WorkflowNode,
  WorkflowRunDetail,
} from '../../types/workflow';
import { AgentChip } from '../agents/AgentChip';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { ReadableReply } from '../ui/ReadableReply';
import { NodeDispatchCard } from './NodeDispatchCard';
import { ReviewReworkReceipt } from './ReviewReworkReceipt';
import { NodeHandoffCard } from './NodeHandoffCard';
import { NodeArtifactEvidence } from './NodeArtifactEvidence';
import { observedActivity, runtimeHint } from './observed-activity';

import { NodeTimeline } from './NodeTimeline';
import { NodeSubDAG } from './NodeSubDAG';
import { FailedNodeRetryButton, NodeRetryReceiptHistory } from './NodeRetryPreview';
/**
 * 节点详情大面板。
 *
 * 为什么不再放右栏：一个节点的事件动辄四五十条、正文还是整段 markdown，
 * 320px 宽的一列只能把它们压成一条条两行高的碎片——读的人要不停上下滚，
 * 还看不清 diff。详情是「一个节点的全部经过」，它需要自己的画布，不再和
 * 拓扑图抢宽度；右栏则退回它真正擅长的事：运行级概览。
 *
 * 三个刻意的实现决定：
 * - 用 createPortal 挂到 body。面板由页面深处的按钮触发，父级链上到处是
 *   `overflow-hidden`（画布、右栏、页面根容器），留在原地一定会被裁掉。
 * - 尺寸固定成 min(880px, 92vw) × min(80vh, 720px)：够宽到 diff 不用横向
 *   滚，又不至于铺满屏幕失去「这是浮层、下面是运行现场」的层次。
 * - 挂载即锁定 body 滚动、把焦点收进面板、卸载时还给触发元素。浮层打开还
 *   能滚动背后页面，是最容易被误操作的一种破绽。
 */

const nodeSections = [['overview','任务概览'], ['execution','执行记录'], ['delivery','交付证据']] as const;
type NodeSection = typeof nodeSections[number][0];

export interface NodeDetailPanelProps {
  run: WorkflowRunDetail;
  /** 空值即关闭：不额外维护 open 布尔值，避免「有节点但没打开」的中间态 */
  node: WorkflowNode | null;
  initialSection?: 'overview' | 'delivery';
  onClose: () => void;
  restoreFocusFallback?: () => HTMLElement | null;
  /** 点上游依赖时原地换成那个节点，不叠第二层浮层 */
  onSelectNode: (nodeId: string) => void;
  /**
   * 这个运行的事实变了（审批落盘、节点被单跑/停止/重置）。
   *
   * 显式的刷新回调而不是让面板自己再取一份：状态全部由后端派生，
   * 前端自己猜结果迟早会与事实分叉。
   */
  onDiscuss?: (nodeId: string) => void;
  onRunChanged?: () => void;
}

export function NodeDetailPanel({
  initialSection = 'overview',
  run,
  node,
  onClose,
  restoreFocusFallback,
  onSelectNode,
  onDiscuss,
  onRunChanged,
}: NodeDetailPanelProps) {
  if (!node) {
    return null;
  }
  // createPortal 在渲染期调用，副作用（锁滚动、抢焦点）全部落在面板自身，
  // 这样它们天然与「打开」同生命周期，不必手写 open 判断。
  return createPortal(
    <ReplyScope run={run}><PanelSurface
      initialSection={initialSection}
      run={run}
      node={node}
      onClose={onClose}
      restoreFocusFallback={restoreFocusFallback}
      onSelectNode={onSelectNode}
      onDiscuss={onDiscuss}
      onRunChanged={onRunChanged}
    /></ReplyScope>,
    document.body,
  );
}

function PanelSurface({
  initialSection,
  run,
  node,
  onClose,
  restoreFocusFallback,
  onSelectNode,
  onDiscuss,
  onRunChanged,
}: {
  initialSection: 'overview' | 'delivery';
  run: WorkflowRunDetail;
  node: WorkflowNode;
  onClose: () => void;
  restoreFocusFallback?: () => HTMLElement | null;
  onSelectNode: (nodeId: string) => void;
  onDiscuss?: (nodeId: string) => void;
  onRunChanged?: () => void;
}) {
  const [params] = useSearchParams();
  const [approvalNotice,setApprovalNotice] = useState<{nodeId:string;message:string}>();
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const scope = JSON.stringify([run.id,node.id]);
  const [section, setSection] = useState<{scope:string; key: NodeSection}>();
  const activeSection = section?.scope === scope ? section.key : initialSection;
  const workbench = activeSection === 'delivery' && !params.getAll('demo').includes('1') ? nodeWorkbenchLink(run, node) : undefined;
  // 入场淡入用：首帧透明、下一帧补上，靠 CSS transition 完成，不起动画库
  const [entered, setEntered] = useState(false);

  // onClose 每次渲染都是新函数。挂进 document 的监听通过 ref 取最新的那个，
  // 否则父组件一重渲染就要解绑重建一次键盘监听。
  const closeRef = useRef(onClose);
  const fallbackRef = useRef(restoreFocusFallback);
  const explicitlyDismissed = useRef(false);
  useEffect(() => {
    closeRef.current = onClose;
    fallbackRef.current = restoreFocusFallback;
  }, [onClose, restoreFocusFallback]);
  function dismiss() {
    explicitlyDismissed.current = true;
    closeRef.current();
  }

  useEffect(() => {
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const panel = panelRef.current;
    const unlock = lockPanelBackground(panel);

    const onKeyDown = (event: KeyboardEvent) => {
      if (!panelOwnsKey(event, panelRef.current)) return;
      if (event.key === 'Escape') {
        // 面板里可能还有正在输入的审批理由，Esc 只负责关面板，不往上冒
        event.stopPropagation();
        dismiss();
        return;
      }
      // Tab 环与编排器大面板共用一份实现（见 lib/focus-trap）
      trapTabKey(event, panelRef.current);
    };

    document.addEventListener('keydown', onKeyDown);

    // Announce the title immediately, even when the desktop window cannot paint yet.
    panel?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => setEntered(true));

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      unlock();
      setEntered(false);
      restorePanelFocus(trigger, panel);
      const active = document.activeElement;
      // URL entry has no opener; return to its run view only on a user dismissal.
      if (explicitlyDismissed.current &&
        (!active?.isConnected || active === document.body || active === document.documentElement || panel?.contains(active))) {
        restorePanelFocus(fallbackRef.current?.() ?? null, panel);
      }
    };
  }, []);

  const typeMeta = nodeTypeMeta[node.type];
  const queueWait = run.dispatchQueue?.waiting.find(item => item.id === node.id);
  const statusMeta = nodeStatusMeta[displayNodeStatus(node)];
  const TypeIcon = typeMeta.icon;

  const dependencies = node.dependsOn.map((id) => ({
    id,
    title: run.nodes.find((item) => item.id === id)?.title ?? id,
  }));

  // 执行输出走内存过滤而不是 /nodes/:nodeId/events：同一批视图已经在
  // run.events 里了，SSE 刷新运行详情时这里自动跟着变，还省掉每个节点
  // 一次往返。那个接口留给外部调用和将来的分页。
  const nodeEvents = useMemo(
    () => run.events.filter((event) => event.nodeId === node.id),
    [run.events, node.id],
  );
  const runtime = useMemo(() => observedActivity(node, nodeEvents), [node, nodeEvents]);
  const request=run.pendingApprovals?.find(a=>a.nodeId===node.id&&a.reworkOnly);
  const candidate=run.reviewReceipts?.[node.id];
  const receipt=(!request||candidate?.approvalId===request.id)?candidate:undefined;
  const ownerChoice=run.ownerReviewChoices?.[node.id];
  const showReceipt=!ownerChoice&&(!!request||!!receipt);

  return (
    <div className="run-modal-layer fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5">
      {/* 遮罩自己吞掉点击：浮层外的每一寸都是「关掉」，不是「点到背后的东西」 */}
      <div
        aria-hidden="true"
        onClick={dismiss}
        className={cn(
          'absolute inset-0 bg-ink/25 transition-opacity duration-150 motion-reduce:transition-none',
          entered ? 'opacity-100' : 'opacity-0',
        )}
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: 'min(880px, 92vw)',
          height: 'min(92dvh, 780px, 100%)',
          // 只有这一层抬升：其余面板一律靠边框分层，浮层需要一点影子把
          // 「盖在上面」这件事说清楚
          boxShadow: '0 24px 64px -32px rgba(31, 35, 40, 0.45)',
        }}
        className={cn(
          'relative flex flex-col overflow-hidden [@media(max-height:600px)]:overflow-y-auto rounded-2xl border border-line bg-surface outline-none transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none motion-reduce:transform-none',
          entered ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
        )}
      >
        <header className="min-w-0 shrink-0 border-b border-line px-4 pb-3 pt-3 sm:px-5 sm:pt-4"
          onKeyDown={event => {
            // The graph's space-to-pan shortcut must not cancel native button/summary activation.
            if (event.key === ' ' && !event.ctrlKey && !event.metaKey && !event.altKey) event.stopPropagation();
          }}>
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'grid h-7 w-7 shrink-0 place-items-center rounded-md',
                typeMeta.tile,
              )}
            >
              <TypeIcon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.8} />
            </span>
            <span className="shrink-0 whitespace-nowrap text-[11px] text-muted">{typeMeta.label}节点</span>
            <Badge tone={statusMeta.tone} className="shrink-0 whitespace-nowrap" dot>
              {node.ownerReviewLabel??runtimeHint(runtime)?.badge??statusMeta.label}
            </Badge>
            <button
              type="button"
              aria-label="关闭节点详情"
              title="关闭（Esc）"
              onClick={dismiss}
              className="ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-md text-passive transition-colors hover:bg-subtle hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              <X className="h-4 w-4" strokeWidth={1.8} />
            </button>
          </div>
          <h2
            id={titleId}
            title={node.title}
            className="mt-1.5 line-clamp-2 text-[17px] font-medium leading-6 text-ink [overflow-wrap:anywhere]"
          >
            {node.title}
          </h2>
          {node.failureReason && <NodeFailureDetail key={scope} reason={node.failureReason} />}
        </header>

        <nav aria-label="节点详情分区" className="flex shrink-0 flex-wrap gap-1 border-b border-line bg-subtle/40 px-5 py-1.5">
          {nodeSections.map(([key,label]) => <button key={key} type="button" aria-pressed={activeSection===key}
            onClick={() => {
              if (key !== activeSection) {
                setSection({scope,key});
                if (bodyRef.current) bodyRef.current.scrollTop = 0;
              }
            }}
            className={cn('rounded-md px-2.5 py-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
              activeSection===key ? 'bg-surface font-semibold text-accent ring-1 ring-line' : 'text-muted hover:bg-surface hover:text-ink')}>
            {label}
          </button>)}
          <CopyTaskCode key={scope + activeSection} runId={run.id} nodeId={node.id} section={activeSection} />
        </nav>
        {/* A short, zoomed window scrolls the whole panel rather than letting its pinned controls consume the reading area. */}
        <div ref={bodyRef} className="flex-1 overflow-y-auto workspace-scroll min-h-0 [@media(max-height:600px)]:flex-none [@media(max-height:600px)]:overflow-visible">
          {showReceipt&&activeSection!=='delivery'&&<div className="px-5 pt-3"><ReviewReworkReceipt key={scope+':'+(request?.id??receipt?.callId??'')} run={run} nodeId={node.id} receipt={receipt} onNode={onSelectNode}/></div>}
          <section aria-label="任务概览" hidden={activeSection !== 'overview'}>
            <div className="px-5 pt-3 space-y-2"><NodeControlFacts node={node}/></div>
          <div className="px-5 pt-3 pb-2 space-y-3">
            {queueWait && <div className="rounded-xl border border-line bg-subtle px-3 py-2 text-xs text-muted [overflow-wrap:anywhere]">
              {queueWait.reason === 'write' ? <>
                写入范围重叠 · {queueWait.scope || '全项目'}，需要与
                <button type="button" className="mx-1 font-medium text-accent underline"
                  onClick={() => onSelectNode(queueWait.blocker)}>{run.nodes.find(n => n.id === queueWait.blocker)?.title ?? queueWait.blocker}</button>
                错开执行。
              </> : queueWait.reason === 'capacity' ? '并行名额已分配，等待空位。' : '等待当前执行结束，再进入下一批。'}
            </div>}
            {!queueWait && node.waitingOnWrite && <div className="rounded-xl border border-line bg-subtle px-3 py-2 text-xs text-muted">
              等待写入范围释放：<button type="button" className="font-medium text-accent underline"
                onClick={() => onSelectNode(node.waitingOnWrite!.nodeId)}>{node.waitingOnWrite.title}</button>
            </div>}
            {node.pendingPublication && <div className="rounded-xl border border-line bg-subtle px-3 py-2 text-xs text-ink">
              已发布 <code>{node.pendingPublication.slice(0,8)}</code> · 尚未完成交付验收。
              {node.interruptedAt && '继续时先核对工作区和输入，匹配后直接恢复交付，无需重复调用模型。'}
            </div>}
            <NodeDispatchCard node={node} />

            <NodeHandoffCard node={node} dependencies={dependencies} onSelectNode={onSelectNode} />
            <details className="rounded-lg border border-line bg-subtle/25 px-2.5 py-1.5">
              <summary className="cursor-pointer text-xs font-medium text-ink">任务要求与产物</summary>
              <div className="mt-1 pr-2" role="region" aria-label="节点任务说明" tabIndex={0}>
                <ReadableReply text={node.description} previewAt={Infinity} />
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted">
                  <AgentChip agentId={node.agentId} label={node.agent} textClassName="text-ink" iconClassName="h-3.5 w-3.5" />
                  <MetaItem label="耗时" value={formatDuration(node.durationMs)} />
                  <MetaItem label="尝试" value={`${node.attempts} 次`} />
                  <MetaItem label="上游依赖" value={`${node.dependsOn.length} 个`} />
                  <MetaItem label="文件" value={`${node.files.length} 个`} />
                </div>
                <div className="mt-2"><NodeTimes node={node} /></div>
                {(node.publishedCommit || node.verifiedInputs?.length) ? (
                  <details className="mt-2 rounded-lg border border-line bg-subtle/25 px-2.5 py-1.5">
                    <summary className="cursor-pointer text-xs font-semibold text-ink">交付版本凭据</summary>
                    {node.publishedCommit ? (
                      <p className="mt-2 text-xs text-muted">本节点发布：<code className="break-all">{node.publishedCommit}</code></p>
                    ) : null}
                    {node.verifiedInputs?.length ? (
                      <ul className="mt-2 space-y-1 text-xs text-muted">
                        {node.verifiedInputs.map(({ nodeId, commit }) => (
                          <li key={nodeId}>
                            <button type="button" className="mr-2 text-accent underline" onClick={() => onSelectNode(nodeId)}>
                              {run.nodes.find((item) => item.id === nodeId)?.title ?? nodeId}
                            </button>
                            <code title={commit}>{commit.slice(0, 12)}</code>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </details>
                ) : null}
                {(node.delivery || node.recovery || node.deliverables?.length || node.acceptance?.length) && (
                  <details className="mt-2 rounded-lg border border-line bg-subtle/25 px-2.5 py-1.5">
                    <summary className="cursor-pointer text-xs font-semibold text-ink">产物与验收</summary>
                    <div className="mt-2">
                      <TaskBreakdown task={node} runId={run.id} description={false}
                        dependencies={new Map(dependencies.map((item) => [item.id, item.title]))} onSelectNode={onSelectNode} />
                    </div>
                  </details>
                )}
                {dependencies.length > 0 ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {dependencies.map((dependency) => (
                      <button
                        key={dependency.id}
                        type="button"
                        onClick={() => onSelectNode(dependency.id)}
                        className="inline-flex max-w-[240px] items-center gap-1 rounded border border-line bg-subtle/40 px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:border-line-strong hover:text-ink"
                      >
                        <GitBranch className="h-2.5 w-2.5 shrink-0 text-passive" strokeWidth={1.8} />
                        <span className="truncate">{dependency.title}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </details>

            <TaskDiscussion key={scope} run={run} node={node} />
            <NodeSubDAG node={node} run={run} onSelectNode={onSelectNode} />
          </div>
          </section>

          {activeSection === 'delivery' && <section aria-label="交付证据" className="space-y-3 px-5 py-3">
            <div className="rounded-xl border border-line bg-subtle/35 px-3 py-2 text-xs text-muted">
              <p>版本差异说明改了什么；规则校验、实际行为复验和人工审批是不同的记录。</p>
              {workbench && <Link to={workbench} className="mt-1 mr-3 inline-block text-accent underline">查看任务源码</Link>}
              {deliveryReviewNodes(run).some(item=>item.id===node.id) &&
                <Link to={'/runs/' + encodeURIComponent(run.id) + deliveryDeskQuery(params, node.id)}
                  className="mt-1 inline-block text-accent underline">前往交付验收台查看复验与审查</Link>}
            </div>
            <NodeArtifactEvidence node={node} gate={run.artifactGate} expectation={run.artifactExpectation} />
            <AttemptHistory key={scope} runId={run.id} nodeId={node.id}
              revision={JSON.stringify([node.attempts,node.status,node.finishedAt,node.publishedCommit])} historyOnly />
          </section>}
          {activeSection === 'execution' && <section aria-label="执行记录" className="space-y-3 px-5 py-3">
            <NodeRetryReceiptHistory key={scope} runId={run.id} nodeId={node.id} />
            {node.conditionalDisposition==='merged'?<ConditionalMergeNodeRecord runId={run.id}/>:<NodeCallLog key={scope} runId={run.id} nodeId={node.id}
              revision={JSON.stringify([node.attempts,node.status,node.startedAt,node.finishedAt])}/>}
            {nodeEvents.some((e) => e.type === 'review' || e.type === 'approval' || (!e.kind && e.message.includes('被退回重做'))) && <section className="rounded-lg border border-line p-3 text-xs">
              <h3 className="font-semibold">审查、审批与返工记录</h3>
              {nodeEvents.filter((e) => e.type === 'review' || e.type === 'approval' || (!e.kind && e.message.includes('被退回重做'))).slice(-6).map((e) =>
                <p key={e.id} className="mt-1 whitespace-pre-wrap">{new Date(e.at).toLocaleTimeString()} · {e.message}</p>)}
            </section>}

            <section className="flex flex-col">
              <div className="flex shrink-0 items-center gap-2 px-1 text-xs font-medium text-ink mb-2">
                <ScrollText className="size-4 text-accent" />
                节点记录
                <span className="text-muted">{nodeEvents.length} 条事件</span>
              </div>
              <NodeTimeline key={node.id} runId={run.id} node={node} events={nodeEvents} variant="roomy" />
            </section>
          </section>}
        </div>

        {approvalNotice?.nodeId===node.id && <p role="alert" className="border-t border-line px-5 py-2 text-xs text-warning">{approvalNotice.message}</p>}
          {ownerChoice?<footer className="shrink-0 border-t border-line px-5 py-3 text-xs">{ownerChoice.outcome==='waive'?'已条件跳过，原审查记录保留。':'编排器已回执，等待你的决定。'} {onDiscuss&&<Button variant="link" size="sm" onClick={()=>onDiscuss(node.id)}>到 PM 对话查看</Button>}</footer>:node.status === 'waiting_approval' ? (
          <footer className="max-h-[44dvh] shrink-0 overflow-y-auto border-t border-line bg-surface z-10">
            <ApprovalActions key={run.id+':'+node.id} run={run} node={node} approval={run.pendingApprovals?.find(a=>a.nodeId===node.id)}
                notify={message=>setApprovalNotice(message?{nodeId:node.id,message}:undefined)} onDone={onRunChanged} />
          </footer>
        ) : null}

        {displayNodeStatus(node) === 'failed' && run.status !== 'completed' ? <footer className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-5 py-3" data-node-failed-retry>
          <p className="text-xs text-danger">该节点已失败，请先预览并确认范围，再次执行。</p>
          <FailedNodeRetryButton runId={run.id} node={node} onDone={onRunChanged} />
        </footer> : null}

        {run.status !== 'completed' && onDiscuss && <footer className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-5 py-3">
          <p className="text-xs text-muted">节点只读。编排器核对你的想法后，决定如何调整。</p>
          <Button data-discuss-with-pm="" size="sm" onClick={() => onDiscuss(node.id)}>向编排器汇报想法</Button>
        </footer>}
        
      </div>
    </div>
  );
}

/** 头部的一格元信息：标签灰、数值实，中间用间隔点连起来而不是画分割线。 */
function MetaItem({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex items-center gap-1">
      <span aria-hidden="true" className="text-passive">
        ·
      </span>
      <span>{label}</span>
      <span className="tabular-nums text-ink">{value}</span>
    </span>
  );
}

function TaskDiscussion({ run, node }: {
  run: WorkflowRunDetail; node: WorkflowNode;
}) {
  const role = taskRole(run.meetingTeam, node);
  const messages = (run.nodeConversations[node.id] ?? []).filter(m => m.role === "user" || m.role === "agent");
  if (!messages.length && !role) return null;
  return <section aria-label="任务协作记录" className="space-y-2 rounded-lg border border-line p-3 text-xs">
    {role && <p className="text-muted" data-meeting-role-id={node.meetingRoleId}>{role} · {node.modelSlot ?? node.agent}</p>}
    {messages.length > 0 && <details><summary className="cursor-pointer">历史留言 · 只读（{messages.length}）</summary>
      {messages.map(m => <div className="mt-2" key={m.id}><b>{m.role === "user" ? "你" : "节点回复"}：</b>
        {m.role === "user" ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p> : <AgentReply text={m.text} />}
      </div>)}
    </details>}
  </section>;
}

/** 审批人。身份来自 zustand + localStorage，不再写死某个小组名。 */
function ApprovalActions({
  run, node, approval, notify, onDone,
}: {
  run: WorkflowRunDetail;
  node: WorkflowNode;
  approval?: NonNullable<WorkflowRunDetail['pendingApprovals']>[number];
  notify: (message:string)=>void;
  onDone?: () => void;
}) {
  const runId=run.id;
  const [shown, setShown] = useState(approval);
  const [expired, setExpired] = useState(false);
  const [advanced,setAdvanced]=useState(false);
  const compact=!!shown?.reworkOnly&&!!run.supervisorEnabled;
  const showFields=!compact||advanced;
  const locked = !shown || shown.id !== approval?.id || expired;
  const actor = useIdentity((state) => state.actor);
  const setActor = useIdentity((state) => state.setActor);
  const [reason, setReason] = useState('');
  const [handoffTo, setHandoffTo] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | 'handoff' | 'review_rework' | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  async function submit(decision: 'approve' | 'reject' | 'handoff' | 'review_rework') {
    if (locked || !shown || busy || decision==='approve'&&shown.reworkOnly) return;
    if (decision === 'reject' && !reason.trim()) return;
    setBusy(decision);
    setError(null);
    const result = await decideApproval(runId, node.id, {
      expectedApprovalId: shown.id, decision,
      actor,
      reason: reason.trim() || undefined,
      handoffTo: decision === 'handoff' ? handoffTo.trim() : undefined,
    });
    setBusy(null);
    if (!result.ok) {
      // 后端没接上时不谎报成功
      if(result.stale){setExpired(true);notify(result.message);onDone?.();}
      else {setError(result.message);onDone?.();}
      return;
    }
    notify('');
    setReason('');
    setHandoffTo('');
    onDone?.();
  }

  return (
    <div className="px-5 py-3">
      <div data-approval-request={shown?.id ?? ''} className="rounded-lg border border-warning/20 bg-warning-soft/70 p-3">
        {locked && <p role="status" className="mb-2 text-xs text-warning">审批单已变化或暂不可用，不能提交旧决定。
          {approval && approval.id!==shown?.id && <Button size="sm" variant="secondary" onClick={()=>{setShown(approval);setExpired(false);setAdvanced(false);setReason('');setHandoffTo('');setError(null);notify('');}}>查看新审批单</Button>}
        </p>}
        {shown && <div className="mb-2 break-words text-xs text-muted">本轮请求：{new Date(shown.requestedAt).toLocaleString()} · <code title={shown.id}>{shown.id.slice(-8)}</code>
          {shown.handedOffTo && <> · 转交给 {shown.handedOffTo}</>}
          {!!shown.verifiedInputs?.length && <details className="mt-1"><summary className="cursor-pointer">已核对 {shown.verifiedInputs.length} 项输入版本</summary>
            <ul className="mt-1 max-h-24 overflow-y-auto pl-3 text-[11px]">{shown.verifiedInputs.map(input=><li key={input.nodeId}>{run.nodes.find(n=>n.id===input.nodeId)?.title??input.nodeId} · <code title={input.commit}>{input.commit.slice(0,8)}</code></li>)}</ul>
          </details>}
        </div>}
        <div className="flex items-center gap-2 text-[11px] font-medium text-warning">
          <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.8} />
          {shown?.reworkOnly?'需要重新审查；不能批准跳过':'等待人工审批'}
        </div>
        {!shown?.reworkOnly&&<p className="mt-1.5 text-[10px] leading-4 text-muted">批准后推进下游。驳回后由编排器安排修正。转交仅用于更换人工审批人。</p>}

        {/* 面板够宽，审批人和理由并排放，省一行高度留给时间线 */}
        {showFields&&<><div className="mt-2.5 flex flex-wrap items-start gap-2">
          <label className="block w-32 max-w-full shrink-0 text-[10px] text-passive">
            审批人
            <input
              value={actor}
              onChange={(event) => setActor(event.target.value)}
              aria-label="审批人"
              className="mt-1 h-7 w-full rounded-md border border-line bg-surface px-2 text-[11px] text-ink placeholder:text-passive transition-colors focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </label>
          <label className="block min-w-0 flex-1 text-[10px] text-passive">
            理由（驳回时必填）
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="例如：接口契约没对齐，退回重做"
              aria-label="审批理由"
              className="mt-1 h-7 w-full rounded-md border border-line bg-surface px-2 text-[11px] text-ink placeholder:text-passive transition-colors focus:border-line-strong focus:outline-none focus:ring-2 focus:ring-accent/20"
            />
          </label>
        </div>

        <label className="mt-2.5 block w-[200px] text-[10px] text-passive">
          转交给人工审批人
          <input
            value={handoffTo}
            onChange={(event) => setHandoffTo(event.target.value)}
            className="mt-1 h-7 w-full rounded-md border border-line bg-surface px-2 text-[11px] text-ink"
          />
        </label></>}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {shown?.reworkOnly && run.supervisorEnabled ?
            <Button size="sm" disabled={locked || busy !== null} onClick={()=>void submit('review_rework')}>
              {busy==='review_rework'?'正在核对…':'请编排器核对'}
            </Button> : <Button
            size="sm"
            onClick={() => void submit('approve')}
            disabled={locked || busy !== null || !!shown?.reworkOnly}
          >
            {busy === 'approve' ? '提交中' : '批准'}
          </Button>}
          {compact&&<Button size="sm" variant="ghost" aria-expanded={advanced} onClick={()=>setAdvanced(x=>!x)}>{advanced?'收起人工操作':'人工操作'}</Button>}
          {showFields&&<><Button
            size="sm"
            variant="secondary"
            onClick={() => void submit('reject')}
            disabled={locked || busy !== null || !reason.trim()}
          >
            驳回
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void submit('handoff')}
            disabled={locked || busy !== null || !handoffTo.trim()}
          >
            转交
          </Button></>}
        </div>

        {error ? (
          <p className="mt-2 text-[10px] leading-4 text-danger">{error}</p>
        ) : null}
      </div>
    </div>
  );
}

/** Keep the recorded failure intact in the disclosure and on the clipboard. */
function NodeFailureDetail({ reason }: { reason: string }) {
  const full = useRef<HTMLParagraphElement>(null);
  const [result, setResult] = useState<{ reason: string; mode: 'copied' | 'manual' }>();
  const mode = result?.reason === reason ? result.mode : undefined;
  const summary = reason.trim().match(/^[^。\r\n]+。?/u)?.[0] || reason;
  async function copy() {
    try {
      await navigator.clipboard.writeText(reason);
      setResult({ reason, mode: 'copied' });
    } catch {
      // If clipboard access is unavailable, keep the full original selectable.
      if (full.current) {
        full.current.focus({ preventScroll: true });
        const range = document.createRange();
        range.selectNodeContents(full.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setResult({ reason, mode: 'manual' });
    }
  }
  return <details className="group mt-1.5 min-w-0">
    <summary className="flex min-h-6 min-w-0 cursor-pointer list-none items-center gap-1 rounded text-xs text-danger hover:underline focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 group-open:rotate-90" />
      <span className="min-w-0 truncate group-open:hidden"><span className="sr-only">失败原因：</span>{summary}</span>
      <span className="hidden group-open:inline">失败原因</span>
    </summary>
    <div className="mt-1 flex min-w-0 items-start gap-1.5 rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs">
      <p ref={full} tabIndex={0} aria-label="完整失败原因"
        className="max-h-[min(22dvh,9rem)] min-w-0 flex-1 select-text overflow-y-auto whitespace-pre-wrap rounded leading-5 text-ink [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-accent">{reason}</p>
      <button type="button" aria-label="复制完整失败原因" title="复制完整失败原因" onClick={copy}
        className="grid size-7 shrink-0 place-items-center rounded text-muted hover:bg-surface hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
        {mode === 'copied' ? <Check aria-hidden="true" className="size-3.5 text-success" /> : <Copy aria-hidden="true" className="size-3.5" />}
      </button>
    </div>
    <span role="status" className={mode === 'manual' ? 'text-[11px] text-muted' : 'sr-only'}>
      {mode === 'copied' ? '已复制' : mode === 'manual' ? '请手动复制原文' : ''}
    </span>
  </details>;
}

function CopyTaskCode({ runId, nodeId, section }: { runId: string; nodeId: string; section: NodeSection }) {
  const [state, setState] = useState<'ready' | 'copied' | 'manual'>('ready');
  const code = taskCode(runId, nodeId, section === 'delivery' ? 'delivery' : 'overview');
  if (!code) return null;
  const label = section === 'delivery' ? '当前交付证据' : '任务概览';
  return <>
    <button type="button" data-copy-task-code className="ml-auto rounded-md px-2 py-1.5 text-xs text-accent hover:bg-surface"
      title={'在本机用 ' + shortcutModifier + '+K 打开' + label + '，不固定历史版本'}
      onClick={async () => {
        try { await navigator.clipboard.writeText(code); setState('copied'); }
        catch { setState('manual'); }
      }}>
      {section === 'execution' ? '复制概览定位码' : '复制定位码'}
    </button>
    {state !== 'ready' && <div role="status" className="w-full px-2 py-1 text-xs text-muted">
      {state === 'copied' ? '已复制' : '请手动复制下方定位码'} · 本机 {shortcutModifier}+K 粘贴，打开{label}，不固定版本
      {state === 'manual' && <input readOnly aria-label="任务定位码" className="mt-1 w-full rounded border border-line p-1"
        value={code} onFocus={event => event.currentTarget.select()} />}
    </div>}
  </>;
}
