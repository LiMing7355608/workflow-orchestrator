import { shortcutModifier } from '../../lib/platform';
import { taskRole } from '../../lib/meeting-team';
import { taskCode } from '../../lib/task-code';
import { GraphNodeControl, ImpactList, NodeControlFacts, useControlPreview } from './GraphNodeControl';
import { reachable } from './canvas-draft';
import { AgentReply, ReplyScope } from './AgentReply';
import { NodeTimes, TaskBreakdown } from './TaskBreakdown';
import {
  GitBranch,
  Loader2,
  Play,
  ScrollText,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router-dom';
import { deliveryDeskQuery, nodeWorkbenchLink } from '../../lib/delivery-library';
import { AttemptHistory } from './AttemptHistory';
import { NodeCallLog } from './NodeCallLog';
import { deliveryReviewNodes } from './DeliveryReviewDesk';
import {
  decideApproval,
  runNode,
  stopNode,
} from '../../lib/api';
import { cn } from '../../lib/cn';
import { lockPanelBackground, panelOwnsKey, restorePanelFocus, trapTabKey } from '../../lib/focus-trap';
import { formatDuration } from '../../lib/format';
import { useIdentity } from '../../lib/identity-store';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type {
  NodeStatus,
  WorkflowNode,
  WorkflowRunDetail,
} from '../../types/workflow';
import { AgentChip } from '../agents/AgentChip';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { ReadableReply } from '../ui/ReadableReply';
import { NodeDispatchCard } from './NodeDispatchCard';
import { NodeHandoffCard } from './NodeHandoffCard';
import { NodeArtifactEvidence } from './NodeArtifactEvidence';
import { observedActivity, runtimeHint } from './observed-activity';

import { NodeTimeline } from './NodeTimeline';
import { NodeSubDAG } from './NodeSubDAG';
import { NodeRetryPreviewButton, NodeRetryReceiptHistory } from './NodeRetryPreview';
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
  const [controlIntent,setControlIntent]=useState<{id:string;action:"reset_node"|"retry_node";seq:number}>();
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
          'relative flex flex-col overflow-hidden rounded-2xl border border-line bg-surface outline-none transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none motion-reduce:transform-none',
          entered ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
        )}
      >
        <header className="shrink-0 border-b border-line px-5 pb-3 pt-4">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'grid h-7 w-7 shrink-0 place-items-center rounded-md',
                typeMeta.tile,
              )}
            >
              <TypeIcon className="h-3.5 w-3.5" strokeWidth={1.8} />
            </span>
            <span className="text-[11px] text-muted">{typeMeta.label}节点</span>
            <Badge tone={statusMeta.tone} dot>
              {runtimeHint(runtime)?.badge ?? statusMeta.label}
            </Badge>
            {node.failureReason ? (
              <span title={node.failureReason} className="min-w-0 truncate text-[11px] text-danger">
                {node.failureReason}
              </span>
            ) : null}
            <button
              type="button"
              aria-label="关闭节点详情"
              title="关闭（Esc）"
              onClick={dismiss}
              className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-md text-passive transition-colors hover:bg-subtle hover:text-ink"
            >
              <X className="h-4 w-4" strokeWidth={1.8} />
            </button>
          </div>
          <h2
            id={titleId}
            className="mt-1.5 line-clamp-2 text-[17px] font-medium leading-6 text-ink [overflow-wrap:anywhere]"
          >
            {node.title}
          </h2>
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
        <div ref={bodyRef} className="flex-1 overflow-y-auto workspace-scroll min-h-0">
          <section aria-label="任务概览" hidden={activeSection !== 'overview'}>
            <div className="px-5 pt-3 space-y-2"><NodeControlFacts node={node}/>{!run.supervisorEnabled && <GraphNodeControl key={node.id+String(controlIntent?.seq)} expanded={controlIntent?.id===node.id} initialAction={controlIntent?.id===node.id?controlIntent.action:undefined} run={run} node={node} onChanged={onRunChanged}/>}</div>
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

            {!run.supervisorEnabled && <TaskDiscussion key={scope} run={run} node={node} onDiscuss={onDiscuss} />}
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
            <NodeCallLog key={scope} runId={run.id} nodeId={node.id}
              revision={JSON.stringify([node.attempts,node.status,node.startedAt,node.finishedAt])}/>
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
          {node.status === 'waiting_approval' ? (
          <footer className="shrink-0 border-t border-line bg-surface z-10">
            <ApprovalActions key={run.id+':'+node.id} run={run} node={node} approval={run.pendingApprovals?.find(a=>a.nodeId===node.id)}
                notify={message=>setApprovalNotice(message?{nodeId:node.id,message}:undefined)} onDone={onRunChanged} />
          </footer>
        ) : null}

        <footer className="shrink-0 border-t border-line bg-surface z-10 px-5 py-2">
          {run.supervisorEnabled && onDiscuss && <Button data-discuss-with-pm="" size="sm" variant="secondary" onClick={() => onDiscuss(node.id)}>与 PM 讨论此任务</Button>}
          {(!run.supervisorEnabled || displayNodeStatus(node)==='running') && <NodeActions key={node.id} runId={run.id} nodeId={node.id} status={displayNodeStatus(node)} onScoped={run.graphVersion===undefined?undefined:action=>{setSection({scope,key:'overview'});setControlIntent(v=>({id:node.id,action,seq:(v?.seq??0)+1}));bodyRef.current?.scrollTo({top:0});}} onDone={onRunChanged} />}
        </footer>
        

        {/* 节点级动作常驻在审批区之下：审批是此刻唯一阻塞运行的那件事，
            视觉上先给它；这一行是通用控制，安静一点正好。 */}
        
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

