import { ConditionalTrialConversationCard } from './TrialReception';
import {
  AlertTriangle,
  Loader2,
  MessageSquare,
  Send,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './workflow-chat.css';
import { sendOrchestratorMessage, stopRun, resumeRun } from '../../lib/api';
import { SupervisorAudit } from './SupervisorAudit';
import { RunCompletionActions } from './VersionIteration';
import type { DraftFeedbackTopic } from './PlanReviewPanel';
import { PmFlowBar } from './PmFlowBar';
import {OwnerReviewDecision} from './OwnerReviewDecision';
import { PmTimeline } from './PmTimeline';
import { OrchestratorActivityBar } from './OrchestratorActivity';
import { ReplyScope } from './AgentReply';
import { ChatFollow, ChatModel } from './ChatTurn';
import { cn } from '../../lib/cn';
import { lockPanelBackground, panelOwnsKey, restorePanelFocus, trapTabKey } from '../../lib/focus-trap';
import type { BadgeTone } from '../ui/Badge';
import { Badge } from '../ui/Badge';
import type { WorkflowRunDetail } from '../../types/workflow';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import type { AgentInterval } from '../../types/operations';
import { Button } from '../ui/Button';
import { CallTranscript } from './CallTranscript';
import { QueuedHuman } from './ConversationBubbles';
import { MeetingTranscript } from '../meetings/MeetingTranscript';
import { FailedNodeRetryButton } from './NodeRetryPreview';

/**
 * 编排器大面板：本次运行贯穿始终的那条对话。
 *
 * 为什么它必须是一个大窗口，而不是右栏里那截窄聊天框：
 *
 * 这个面板的定位是「本次运行的项目负责人」。人在这里说的话构成了整轮编排的
 * 主线——最初的目标、拆解结果、中途改要求、打断拆解重来、改图被拒的原因，
 * 全都在同一条流里。320px 一列能做的只是「发一句、看一句回复」，看不到
 * 「我当初是怎么说的」，也就没有上下文可言；而且那种面板刷新即丢，等于
 * 把这段唯一的凭据存在浏览器的内存里。
 *
 * 视觉语言沿用参考实现的二分，只学信息组织不搬代码：
 * - 人说的话：右对齐、独立底色气泡（那是「我的」）。
 * - 编排器说的话：左对齐、无气泡，只有一个标记（那是「它的」）。
 * - 系统行：muted 小字 + 色调，居中偏左（那是「发生过的事」，不是谁说的）。
 * - 打断：气泡旁一根竖条 + 「打断」标签，因为这句话的作用与普通消息不同——
 *   它没有要求改图，它要求停下手里的活。
 *
 * 面板外壳（portal / 遮罩 / 尺寸 / Esc / 锁滚动 / 焦点归还）与 NodeDetailPanel
 * 是同一套做法，尺寸也一致：两个大面板同时只该有一个，切换时手感必须一样。
 */

export interface OrchestratorPanelProps {
  run: WorkflowRunDetail;
  /** 空值即关闭：与 NodeDetailPanel 用「节点为 null」表示关闭是同一个约定 */
  open: boolean;
  focusCall?: AgentInterval | null;
  topicNodeId?: string;
  draftTopic?: DraftFeedbackTopic;
  onClose: () => void;
  /**
   * 消息落库后重读运行详情。
   *
   * 会话、图、节点状态全部由后端派生，面板自己不维护第二份对话状态——
   * 两份必然分叉，而分叉之后「哪份才是真的」这个问题没有答案。
   */
  onRunChanged: () => void;
}

interface ReaderPosition {
  draft:string;
  top:number;
  following:boolean;
}
const freshPosition=():ReaderPosition=>({draft:'',top:0,following:true});

export function OrchestratorPanel({
  run,
  open,
  focusCall,
  topicNodeId, draftTopic,
  onClose,
  onRunChanged,
}: OrchestratorPanelProps) {
  // Local to this window; never write a private draft to disk or send it.
  const positions=useRef(new Map<string,ReaderPosition>());
  if (!open) {
    return null;
  }
  const key=JSON.stringify([run.id,focusCall?.id,topicNodeId,draftTopic?.id,draftTopic?.revision]);
  const draftKey=JSON.stringify([key,topicNodeId?run.graphVersion:undefined]);
  let position=positions.current.get(draftKey);
  if(!position){
    position=freshPosition();positions.current.set(draftKey,position);
    if(positions.current.size>20)positions.current.delete(positions.current.keys().next().value!);
  }
  // createPortal 在渲染期调用：面板由页面深处的按钮触发，父级链上到处是
  // `overflow-hidden`（画布、右栏、页面根容器），留在原地一定会被裁掉。
  return createPortal(
    <ReplyScope run={run}><PanelSurface key={key} position={position} run={run} focusCall={focusCall} topicNodeId={topicNodeId} draftTopic={draftTopic}
      onClose={onClose} onRunChanged={onRunChanged} /></ReplyScope>,
    document.body,
  );
}

/** 头部阶段标记：一个运行此刻到底在干什么。 */
interface StageMeta {
  label: string;
  tone: BadgeTone;
}

function stageMeta(run: WorkflowRunDetail): StageMeta {
  if (run.nodeCount === 0) {
    if (run.status === 'failed') {
      return { label: '拆解失败', tone: 'red' };
    }
    if (run.status === 'paused') {
      return { label: '拆解已暂停', tone: 'amber' };
    }
    if (run.planDraft) return { label: '草案待确认', tone: 'amber' };
    if (run.planCheckingAt) return { label: '核对中', tone: 'blue' };
    return { label: '拆解中', tone: 'blue' };
  }
  if (run.status === 'completed') {
    return { label: '本轮已结束', tone: 'green' };
  }
  if (run.status === 'paused') {
    return { label: '已暂停', tone: 'amber' };
  }
  if (run.status === 'waiting_for_boss') {
    return { label: run.supervisorAwaitingConfirmation ? '待你确认完成' : '需要你处理', tone: 'violet' };
  }
  if (run.status === 'failed') {
    return { label: '执行失败', tone: 'red' };
  }
  return { label: '执行中', tone: 'blue' };
}

/**
 * 顶部状态横幅（参考实现的 ChatStatusBanners 思路：当前状态常驻在滚动区之外，
 * 滚上去也不该把它滚丢）。
 *
 * 只画两种会改变「这句话会被怎么理解」的状态：正在拆解时发消息是打断，
 * 上次拆解失败时发消息是重新拆解。其余状态在头部徽标里已经说清了，再挂一条
 * 横幅只会教人忽略这一行。
 */
function stageBanner(run: WorkflowRunDetail): { title: string; detail: string } | null {
  if (run.nodeCount > 0) {
    return null;
  }
  if (run.status === 'failed') {
    return {
      title: '上一次拆解失败了',
      detail: '现在说的话就是新的目标要求：我会把原目标和这句话一起交给 Planner 重拆一遍。',
    };
  }
  if (run.planDraft) {
    return { title: '草案尚未确认', detail: '发送调整要求会重新拆解任务。检查新草案后再确认派发。' };
  }
  if (run.status === 'draft') {
    return {
      title: '正在拆解任务图',
      detail: '现在插话会打断这次拆解，并按你的新要求重来——原目标会保留。',
    };
  }
  return null;
}

export function PanelSurface({
  run, position,
  focusCall,
  topicNodeId, draftTopic,
  onClose,
  onRunChanged,
}: {
  run: WorkflowRunDetail;
  position?:ReaderPosition;
  focusCall?: AgentInterval | null;
  topicNodeId?: string;
  draftTopic?: DraftFeedbackTopic;
  onClose: () => void;
  onRunChanged: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();

  // 入场淡入：首帧透明、下一帧补上，靠 CSS transition 完成，不起动画库
  const [entered, setEntered] = useState(false);
  const [view, setView] = useState<'control' | 'meeting' | 'call'>(focusCall ? 'call' : 'control');
  const coordinator=run.coordinator?{id:run.coordinator.agentId,label:run.coordinator.agentLabel,logo:run.coordinator.agentLogo,model:run.coordinator.model}:undefined;
  const meetingIds = run.sourceMeetingIds?.length ? run.sourceMeetingIds : run.sourceMeetingId ? [run.sourceMeetingId] : [];
  // A topic opened on graph A must never inherit graph B while the sheet is open.
  const [memory]=useState<ReaderPosition>(()=>position??freshPosition());
  const [draft, setDraft] = useState(memory.draft);
  useEffect(()=>{memory.draft=draft;},[draft,memory]);
  // Pin the revision visible when the composer was opened. A delayed request must never
  // target a replacement graph/draft that happens to reuse the same node ID.
  const [reference, setReference] = useState(()=>draftTopic ? {id:draftTopic.id, draft:draftTopic}
    : topicNodeId ? {id:topicNodeId, graph:run.graphVersion} : undefined);
  const targetId = reference?.id;
  const draftReference = reference?.draft;
  const task = draftReference
    ? (run.planDraft?.revision === draftReference.revision && !run.nodes.length ? draftReference : undefined)
    : reference && reference.graph === run.graphVersion ? run.nodes.find(node => node.id === targetId) : undefined;
  // A failed node is a terminal execution result, not a pending graph amendment.
  // The explicit retry button below uses the retry endpoint. Natural-language
  // input is never classified in the browser: it always goes to the PM message
  // route, where the supervisor returns a validated structured command.
  const failedTask = task
    ? ('status' in task && task.status === 'failed' ? task : undefined)
    : (run.nodes.filter(node => node.status === 'failed').length === 1
      ? run.nodes.find(node => node.status === 'failed')
      : undefined);
  const sendLock = useRef(false);
  const [pending, setPending] = useState(false);
  const [changing, setChanging] = useState(false);
  const ownerWaiting=Object.keys(run.ownerReviewChoices??{}).length>0;
  const canControl = !ownerWaiting && ['running', 'draft', 'waiting_for_boss', 'paused'].includes(run.status);
  const closed = run.status === 'completed';
  const paused = run.status === 'paused';
  /**
   * 无图运行的拆解请求会立刻返回，图仍在后台生成。记下请求发出时的失败
   * 基线，直到运行详情同步到 draft/草案/新失败或图冻结前都继续显示活动条。
   */
  const [planKickoff, setPlanKickoff] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (planKickoff === undefined) return;
    if (
      run.nodes.length > 0 ||
      run.planDraft ||
      run.status === 'draft' ||
      run.status === 'paused' ||
      run.status === 'completed' ||
      (run.status === 'failed' && (run.planFailure?.at ?? null) !== planKickoff)
    ) {
      setPlanKickoff(undefined);
    }
  }, [run, planKickoff]);
  async function changeRunState() {
    if (changing) return;
    setChanging(true);
    try {
      const result = run.status === 'paused' ? await resumeRun(run.id) : await stopRun(run.id);
      if (!result) throw new Error('状态修改失败，请刷新后检查运行状态。');
      onRunChanged();
    } catch (failure) { setError((failure as Error).message); } finally { setChanging(false); }
  }
  /** 乐观回显：句子已经发出、还没落库时先摆出来，别让人以为没点中 */
  const [echo, setEcho] = useState<{text:string; previousIds:Set<string>} | null>(null);
  const [error, setError] = useState<string | null>(null);

  /**
   * 是否跟着底部走。
   *
   * 默认跟：这是一条对话，最新的一句必须在视野里。但人手动往上翻历史时必须
   * 让位——否则每来一条事件就把他拽回底部，读不了任何东西。
   */
  const stick = useRef(!focusCall && memory.following);
  const [following, setFollowing] = useState(stick.current);
  useEffect(()=>{
    if(view!=='control'||!scrollerRef.current)return;
    stick.current=memory.following;
    setFollowing(stick.current);
    scrollerRef.current.scrollTop=stick.current?scrollerRef.current.scrollHeight:memory.top;
  },[view,memory]);
  function resumeFollowing() {
    stick.current = true;
    if(view==='control') memory.following=true;
    setFollowing(true);
  }

  // onClose 每次渲染都是新函数。挂进 document 的监听通过 ref 取最新的那个，
  // 否则父组件一重渲染就要解绑重建一次键盘监听。
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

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
        // 面板里可能还有一段没发出去的话，Esc 只负责关面板，不往上冒
        event.stopPropagation();
        closeRef.current();
        return;
      }
      trapTabKey(event, panelRef.current);
    };

    document.addEventListener('keydown', onKeyDown);

    // Chromium can defer animation frames in an occluded window. Focus is not an animation.
    (inputRef.current ?? panel)?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => setEntered(true));

    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('keydown', onKeyDown);
      unlock();
      setEntered(false);
      restorePanelFocus(trigger, panel);
    };
  }, []);

  // 落库之后真正的条目就到了，乐观回显必须让位：否则同一句话在时间线上
  // 出现两次，读的人会以为它被发了两遍
  useEffect(() => {
    if (echo === null) {
      return;
    }
    if (
      run.conversation.some(
        (entry) => entry.role === 'user' && entry.text === echo.text && !echo.previousIds.has(entry.id),
      )
    ) {
      setEcho(null);
    }
  }, [run.conversation, echo]);

  // Routine node progress never scrolls PM history. Only top-level public PM
  // events can add activity rows to this thread; call transcripts have their own filter.
  let lastThreadActivity=view==='call' ? run.events.at(-1)?.id : undefined;
  if(view!=='call')for(let i=run.events.length-1;i>=0;i--){
    const e=run.events[i]!;
    if(e.supervisorReceipt||!e.nodeId&&e.type==='agent'&&e.kind&&['text','result','summary','tool','status','error','usage'].includes(e.kind)){
      lastThreadActivity=e.id;break;
    }
  }
  useEffect(() => {
    if (!stick.current) {
      return;
    }
    const node = scrollerRef.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
    }
  }, [run.conversation.length, lastThreadActivity, pending, echo, view]);

  const handleScroll = (): void => {
    const node = scrollerRef.current;
    if (!node) {
      return;
    }
    // Subpixel layout may leave a 1px remainder. A user above the bottom owns their position.
    stick.current =
      node.scrollHeight - node.scrollTop - node.clientHeight < 3;
    if(view==='control'){memory.top=node.scrollTop;memory.following=stick.current;}
    setFollowing(stick.current);
  };

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (closed || paused || !draft.trim() || sendLock.current || view !== 'control' || (reference && !task)) {
      return;
    }

    sendLock.current = true;
    setPending(true);
    setError(null);
    const previousIds=new Set(run.conversation.filter(e=>e.role==='user' && e.text===text).map(e=>e.id));
    setEcho({text,previousIds});
    setDraft('');

    const result = await sendOrchestratorMessage(run.id, {
      text, ...(task && {nodeId:task.id, ...(draftReference ? {draftRevision:draftReference.revision}
        : reference?.graph !== undefined ? {expectedGraphVersion:reference.graph} : {})}),
    });
    sendLock.current = false;
    setPending(false);

    if (!result) {
      setEcho(null);
      setDraft(draft);
      setError('暂时无法确认是否送达。请先核对编排器记录，不会自动重发。');
      onRunChanged();
      return;
    }

    /**
     * 响应里带着落库之后的会话：一旦确认这句话已经进了事实，就撤掉乐观回显。
     *
     * 不靠「等下一次重读」来判断：重读也可能失败（后端刚好在这两步之间挂掉），
     * 那时回显会永远挂着「发送中」，而它其实早就落库了。
     */
    if (
      result.conversation?.some(
        (entry) => entry.role === 'user' && entry.text === text && !previousIds.has(entry.id),
      )
    ) {
      setEcho(null);
    }

    if (result.failure) {
      setError(
        result.failure === 'run_paused'
          ? (result.reply || '运行已暂停，请先继续运行再修改计划。')
          : result.reply,
      );
      setEcho(null);
      if (!result.conversation) setDraft(draft);
    } else setReference(undefined);
    if (!result.failure && run.nodes.length === 0) {
      setPlanKickoff(run.planFailure?.at ?? null);
    }

    // 成功与「指令被拒」都重读一次：两种结局下这句话与编排器的解释都已经
    // 落成事实，真实原因是会话里的一条记录，不是这里该猜的东西
    onRunChanged();
  };

  const inspectingCall = view === 'call' ? focusCall : null;
  function switchView(next: typeof view) {
    setView(next);
    if (next === 'control') {
      requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    }
  }
  const stage = stageMeta(run);
  const banner = stageBanner(run);
  const noGraph = run.nodeCount === 0;
  const placeholder = noGraph
    ? run.status === 'draft'
      ? run.planDraft ? '告诉 PM 需要怎样调整草案…' : '打断这次拆解，说要改成什么…'
      : '说要改成什么，我重新拆一遍…'
    : '告诉 PM 需要调整的任务、依赖或验收要求…';

  return (
    <div className="run-modal-layer fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5">
      {/* 遮罩自己吞掉点击：浮层外的每一寸都是「关掉」，不是「点到背后的东西」 */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className={cn(
          'absolute inset-0 bg-ink/25 transition-opacity duration-150 motion-reduce:transition-none',
          entered ? 'opacity-100' : 'opacity-0',
        )}
      />

      <div
        ref={panelRef}
        role="dialog" data-flow-dialogue=""
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: 'min(830px, 95vw)',
          height: 'min(92dvh, 780px, 100%)',
          // 与节点详情同一层抬升：其余面板靠边框分层，浮层需要一点影子把
          // 「盖在上面」这件事说清楚
          boxShadow: '0 24px 64px -32px rgba(31, 35, 40, 0.45)',
        }}
        className={cn(
          'workflow-chat-window relative flex flex-col overflow-hidden border border-line bg-surface outline-none transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none motion-reduce:transform-none',
          entered ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
        )}
      >
        <header data-flow-dialogue-identity={view} data-agent-tone={agentTone(coordinator?.id)} className="workflow-chat-header shrink-0 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            {coordinator ? <AgentAvatar agentId={coordinator.id} src={coordinator.logo} label={coordinator.label} className="size-10 shrink-0"/> : <MessageSquare aria-hidden="true" className="size-6 shrink-0 text-muted"/>}
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="truncate text-base font-semibold">{run.supervisorEnabled ? "运行监督 PM" : "PM 编排器"}</h2>
              <p className="truncate text-xs text-muted" title={run.title}>{run.title}</p>
              {coordinator && <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                <span className="truncate" title={coordinator.label}>{coordinator.label}</span><ChatModel model={coordinator.model} />
              </p>}
            </div>
            <Badge className="workflow-stage" tone={stage.tone} dot>{stage.label}</Badge>
            <button type="button" aria-label="关闭编排器对话" title="关闭（Esc）" onClick={onClose} className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-subtle"><X className="size-4"/></button>
          </div>
        </header>
        <div className="workflow-chat-body">
          <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="运行协作">
            {(meetingIds.length>0 || focusCall || (view==="control" && canControl)) && <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b border-line px-3 py-1 text-xs text-muted sm:px-5">
              {meetingIds.length || focusCall ? <nav aria-label="对话与只读资料" className="me-auto flex flex-wrap gap-1">
                <Button data-pm-view="control" size="sm" aria-pressed={view === "control"} variant={view === "control" ? "secondary" : "ghost"} onClick={() => switchView("control")}>PM 对话</Button>
                {focusCall && <Button data-pm-view="call" size="sm" aria-pressed={view === "call"} variant={view === "call" ? "secondary" : "ghost"} onClick={() => switchView("call")}>调用记录 · 只读</Button>}
                {meetingIds.length > 0 && <Button data-pm-view="meeting" size="sm" aria-pressed={view === "meeting"} variant={view === "meeting" ? "secondary" : "ghost"} onClick={() => switchView("meeting")}>会议记录 · 只读</Button>}
              </nav> : null}
              {view === "control" && canControl && <Button size="sm" variant="secondary" disabled={changing} onClick={() => void changeRunState()}>{changing ? "处理中…" : run.status === "paused" ? "继续整个运行" : "停止整个运行"}</Button>}
            </div>}
            {view === "control" && <PmFlowBar key={run.id} run={run}/>}
            {view === "control" && run.supervisorEnabled && <SupervisorAudit runId={run.id} onRunChanged={onRunChanged}/>}
            {view !== "meeting" && <OrchestratorActivityBar run={run} pending={pending || planKickoff !== undefined} />}
            {view === "meeting" ? <MeetingTranscript key={run.id} ids={meetingIds} /> : <>
        {banner && !inspectingCall ? (
          <div
            role="status"
            className="flex shrink-0 items-start gap-2.5 border-b border-line bg-warning-soft/50 px-5 py-2.5"
          >
            <AlertTriangle
              aria-hidden="true"
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning"
              strokeWidth={1.8}
            />
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-ink">{banner.title}</p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted">
                {banner.detail}
              </p>
            </div>
          </div>
        ) : null}

        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          role={inspectingCall ? 'region' : 'log'}
          aria-live={following && !inspectingCall ? 'polite' : 'off'}
          aria-relevant="additions"
          aria-label={inspectingCall ? "调用记录" : "编排器会话"}
          tabIndex={0}
          className="workflow-thread workspace-scroll min-h-0 flex-1"
        >
          <div className="workflow-thread-inner">
          {inspectingCall ? <CallTranscript initial={inspectingCall} run={run} allLabel="与 PM 对话" onShowAll={() => switchView('control')} /> :
          <ol aria-label="消息记录" className="pm-message-stream">
            <PmTimeline run={run} active={pending || (noGraph && run.status==='draft' && !run.planDraft)}/>
            {run.conditionalDelivery&&<ConditionalTrialConversationCard runId={run.id} onChanged={onRunChanged}/>}
            {Object.entries(run.ownerReviewChoices??{}).map(([nodeId,choice])=><li key={choice.approvalId} data-pm-owner-review>
              <OwnerReviewDecision run={run} nodeId={nodeId} view={choice} onDone={onRunChanged} onDefer={onClose}/></li>)}
            {echo ? (
              <li>
                <QueuedHuman text={echo.text} />
              </li>
            ) : null}
          </ol>}
          </div>
        </div>

        {!inspectingCall && <footer className="workflow-composer"><div className="workflow-composer-inner">
          {paused && !ownerWaiting && <p role="status" data-pm-paused className="mb-2 flex items-start gap-1.5 text-xs text-warning">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.8} />
            <span>运行已暂停，先继续运行再修改。</span>
          </p>}
          {reference && <div className="mb-2 flex items-center gap-1.5 text-xs" data-pm-task={targetId}>
            <span className="truncate font-medium text-accent" title={task?.title}>{task ? (draftReference ? "草案任务 · " : "关联任务 · ") + task.title : "关联任务已变化，移除后再发送。"}</span>
            <button type="button" disabled={pending} aria-label="移除关联任务" className="rounded p-1 hover:bg-subtle" onClick={() => setReference(undefined)}><X className="size-3.5" /></button>
          </div>}
          {failedTask && !closed && !paused && <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/20 bg-danger-soft/40 px-2.5 py-2 text-xs" data-pm-failed-retry>
            <span className="text-danger">该节点已失败，请预览重跑后再执行。</span>
             <FailedNodeRetryButton runId={run.id} node={failedTask}
               onDone={onRunChanged} disabled={pending} />
          </div>}
          {task && !closed && !paused && <p className="mb-2 text-xs text-muted">想法只发给编排器，不会直接发给执行或审查 Agent。实际调整请查看编排器回执。</p>}
          {!following && !inspectingCall && <ChatFollow scroll={scrollerRef} resume={resumeFollowing} />}
          {closed ? <div className="pm-closed-footer"><p>本轮已结束，对话记录只读。新需求从本轮交付开始，不会改动原运行。</p>
            <RunCompletionActions key={run.id} run={run} entryOnly/></div> : <>
          {run.supervisorAwaitingConfirmation && <p className="mb-2 text-xs text-muted">尚未结束：可在本轮追加任务，或核对交付后确认完成。</p>}
          <div className="workflow-composer-box">
            <label className="min-w-0 flex-1">
              <span className="sr-only">给编排器的消息</span>
              <textarea
                ref={inputRef}
                rows={2}
                title="Enter 发送，Shift+Enter 换行"
                value={draft}
                disabled={pending || paused || closed}
                placeholder={closed ? '本轮已确认结束，对话记录只读' : paused ? '运行已暂停，先继续运行再修改' : placeholder}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  // Enter 发送、Shift+Enter 换行：聊天框的通用约定。用 IME
                  // 组合中的 Enter 不能当发送——中文输入法选词会误触
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
                  ) {
                    event.preventDefault();
                    void send();
                  }
                }}
                className="block w-full text-ink disabled:opacity-60"
              />
            </label>
            <button
              type="button"
              onClick={() => void send()}
              disabled={closed || paused || pending || draft.trim().length === 0 || Boolean(reference && !task)}
              aria-label="发送给编排器"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary text-white transition-colors hover:bg-zinc-800 disabled:pointer-events-none disabled:opacity-40"
            >
              {pending ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
              ) : (
                <Send className="h-4 w-4" strokeWidth={2} />
              )}
            </button>
          </div>

          {(noGraph || pending || error) && <div className="workflow-composer-meta">
            {noGraph && <span className="text-passive">发送后将重新拆解</span>}
            {pending ? (
              <span className="flex items-center gap-1.5 text-muted">
                <Loader2
                  aria-hidden="true"
                  className="h-3 w-3 animate-spin text-accent"
                  strokeWidth={2}
                />
                等待编排器回复…
              </span>
            ) : error ? (
              <span className="text-danger">{error}</span>
            ) : null}
          </div>}
          </>}
        </div></footer>}
        </>}
        </section>
        </div>
      </div>
    </div>
  );
}

/*
 * 会话条目的渲染（人话气泡 / 发言人 / 系统行 / 时间戳）已经搬到
 * ConversationBubbles.tsx：节点面板里也要说同一套话，两处各写一份必然分叉。
 */
