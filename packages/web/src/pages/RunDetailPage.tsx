import { AlertTriangle, GitBranch, Loader2, MessageSquare, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { VersionIteration } from '../components/run/VersionIteration';
import { RunMonitor } from '../components/monitor/RunMonitor';
import { EventStream } from '../components/run/EventStream';
import { NodeDetailPanel } from '../components/run/NodeDetailPanel';
import { NodeInspector } from '../components/run/NodeInspector';
import { PlanningSteps, PlanReviewPanel, RunPlanPanel } from '../components/run/PlanReviewPanel';
import { OrchestratorPanel } from '../components/run/OrchestratorPanel';
import { roleForCall } from '../components/run/RoleDialogue';
import { RunBoard } from '../components/run/RunBoard';
import { RunBlackboard } from '../components/run/RunBlackboard';
import { RunFocus } from '../components/run/RunFocus';
import { RunHeader } from '../components/run/RunHeader';
import '../components/run/run-surfaces.css';
import { runViews } from '../components/run/run-navigation';
import { ViewBar, type RunView } from '../components/run/ViewBar';
import { WorkflowCanvas } from '../components/run/WorkflowCanvas';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { getRunDetail } from '../data/run-detail';
import { fetchRunDetailState, saveWorkflowTemplate, type WorkflowTemplateSummary } from '../lib/api';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';
import type { AgentInterval, RunRole } from '../types/operations';
import type { PlanFailure } from '../types/workflow';

/**
 * 右栏只留运行级概览。
 *
 * 编排器对话不再挤在这一列里（它原来靠 Segmented 与本概览二选一）：那段对话
 * 是本次运行的主线，一条被截成 320px 宽、还要和概览抢位置的时间线，读不出
 * 「一路聊过来」这件事。现在它有自己的大面板（OrchestratorPanel），入口是
 * 右栏顶部那个常驻按钮——概览与对话各自完整，谁也不挤谁。
 */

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

function SaveRunTemplate({ runId, title }: { runId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(title.slice(0, 80));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<WorkflowTemplateSummary>();
  async function save() {
    if (saving || !name.trim()) return;
    setSaving(true);
    setError('');
    try { setSaved(await saveWorkflowTemplate(runId, name.trim())); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '未能保存模板'); }
    finally { setSaving(false); }
  }
  return <div className="shrink-0 border-b border-line px-4 py-2 text-sm">
    {saved ? <p role="status">已保存「{saved.name}」。 <Link className="underline" to={'/new?template=' + encodeURIComponent(saved.id)}>用模板新建</Link></p>
      : !open ? <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>另存为工作流模板</Button>
      : <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="space-y-2">
        <p className="text-xs text-muted">任务标题、说明、依赖和验收条件将保存在本机。不会保存项目目录、会话、产物和审批结论。</p>
        <label className="block text-xs text-muted">模板名称
          <input className="ml-2 rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <div className="flex items-center gap-2">
          <Button size="sm" type="submit" disabled={saving || !name.trim()}>{saving ? '正在保存…' : '保存模板'}</Button>
          <Button size="sm" type="button" variant="secondary" disabled={saving} onClick={() => setOpen(false)}>取消</Button>
        </div>
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </form>}
  </div>;
}

export function RunDetailPage() {
  const { runId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const fallback = useMemo(() => getRunDetail(runId ?? '') ?? null, [runId]);
  const {
    data: runState,
    source,
    loading,
    reload,
  } = useApiResource(() => fetchRunDetailState(runId ?? ''), fallback);
  const unavailable = runState && 'error' in runState ? runState : null;
  const run = runState && !('error' in runState) ? runState : null;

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

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // 面板自己记住「正在看哪个节点」而不仅仅依赖 selectedNodeId：关掉面板时
  // 高亮要留在图上（用户还在看这个节点），两者的生命周期并不相同。
  const [detailNodeId, setDetailNodeId] = useState<string | null>(null);
  const viewParam = params.get('view');
  const activeView: RunView = viewParam === 'monitor' || viewParam === 'plan' || viewParam === 'board' || viewParam === 'events'
    ? viewParam : 'graph';
  const [focusCall, setFocusCall] = useState<AgentInterval | null>(null);
  const [dialogueScope, setDialogueScope] = useState<RunRole>();
  const [orchestratorOpen, setOrchestratorOpen] = useState(false);
  const [draftLogOpen, setDraftLogOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const contextDialog = useRef<HTMLDialogElement>(null);

  usePageTitle(run?.title ?? '运行详情');

  useEffect(() => {
    setSelectedNodeId(null);
    setDetailNodeId(null);
    setFocusCall(null);
    setDraftLogOpen(false);
    setOrchestratorOpen(false);
  }, [runId]);

  /**
   * 拆解期间的兜底轮询。
   *
   * SSE 订阅是在「已经拿到过真实数据」之后才建立的（见 useLiveRefresh 的
   * enabled），从跳进详情页到那一刻有几十毫秒的窗口。规划要几十秒，落在那个
   * 窗口里的概率很低——但真落进去，用户就会永远停在「正在拆解」。所以这一段
   * 自己再拉一次：图一到手（或失败）planning 变 false，定时器立刻停。
   *
   * 走 ref 而不是把 reload 塞进依赖：useApiResource 每次渲染都返回一个新函数，
   * 直接依赖它等于每渲染一次就重建一个定时器。
   */
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const showTranscript = activeView === 'events' || draftLogOpen || orchestratorOpen || Boolean(detailNodeId);
  useLiveRefresh(source === 'live', reload, { runId,
    accepts: ({ raw }) => showTranscript || (raw?.type !== 'agent.output' && raw?.type !== 'agent.activity') });
  useEffect(() => { if (showTranscript && source === 'live') reloadRef.current(); }, [showTranscript, source]);
  useEffect(() => {
    setDraftLogOpen(false);
  }, [run?.planDraft?.revision]);
  useEffect(() => {
    if (!planningActive) {
      return;
    }
    const timer = window.setInterval(() => reloadRef.current(), 2_000);
    return () => window.clearInterval(timer);
  }, [planningActive]);

  // 点节点即打开详情面板：拓扑图、泳道卡片、事件流、右栏概览里的条目都走
  // 这一条。详情足够大，遮住的是「宽高都很宽裕的画布」而不是用户正在读的
  // 那段文字——关掉就回来，状态一点没丢。
  const selectNode = (nodeId: string | null) => {
    setSelectedNodeId(nodeId);
    setDetailNodeId(nodeId);
  };

  // 关闭只收面板，不撤销高亮：读完了图上的选择仍然有效，再点一下就回来
  const closeDetail = () => setDetailNodeId(null);
  function openPlanner(call: AgentInterval | null = null, scope?: RunRole) {
    setDetailNodeId(null);
    setFocusCall(call);
    setDialogueScope(scope);
    setOrchestratorOpen(true);
  }
  function openActivity(call: AgentInterval) {
    if (call.role === 'spec') {
      navigate('/new?spec=' + encodeURIComponent(call.runId));
    } else {
      openPlanner(call, roleForCall(call));
    }
  }

  if (!run) {
    return (
      <div className="mx-auto max-w-[1180px] px-6 py-7 max-[900px]:px-4">
        <Card>
          {/* 刚建完就跳过来时第一次请求还在路上：这时说「找不到」是句假话，
              也正是「点了开始拆解却像没反应」的一部分 */}
          {loading ? (
            <EmptyState
              icon={Loader2}
              title="正在打开运行…"
              description="正在读取这个运行的事实。"
            />
          ) : (
            <EmptyState
              icon={GitBranch}
              title={unavailable ? '无法读取运行的目标目录' : '找不到这个运行'}
              description={unavailable
                ? `该运行记录指向 ${unavailable.workspaceRoot}。请恢复原目录或其访问权限，然后重启服务。`
                : '它可能已经被删除，或者链接不完整。'}
              action={
                <Link
                  to="/runs"
                  className={buttonStyles({ variant: 'secondary', size: 'sm' })}
                >
                  返回运行记录
                </Link>
              }
            />
          )}
        </Card>
      </div>
    );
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
    ? run.planDraft && !draftLogOpen ? 'plan' : 'events'
    : activeView;

  return (
    <div className="run-workspace">
    <div className="run-surface flex min-h-0 flex-col">
      <RunHeader
        run={run}
        // 停止 / 继续成功后回读一次：状态由后端派生，前端不自己猜结果
        onRunChanged={reload}
        className="shrink-0 border-b border-line"
      />

      {source === 'live' && (run.iteration || run.status === 'completed') && <VersionIteration key={'iteration-' + run.id} run={run} />}
      {source === 'live' && run.status === 'completed' && <SaveRunTemplate key={run.id} runId={run.id} title={run.title} />}
      <RunFocus run={run} onNode={selectNode} onView={view => {
        const next = new URLSearchParams(params);
        next.set('view', view);
        setParams(next, { replace: true });
        if (planning && view !== 'monitor') setDraftLogOpen(view === 'events');
      }} />
      <ViewBar
        value={visibleView}
        planning={planning}
        draft={Boolean(run.planDraft)}
        onChange={(view) => {
          const next = new URLSearchParams(params);
          if (view === 'graph') next.delete('view');
          else next.set('view', view);
          setParams(next, { replace: true });
          if (planning && view !== 'monitor') setDraftLogOpen(view === 'events');
        }}
        nodeCount={run.nodes.length}
        eventCount={run.events.length}
      />

      <div className={visibleView === 'monitor' ? 'run-columns run-columns-monitor' : 'run-columns'}>
        {runViews.filter(view => view !== visibleView).map(view => <div hidden role="tabpanel" key={view} id={'run-panel-' + view} aria-labelledby={'run-tab-' + view} />)}
        <div className="run-main" role="tabpanel" id={'run-panel-' + visibleView} aria-labelledby={'run-tab-' + visibleView} tabIndex={0}>
          {visibleView === 'monitor' ? (
            <div className="workspace-scroll run-monitor-scroll h-full min-h-0 outline-offset-[-2px]"
              tabIndex={0} role="region" aria-label="Agent 监控滚动区域">
              <RunMonitor key={run.id} run={run} onCall={openActivity} onNode={selectNode}
                onPlan={() => { setDraftLogOpen(false); setParams({ view: 'plan' }, { replace: true }); }}
                onEvents={() => { setDraftLogOpen(true); setParams({ view: 'events' }, { replace: true }); }}
                onDialogue={() => openPlanner()} onContext={() => {
                  contextDialog.current?.showModal();
                  setContextOpen(true);
                }} />
            </div>
          ) : run.planDraft && visibleView === 'plan' ? (
            <PlanReviewPanel key={run.planDraft.revision} runId={run.id} revision={run.planDraft.revision}
              at={run.planDraft.at} paused={run.status === 'paused'} onCommit={reload} onDiscuss={() => openPlanner()} />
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
                      ? '任务拆解已暂停。点击顶部的继续按钮重新拆解。'
                      : planFailure
                        ? failureText(planFailure)
                        : run.planCheckingAt ? '正在核对需求覆盖、依赖和验收条件。' : '正在生成任务图。Agent 输出会实时出现在下方。'}
                  </p>
                </div>
              </div>
              <div className="min-h-0 flex-1">
                <EventStream events={run.events} nodes={run.nodes} onSelectNode={selectNode} onOpenPlanner={() => openPlanner()} />
              </div>
            </div>
          ) : visibleView === 'graph' ? (
            <WorkflowCanvas key={run.id} run={run} onInspectNode={selectNode} />
          ) : visibleView === 'plan' ? (
            <RunPlanPanel run={run} live={source === 'live'} onSelectNode={selectNode} />
          ) : visibleView === 'board' ? (
            <RunBoard
              run={run}
              selectedNodeId={selectedNodeId}
              onSelectNode={selectNode}
            />
          ) : (
            <EventStream
              events={run.events}
              nodes={run.nodes}
              onSelectNode={selectNode}
              onOpenPlanner={() => openPlanner()}
            />
          )}
        </div>

        {visibleView !== 'monitor' && <aside className="run-side bg-surface" aria-label="运行侧栏">
          {/*
            「和编排器对话」是这一列里最先被看到的东西：说一句、看图上变了什么，
            是这个页面最主要的工作节奏。做成常驻按钮而不是切换页签，是因为切换
            会把概览挤走——而现在两件事可以在同一个屏幕上并存。
          */}
          <div className="shrink-0 border-b border-line p-2.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => openPlanner()}
              aria-haspopup="dialog"
              className="w-full justify-start gap-2 border-accent/25 bg-accent-soft/40 text-accent hover:border-accent/40 hover:bg-accent-soft hover:text-accent"
            >
              <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.8} />
              总控与角色对话
              <span className="ml-auto rounded-full bg-surface px-1.5 text-[10px] tabular-nums text-muted">
                {run.conversation.length}
              </span>
            </Button>
          </div>

          <div className="run-context-scroll outline-offset-[-2px]" tabIndex={0} role="region" aria-label="协作黑板与运行概览">
            <RunBlackboard key={run.id} runId={run.id} />
            <NodeInspector run={run} node={selectedNode} onSelectNode={selectNode} />
          </div>
        </aside>}
      </div>
      <dialog ref={contextDialog} className="monitor-context" aria-label="运行概览与协作黑板"
        onClose={() => setContextOpen(false)}>
        <header><h2>运行概览</h2><Button variant="ghost" size="icon" aria-label="关闭运行概览" onClick={() => contextDialog.current?.close()}>
          <X className="size-4" />
        </Button></header>
        {contextOpen && <div className="monitor-context-body">
          <RunBlackboard key={run.id} runId={run.id} />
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
        initialScope={dialogueScope}
        onClose={() => { setOrchestratorOpen(false); setFocusCall(null); }}
        // 消息落库后重读：会话、图与节点状态全部由后端派生
        onRunChanged={reload}
      />

      <NodeDetailPanel
        run={run}
        node={detailNode}
        onClose={closeDetail}
        onSelectNode={selectNode}
        onRunChanged={reload}
      />
    </div>
    </div>
  );
}