function TaskDiscussion({ run, node, onDiscuss }: {
  run: WorkflowRunDetail; node: WorkflowNode; onDiscuss?: (id: string) => void;
}) {
  const role = taskRole(run.meetingTeam, node);
  const messages = (run.nodeConversations[node.id] ?? []).filter(m => m.role === "user" || m.role === "agent");
  return <section aria-label="任务协作" className="space-y-2 rounded-lg border border-line p-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-muted">{role && <strong className="mr-2 text-ink" data-meeting-role-id={node.meetingRoleId}>{role} · {node.modelSlot ?? node.agent}</strong>}任务调整统一交给 PM。</p>
      {onDiscuss && <Button data-discuss-with-pm="" size="sm" variant="secondary" onClick={() => onDiscuss(node.id)}>与 PM 讨论此任务</Button>}
    </div>
    {messages.length > 0 && <details><summary className="cursor-pointer">历史留言 · 只读（{messages.length}）</summary>
      {messages.map(m => <div className="mt-2" key={m.id}><b>{m.role === "user" ? "你" : "节点回复"}：</b>
        {m.role === "user" ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p> : <AgentReply text={m.text} />}
      </div>)}
    </details>}
  </section>;
}

type NodeAction = 'run' | 'stop';

/**
 * 每个动作失败时的那一句解释。
 *
 * 都不弹窗：这里不是「出大事了」的位置，一次没生效只需要在按钮旁边说一句，
 * 用户看一眼再点一次就好。
 */
const ACTION_FAILURES: Record<NodeAction, string> = {
  run: '没有跑起来：该节点可能正在执行，或后端没有响应。',
  stop: '未确认 CLI 退出。可能尚在排队、进程已退出或终止失败，请查看编排器回执。',
};

/**
 * 节点动作区：运行 / 停止 / 重置。
 *
 * 为什么会出现在一个大面板的底部：这三种动作的对象都是「这一个节点」，
 * 而为了重跑一个节点去新建一整个运行，代价是把前面的执行事实全丢掉。
 *
 * 三个刻意的取舍：
 * - 待审批的状态不给「运行此节点」：那一步该走审批区，两处入口通向同一件事
 *   只会让人怀疑哪个才算数。
 * - 运行中只给「停止」：此刻重置会被随后回来的 node.completed 抹掉，
 *   后端也会用 409 拒绝，前端就不该把它摆出来。
 * - 危险动作静止时只是一个灰色文字按钮，hover / focus 才露红——但它是真按钮、
 *   真的可聚焦，键盘用户不必先把鼠标移上去才能发现它。
 */
