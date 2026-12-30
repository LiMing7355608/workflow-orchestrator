import { RunCompanion } from '../components/layout/WorkspaceCompanion';
import { AlertTriangle, GitBranch, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { RunMonitor } from '../components/monitor/RunMonitor';
import { EventStream } from '../components/run/EventStream';
import { NodeDetailPanel } from '../components/run/NodeDetailPanel';
import { MemberChatPanel, type ChatMember } from '../components/run/MemberChatPanel';
import { NodeInspector } from '../components/run/NodeInspector';
import { PlanningSteps, PlanReviewPanel, RunPlanPanel, type DraftFeedbackTopic } from '../components/run/PlanReviewPanel';
import { SupervisorDesk } from '../components/run/SupervisorDesk';
import { OrchestratorPanel } from '../components/run/OrchestratorPanel';
import { RunBoard } from '../components/run/RunBoard';
import { RunBlackboard } from '../components/run/RunBlackboard';
import { RunFailurePanel } from '../components/run/RunFailurePanel';
import { failureFocusParams } from '../lib/failure-location';
import { RunFocus } from '../components/run/RunFocus';
import { clearDeliveryPin, matchesDeliveryVersion } from '../lib/delivery-library';
import { useRunRecordsBack } from '../lib/run-record-return';
import { RunHeader } from '../components/run/RunHeader';
import '../components/run/run-surfaces.css';
import { runViews } from '../components/run/run-navigation';
import { ViewBar, type RunView } from '../components/run/ViewBar';
import { WorkflowCanvas } from '../components/run/WorkflowCanvas';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { WorkspaceLoading } from '../components/ui/WorkspaceLoading';
import { getRunDetail } from '../data/run-detail';
import { fetchRunDetailState } from '../lib/api';
import { useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { useRunOutput } from '../lib/use-run-output';
import { runDisplayTitle } from '../lib/run-version';
import { usePageTitle } from '../lib/use-page-title';
import type { AgentInterval } from '../types/operations';
import type { PlanFailure } from '../types/workflow';

/**
 * 失败原因压成一段话。
 *
 * 主因在前，Planner 给的校验问题跟在后面——那些问题才是「改哪儿能重来」的
 * 线索，只留一句「拆解失败」等于让用户再猜一次。最多带两条：这种空态是用来
 * 读的，不是用来摊日志的。
 */
function failureText(failure: PlanFailure): string {
  const issues = (failure.issues ?? []).slice(0, 2).map((issue) => issue.message);
  return issues.length > 0
    ? `${failure.message}；${issues.join('；')}`
    : failure.message;
}

export function RunDetailPage() {
  const [params] = useSearchParams();
  const { runId } = useParams();
  return params.get('demo') === '1' ? <RunDemoDetails /> : <LocalRunDetail key={runId} />;
}

function RunDemoDetails() {
  const recordsBack = useRunRecordsBack('/runs?demo=1');
  const { runId } = useParams();
  const run = runId ? getRunDetail(runId) : undefined;
  usePageTitle(run?.title ?? '示例回放');
  return <div className="studio-page space-y-4">
    <header className="space-y-2"><p className="text-xs text-muted">示例回放 · 只读，不是你的运行记录</p>
      <h1 className="text-xl font-semibold">{run?.title ?? '找不到这个示例'}</h1>
      <Link {...recordsBack} className="text-sm text-accent underline">返回示例记录</Link>
    </header>
    {run && <div className="h-[65vh] min-h-[300px] overflow-hidden rounded-xl border border-line">
      <EventStream key={run.id} events={run.events} nodes={run.nodes} replay />
    </div>}
  </div>;
}

function LocalRunDetail() {
  const { runId } = useParams();
  const navigate = useNavigate();
  const { state, key: entryKey } = useLocation();
  const [params, setParams] = useSearchParams();
  const {
    data: runState,
    connected,
    loading,
    reload,
    refresh,
  } = useLiveSnapshot(() => fetchRunDetailState(runId ?? ''));
  const unavailable = runState && 'error' in runState && runState.error === 'run_workspace_unavailable' ? runState : null;
  const readFailed = !loading && runState === null;
  const snapshot = runState && !('error' in runState) ? runState : null;
  const baseRun=useRunOutput(runId,snapshot,reload);
  const [showFormalHistory,setShowFormalHistory]=useState(false);
  const run=baseRun&&showFormalHistory&&baseRun.formalHistory?{...baseRun,...baseRun.formalHistory,conditionalDelivery:undefined}:baseRun;
  const conditional=baseRun?.conditionalDelivery;

  /**
   * 图还没生出来。
   *
   * 判据是「阶段 + 节点数」，而不是 status：`orchestrate` 表示编排器正在拆解，
   * `decompose` 是旧日志里同一个阶段的写法，一并兼容。此时渲染空看板会被读成
   * 「这个运行没有任务」，与事实正好相反——任务图正在生成。
   */
  const planning =
    run !== null &&
    (run.stage === 'orchestrate' || run.stage === 'decompose') &&
    run.nodes.length === 0;
  // 失败态只在「还没图」时成立：图一旦冻出来，那次失败就只是历史
  const planFailure = planning ? run?.planFailure : undefined;
  const planningActive = planning && run?.status === 'draft';

  const supervisorEntry=useRef<HTMLButtonElement>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // 面板自己记住「正在看哪个节点」而不仅仅依赖 selectedNodeId：关掉面板时
  // 高亮要留在图上（用户还在看这个节点），两者的生命周期并不相同。
  // Local selections belong to one history entry. A link within the same run
  // (e.g. evidence → delivery desk) must release the modal and its inert lock.
  const [selection, setSelection] = useState<{ entry: string; id: string | null }>();
  const setDetailNodeId = (id: string | null) => setSelection({ entry: entryKey, id });
  const viewParam = params.get('view');
  const failureFocus = params.get('focus') === 'failure' && viewParam === 'events';
  const recordsBack = useRunRecordsBack(failureFocus ? '/runs?status=failed' : '/runs');
  const requestedNodeId = params.get('node');
  const linkedNodeId = run?.id === runId && run?.nodes.some((candidate) => candidate.id === requestedNodeId)
    ? requestedNodeId : null;
  const detailNodeId = selection?.entry === entryKey ? selection.id : linkedNodeId;
  const activeView: RunView = viewParam === 'monitor' || viewParam === 'plan' || viewParam === 'board' || viewParam === 'events'
    ? viewParam : 'graph';
  const [memberChat, setMemberChat] = useState<ChatMember | null>(null);
  const [focusCall, setFocusCall] = useState<AgentInterval | null>(null);
  const [topicNodeId, setTopicNodeId] = useState<string>();
  const [draftTopic, setDraftTopic] = useState<DraftFeedbackTopic>();
  const [orchestratorOpen, setOrchestratorOpen] = useState(false);
  const receiptCount=run?.supervisorEnabled ? run.conversation.filter(e=>
    e.role==='orchestrator'||(e.role==='system'&&(e.id.startsWith('notice-flow-')||e.tone==='warning'))).length : 0;
  const seenKey='pm-dialogue-seen:v2:'+runId;
  const [read,setRead]=useState({key:'',count:0});
  let priorRead=0;
  try{priorRead=Number(sessionStorage.getItem(seenKey))||0;}catch{/* storage is optional */}
  useEffect(()=>{
    if(!run||!orchestratorOpen)return;
    setRead({key:seenKey,count:receiptCount});
    try{sessionStorage.setItem(seenKey,String(receiptCount));}catch{/* private mode */}
  },[run?.id,orchestratorOpen,receiptCount,seenKey]);
  const [draftLogOpen, setDraftLogOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const contextDialog = useRef<HTMLDialogElement>(null);

  usePageTitle(run ? runDisplayTitle(run) : '运行详情');

  useEffect(() => {
    setMemberChat(null);
    setSelectedNodeId(null);
    setFocusCall(null);
    setDraftLogOpen(false);
    setOrchestratorOpen(false);
    contextDialog.current?.close();
    setContextOpen(false);
  }, [runId]);
  useEffect(() => {
    if (params.get('pm') === '1') setOrchestratorOpen(true);
  }, [entryKey,params]);
  useEffect(() => {
    if (linkedNodeId) setSelectedNodeId(linkedNodeId);
  }, [entryKey, linkedNodeId]);

  /**
   * 拆解期间的兜底轮询。
   *
   * SSE 订阅是在「已经拿到过真实数据」之后才建立的（见 useLiveRefresh 的
   * enabled），从跳进详情页到那一刻有几十毫秒的窗口。规划要几十秒，落在那个
   * 窗口里的概率很低——但真落进去，用户就会永远停在「正在拆解」。所以这一段
   * 自己再拉一次：图一到手（或失败）planning 变 false，定时器立刻停。
   */
  useLiveRefresh(connected, refresh, { runId, replayBacked: !readFailed && activeView !== 'monitor',
    accepts: ({ raw }) => raw?.type !== 'agent.output' && raw?.type !== 'agent.activity' });
  // A continuously watched active monitor must recover even if the server
  // misses one lifecycle notification or an event-stream reconnect has no
  // replayed lifecycle. Keep the safety read low-frequency and scoped to
  // this visible running view; passive historical pages do not poll.
  const watchedRun=activeView==='monitor' && (run?.status==='running'||run?.status==='waiting_for_boss');
  useEffect(()=>{
    if(!watchedRun)return;
    const timer=window.setInterval(()=>{if(!document.hidden)refresh();},4000);
    return()=>window.clearInterval(timer);
  },[watchedRun,refresh]);
  useEffect(() => {
    setDraftLogOpen(false);
  }, [run?.planDraft?.revision]);
  useEffect(() => {
    if (!planningActive) {
      return;
    }
    const timer = window.setInterval(refresh, 2_000);
    return () => window.clearInterval(timer);
  }, [planningActive, refresh]);

  // 点节点即打开详情面板：拓扑图、泳道卡片、事件流、右栏概览里的条目都走
  // 这一条。详情足够大，遮住的是「宽高都很宽裕的画布」而不是用户正在读的
  // 那段文字——关掉就回来，状态一点没丢。
  const selectNode = (nodeId: string | null) => {
    setMemberChat(null);
    setSelectedNodeId(nodeId);
    setDetailNodeId(nodeId);
  };

  // 关闭只收面板，不撤销高亮：读完了图上的选择仍然有效，再点一下就回来
  const closeDetail = () => {
    setDetailNodeId(null);
    if (requestedNodeId !== null) {
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete('node');
        next.delete('section');
        if (!next.has('deliveryNode')) clearDeliveryPin(next);
        return next;
      }, { replace: true, state });
    }
  };
  function openPlanner(call: AgentInterval | null = null, nodeId?: string, draft?:DraftFeedbackTopic) {
    setMemberChat(null);
    setDetailNodeId(null);
    setFocusCall(call);
    setTopicNodeId(nodeId);
    setDraftTopic(draft);
    setOrchestratorOpen(true);
  }
  function openActivity(call: AgentInterval) {
    if (call.role === 'spec') {
      navigate('/new?spec=' + encodeURIComponent(call.runId));
    } else {
      openPlanner(call, run?.nodes.some(node => node.id === call.nodeId) ? call.nodeId : undefined);
    }
  }

  if (!run) {
    if (loading) return <WorkspaceLoading label="正在打开运行…" />;
    return (
      <div className="mx-auto max-w-[1180px] px-6 py-7 max-[900px]:px-4">
        <Card>
          <EmptyState
              icon={GitBranch}
              title={readFailed ? '运行详情暂时不可读取' : unavailable ? '无法读取运行的目标目录' : '找不到这个运行'}
              description={unavailable
                ? `该运行记录指向 ${unavailable.workspaceRoot}。请恢复原目录或其访问权限，然后重启服务。`
                : readFailed ? '没有收到本地运行服务的有效响应。请重试，不会切换到示例。' : '它可能已经被删除，或者链接不完整。'}
              action={<div className="flex flex-wrap justify-center gap-2">
                {readFailed && <Button size="sm" onClick={reload}>重试读取</Button>}
                <Link
                  {...recordsBack}
                  className={buttonStyles({ variant: 'secondary', size: 'sm' })}
                >
                  返回运行记录
                </Link>
              </div>}
          />
        </Card>
      </div>
    );
  }

  if (!matchesDeliveryVersion(run, params)) {
    return <div className="studio-page max-w-[900px]" data-delivery-mismatch="">
      <Card><EmptyState icon={GitBranch} title="交付版本已变更或不存在"
        description="这个链接与当前任务的交付记录不一致。请重新选择任务，避免查看其他版本的证据。"
        action={<Link to={'/preview?' + new URLSearchParams({ runId: run.id, files: '1' })} className={buttonStyles({ variant: 'secondary', size: 'sm' })}>查看本次任务源码</Link>} /></Card>
    </div>;
  }

  const selectedNode = selectedNodeId
    ? (run.nodes.find((node) => node.id === selectedNodeId) ?? null)
    : null;

  // 面板绑 detailNodeId 而不是 selectedNodeId：关掉面板后高亮还在，
  // 但浮层必须消失
  const detailNode = detailNodeId
    ? (run.nodes.find((node) => node.id === detailNodeId) ?? null)
    : null;

  const visibleView = planning && activeView !== 'monitor'
    ? run.planDraft && !draftLogOpen && !failureFocus ? 'plan' : 'events'
    : activeView;

  function changeView(view: RunView) {
    const next = clearDeliveryPin(new URLSearchParams(params));
    if (view !== 'events') { next.delete('focus'); next.delete('failedNode'); }
    if (view === 'graph') next.delete('view');
    else next.set('view', view);
    setParams(next, { replace: true, state });
    if (planning && view !== 'monitor') setDraftLogOpen(view === 'events');
  }

  return (
    <div className="run-workspace">
    <div className="run-surface flex min-h-0 flex-col">
      <RunCompanion run={run} monitor={visibleView === 'monitor'}
        onOpen={() => changeView(visibleView === 'monitor' ? 'events' : 'monitor')} />
      <RunHeader
        run={run}
        allowPreview={snapshot !== null}
        allowCompare={snapshot !== null}
        allowRecovery={snapshot !== null && !conditional}
        readOnly={Boolean(conditional)}
        // 停止 / 继续成功后回读一次：状态由后端派生，前端不自己猜结果
        onRunChanged={reload}
        onInspectFailure={id => id ? selectNode(id) : changeView('events')}
        className="shrink-0 border-b border-line"
      />

      {conditional&&<div className="flex flex-wrap gap-2 items-center justify-between px-4 py-2 border-b border-line text-xs"><span className="text-muted">{showFormalHistory?'正式图 v'+conditional.activeGraph+' · 原始历史（只读）':'冻结图 v'+conditional.sourceGraph+' · 条件交付 · 正式未签收'}</span><div className="flex items-center gap-2"><Button size="sm" variant="link" onClick={()=>{if(showFormalHistory){setShowFormalHistory(false);}openPlanner();}}>审查回执</Button><Button size="sm" variant="secondary" onClick={()=>setShowFormalHistory(v=>!v)}>{showFormalHistory?'返回条件交付':'正式图历史'}</Button></div></div>}
      <RunFocus inMonitor={visibleView==='monitor'} onDelivery={()=>conditional&&!showFormalHistory?openPlanner():supervisorEntry.current?.click()} run={run} showActions={snapshot !== null&&!conditional} onNode={selectNode} onFailure={id => {
        setParams(previous => clearDeliveryPin(failureFocusParams(previous, id)), { replace: true, state });
      }} onView={view => {
        const next = clearDeliveryPin(new URLSearchParams(params));
        next.set('view', view);
        setParams(next, { replace: true, state });
        if (planning && view !== 'monitor') setDraftLogOpen(view === 'events');
      }} />
      <ViewBar unread={orchestratorOpen ? 0 : Math.max(0,receiptCount-(read.key===seenKey?read.count:priorRead))}
        supervisorControl={snapshot && run.supervisorEnabled ? conditional&&!showFormalHistory?<button type="button" className="run-view-context" data-supervisor-entry="" onClick={()=>openPlanner()}>条件交付回执</button>:<SupervisorDesk entryRef={supervisorEntry} key={run.id} run={run} onNode={selectNode} onChanged={reload} onDiscuss={()=>openPlanner()}/> : undefined}
        value={visibleView}
        planning={planning}
        draft={Boolean(run.planDraft)}
        onOpenDialogue={() => openPlanner()}
        onOpenContext={() => {
          const panel = contextDialog.current;
          if (!panel || panel.open) return;
          panel.showModal();
          setContextOpen(true);
        }}
        contextOpen={contextOpen}
        onChange={changeView}
        nodeCount={run.nodes.length}
        eventCount={run.events.length}
      />

      <div className={visibleView === 'monitor' ? 'run-columns run-columns-monitor' : 'run-columns'}>
        {runViews.filter(view => view !== visibleView).map(view => <div hidden role="tabpanel" key={view} id={'run-panel-' + view} aria-labelledby={'run-tab-' + view} />)}
        <div className="run-main" role="tabpanel" id={'run-panel-' + visibleView} aria-labelledby={'run-tab-' + visibleView} tabIndex={0}>
          {visibleView === 'events' && failureFocus ? (
            <div className="flex h-full min-h-0 flex-col">
              <RunFailurePanel run={run} onNode={selectNode} selectedId={params.get('failedNode')}
                onSelectFailure={id => setParams(previous => clearDeliveryPin(failureFocusParams(previous, id)), { replace: true, state })} />
              <div className="min-h-0 flex-1"><EventStream key={run.id} events={run.events} nodes={run.nodes} onSelectNode={selectNode} /></div>
            </div>
          ) : visibleView === 'monitor' ? (
            <div className="workspace-scroll run-monitor-scroll h-full min-h-0 outline-offset-[-2px]"
              tabIndex={0} role="region" aria-label="Agent 监控滚动区域">
              <RunMonitor key={run.id} run={run} onCall={openActivity} onNode={selectNode}
                onMember={(member) => {
                  setDetailNodeId(null);
                  setOrchestratorOpen(false);
                  setFocusCall(null);
                  setMemberChat(member);
                }}
                onPlan={() => { setDraftLogOpen(false); setParams({ view: 'plan' }, { replace: true, state }); }}
                onEvents={() => { setDraftLogOpen(true); setParams({ view: 'events' }, { replace: true, state }); }} />
            </div>
          ) : run.planDraft && visibleView === 'plan' ? (
            <PlanReviewPanel supervised={run.supervisorEnabled} meetingSource={Boolean(snapshot && (run.sourceMeetingId || run.sourceMeetingIds?.length))} acceptanceCases={run.acceptanceCases} key={run.planDraft.revision} runId={run.id} revision={run.planDraft.revision}
              at={run.planDraft.at} paused={run.status === 'paused'} onCommit={reload} onDiscuss={topic => openPlanner(null, undefined, topic)} />
          ) : planning ? (
            <div className="flex h-full min-h-0 flex-col bg-canvas">
              {run.reviewPlan && planningActive && <PlanningSteps phase={run.planCheckingAt ? 'checking' : 'drafting'} />}
              <div className="flex shrink-0 items-start gap-3 border-b border-line bg-surface px-4 py-3">
                {planFailure ? (
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                ) : planningActive ? (
                  <Loader2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
                ) : null}
                <div className="min-w-0" role="status">
                  <h2 className="text-sm font-semibold text-ink">规划 Agent 输出</h2>
                  <p className="mt-0.5 text-xs leading-5 text-muted">
                    {run.status === 'paused'
                      ? run.planReviewRecoverable
                        ? '任务图已保存，核对已暂停。点击继续可恢复核对。'
                        : run.planCheckingAt
                          ? '任务图曾进入核对，但旧版未保存草稿。点击继续将重新生成任务图。'
                          : '任务图生成已暂停。点击继续可重新拆解。'
                      : planFailure
                        ? failureText(planFailure)
                        : run.planCheckingAt ? '正在核对需求覆盖、依赖和验收条件。' : '正在生成任务图。Agent 输出会实时出现在下方。'}
                  </p>
                </div>
              </div>
              <div className="min-h-0 flex-1">
                <EventStream key={run.id} events={run.events} nodes={run.nodes} onSelectNode={selectNode} />
              </div>
            </div>
          ) : visibleView === 'graph' ? (
            <WorkflowCanvas key={run.id} run={run} onInspectNode={selectNode} onDiscuss={id=>openPlanner(null,id)} />
          ) : visibleView === 'plan' ? (
            <RunPlanPanel run={run} live={snapshot !== null} onSelectNode={selectNode} />
          ) : visibleView === 'board' ? (
            <RunBoard
              run={run}
              selectedNodeId={selectedNodeId}
              onSelectNode={selectNode}
            />
          ) : (
            <EventStream key={run.id}
              events={run.events}
              nodes={run.nodes}
              onSelectNode={selectNode}
            />
          )}
        </div>

      </div>
      <dialog ref={contextDialog} id="run-context-panel" className="monitor-context" aria-label="运行概览与协作黑板"
        onClose={() => { if (!contextDialog.current?.open) setContextOpen(false); }}
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
        <header><h2>运行概览</h2><Button variant="ghost" size="icon" aria-label="关闭运行概览" onClick={() => contextDialog.current?.close()}>
          <X className="size-4" />
        </Button></header>
        {contextOpen && <div className="monitor-context-body">
          <RunBlackboard key={run.id} runId={run.id} onDiscuss={run.status === 'completed' ? undefined : () => {contextDialog.current?.close();openPlanner();}} />
          <NodeInspector run={run} node={selectedNode} onSelectNode={(nodeId) => {
            contextDialog.current?.close();
            selectNode(nodeId);
          }} />
        </div>}
      </dialog>

      {/* 挂在页面根节点之下、由 createPortal 送进 body：
          父级的 overflow-hidden 与 340px 列宽都不会裁剪它 */}
      <OrchestratorPanel
        run={run}
        open={orchestratorOpen}
        focusCall={focusCall}
        topicNodeId={topicNodeId} draftTopic={draftTopic}
        onClose={() => { setOrchestratorOpen(false); setFocusCall(null); }}
        // 消息落库后重读：会话、图与节点状态全部由后端派生
        onRunChanged={reload}
      />

      {memberChat && <MemberChatPanel key={run.id + ':' + memberChat.id} run={run} member={memberChat}
        onClose={() => setMemberChat(null)} onDiscuss={id => openPlanner(null, id)} />}

      <NodeDetailPanel
        initialSection={linkedNodeId && linkedNodeId === detailNodeId && params.get('section') === 'delivery' ? 'delivery' : 'overview'}
        run={run}
        node={detailNode}
        onClose={closeDetail}
        onDiscuss={id => openPlanner(null, id)}
        restoreFocusFallback={() => document.getElementById('run-tab-' + visibleView)}
        onSelectNode={selectNode}
        onRunChanged={reload}
      />
    </div>
    </div>
  );
}