function NodeActions({
  runId,
  nodeId,
  status,
  onScoped,
  onDone,
}: {
  onScoped?:(action:'reset_node'|'retry_node')=>void;
  runId: string;
  nodeId: string;
  /** 展示态：interrupted 由 interruptedAt 推出，不参与任何调度判断 */
  status: NodeStatus;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState<NodeAction | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);

  const running = status === 'running';
  const canRun =
    status === 'pending' ||
    status === 'ready' ||
    status === 'interrupted' ||
    status === 'retry';

  async function dispatch(action: NodeAction) {
    setNotice('');
    setBusy(action);
    setError(null);
    const ok =
      action === 'run'
        ? await runNode(runId, nodeId)
        : await stopNode(runId, nodeId);
    setBusy(null);
    if (!ok) {
      // 后端没接上或拒绝了，都不谎报成功
      setError(ACTION_FAILURES[action]);
      return;
    }
    onDone?.();
  }

  return (
    <div>
      <div className="flex items-center gap-1.5">
        {onScoped&&(status==='failed'||status==='completed')&&<Button variant="secondary" size="sm" onClick={()=>onScoped(status==='failed'?'retry_node':'reset_node')}>{status==='failed'?'重新执行…':'重置此节点…'}</Button>}
        {!onScoped&&status === 'failed' && <NodeRetryPreviewButton runId={runId} nodeId={nodeId} onDone={onDone} disabled={busy !== null} />}
        <NodeRetryReceiptHistory runId={runId} nodeId={nodeId} />
        {canRun ? (
          <Button
            size="sm"
            onClick={() => void dispatch('run')}
            disabled={busy !== null}
          >
            <Play className="h-3 w-3" strokeWidth={1.8} />
            {busy === 'run' ? '运行中…' : '运行此节点'}
          </Button>
        ) : null}

        {running ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void dispatch('stop')}
            disabled={busy !== null}
            className="text-passive hover:bg-danger-soft hover:text-danger focus-visible:ring-danger/40"
          >
            <Square className="h-3 w-3" strokeWidth={1.8} />
            {busy === 'stop' ? '停止中…' : '停止此节点'}
          </Button>
        ) : null}

        {!onScoped&&status==='completed'&&<span className="text-xs text-warning">旧的级联重置（先查看影响）</span>}
        {!onScoped&&status === 'completed' && <NodeRetryPreviewButton key={JSON.stringify([runId,nodeId])}
          reset notify={setNotice} runId={runId} nodeId={nodeId} onDone={onDone} disabled={busy !== null} />}
      </div>

      {notice && <p className="mt-1 text-xs text-muted" role="status">{notice}</p>}
      {error ? (
        <p className="mt-1 text-[10px] leading-4 text-danger">{error}</p>
      ) : null}
    </div>
  );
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
  const [rejecting,setRejecting]=useState(!!approval?.reworkOnly);
  const [targets,setTargets]=useState<string[]>([]);
  const [scope,setScope]=useState<'self'|'downstream'>('self');
  const [reReview,setReReview]=useState(true);
  const eligible=run.nodes.filter(n=>n.type==='implement'&&reachable(run.nodes,n.id).includes(node.id));
  const [previewEpoch,bumpPreview]=useState(0);
  const preview=useControlPreview(run,targets,scope,rejecting,previewEpoch,{approvalNodeId:node.id,requestReReview:reReview});
  const [shown, setShown] = useState(approval);
  const [expired, setExpired] = useState(false);
  const locked = !shown || shown.id !== approval?.id || expired;
  const actor = useIdentity((state) => state.actor);
  const setActor = useIdentity((state) => state.setActor);
  const [reason, setReason] = useState('');
  const [handoffTo, setHandoffTo] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | 'handoff' | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);

  async function submit(decision: 'approve' | 'reject' | 'handoff') {
    if (locked || !shown || busy || decision==='approve'&&shown.reworkOnly) return;
    if(decision==='reject'&&(!rejecting||!reason.trim()||!targets.length||!preview?.data||preview.data.runningNodeIds.length||run.graphVersion===undefined))return;
    setBusy(decision);
    setError(null);
    const result = await decideApproval(runId, node.id, {
      expectedApprovalId: shown.id, decision,
      ...(decision==='reject'?{targetNodeIds:targets,scope,requestReReview:reReview,previewToken:preview?.data?.previewToken,expectedGraphVersion:run.graphVersion}:{}),
      actor,
      reason: reason.trim() || undefined,
      handoffTo: decision === 'handoff' ? handoffTo.trim() : undefined,
    });
    setBusy(null);
    if (!result.ok) {
      // 后端没接上时不谎报成功
      if(result.stale){setExpired(true);notify(result.message);onDone?.();}
      else {setError(result.message);bumpPreview(v=>v+1);onDone?.();}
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
          {approval && approval.id!==shown?.id && <Button size="sm" variant="secondary" onClick={()=>{setShown(approval);setRejecting(!!approval.reworkOnly);setTargets([]);setScope('self');setExpired(false);setReason('');setHandoffTo('');setError(null);notify('');}}>查看新审批单</Button>}
        </p>}
        {shown && <p className="mb-2 break-words text-xs text-muted">本轮请求：{new Date(shown.requestedAt).toLocaleString()} · <code title={shown.id}>{shown.id.slice(-8)}</code>
          {shown.handedOffTo && <> · 转交给 {shown.handedOffTo}</>}
          {!!shown.verifiedInputs?.length && <> · 输入版本 {shown.verifiedInputs.map(input=>input.nodeId+'@'+input.commit.slice(0,8)).join('、')}</>}
        </p>}
        <div className="flex items-center gap-2 text-[11px] font-medium text-warning">
          <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.8} />
          {shown?.reworkOnly?'需要选择具体返工节点，不能批准跳过审查':'等待人工审批'}
        </div>
        <p className="mt-1.5 text-[10px] leading-4 text-muted">
          批准后推进下游。驳回时先选择返工节点和范围；未选中的任务不会整轮重跑。转交后由接收人继续审批。
        </p>

        {/* 面板够宽，审批人和理由并排放，省一行高度留给时间线 */}
        <div className="mt-2.5 flex items-start gap-2">
          <label className="block w-[200px] shrink-0 text-[10px] text-passive">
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
          转交给
          <input
            value={handoffTo}
            onChange={(event) => setHandoffTo(event.target.value)}
            className="mt-1 h-7 w-full rounded-md border border-line bg-surface px-2 text-[11px] text-ink"
          />
        </label>

        {rejecting&&<fieldset className="mt-2 max-h-[24vh] space-y-2 overflow-auto rounded border border-line p-2 text-xs" disabled={!!busy||locked}>
          <legend>驳回与定向返工</legend>
          {eligible.map(n=><label key={n.id} className="mr-3 inline-flex items-center gap-1"><input type="checkbox" checked={targets.includes(n.id)} onChange={e=>setTargets(t=>e.target.checked?[...t,n.id]:t.filter(id=>id!==n.id))}/>{n.title}</label>)}
          {!eligible.length&&<p>没有可选的上游实现节点，不能执行定向返工。</p>}
          <label className="block">返工范围 <select className="rounded border border-line bg-surface p-1" value={scope} onChange={e=>setScope(e.target.value as 'self'|'downstream')}><option value="self">仅选中的节点</option><option value="downstream">选中节点及其下游</option></select></label>
          <label className="block"><input type="checkbox" checked={reReview} onChange={e=>setReReview(e.target.checked)}/> 返工后请求复审（必要审查和过期审批不可跳过）</label>
          {preview?.data?<ImpactList run={run} preview={preview.data}/>:<p role="status">{preview?.error??(targets.length?'读取影响预览…':'先选定返工目标。')}</p>}
          <Button size="sm" onClick={()=>void submit('reject')} disabled={!reason.trim()||!targets.length||!preview?.data||!!preview.data.runningNodeIds.length}>确认驳回并返工</Button>
        </fieldset>}
        <div className="mt-2 flex items-center gap-1.5">
          <Button
            size="sm"
            onClick={() => void submit('approve')}
            disabled={locked || busy !== null || !!shown?.reworkOnly}
          >
            {busy === 'approve' ? '提交中' : '批准'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setRejecting(v=>!v)}
            disabled={locked || busy !== null}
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
          </Button>
        </div>

        {error ? (
          <p className="mt-2 text-[10px] leading-4 text-danger">{error}</p>
        ) : null}
      </div>
    </div>
  );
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
