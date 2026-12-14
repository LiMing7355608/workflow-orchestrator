import { RoundedSelect } from '../components/ui/RoundedSelect';
import { MeetingDecisionDesk } from '../components/meetings/MeetingDecisionDesk';
import '../components/meetings/meeting-workspace.css';
import { ArrowDown, ArrowLeft, ArrowUpRight, FastForward, MessageCircle, Pause, Play, Plus, Settings2, UsersRound } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { modelLabel } from '../components/agents/AgentModelField';
import { DeleteMeetingButton } from '../components/meetings/DeleteMeetingButton';
import { FocusedReviewPanel, MeetingTaskPlan, phaseTitles } from '../components/meetings/FocusedReviewPanel';
import { MeetingAdjudication } from '../components/meetings/MeetingAdjudication';
import { MeetingEditor, inputStyle } from '../components/meetings/MeetingEditor';
import { isMeetingHost, MeetingFlow, type MeetingSpeaker } from '../components/meetings/MeetingFlow';
import { MeetingReview } from '../components/meetings/MeetingReview';
import { MeetingRunProgress } from '../components/meetings/MeetingRunProgress';
import { MeetingBriefPanel, MeetingMembers } from '../components/meetings/MeetingWorkspacePanels';
import { inMeetingQueue, meetingQueueLink, meetingWindow, type MeetingQueue } from '../components/meetings/meeting-records';
import { meetingTimeline } from '../components/meetings/meeting-timeline';
import { AgentAvatar, agentTone } from '../components/agents/AgentIdentity';
import { ReasoningBadge } from '../components/agents/ReasoningBadge';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { MarkdownDocument, MarkdownText } from '../components/ui/MarkdownDocument';
import { ReadableReply } from '../components/ui/ReadableReply';
import { ConfirmDialog, Notice, PageHeading, PanelHeading, SearchControl, WorkspaceTabs } from '../components/ui/Workspace';
import { createMeeting, decideMeetingTurn, fetchAgents, fetchInterview, fetchMeeting, fetchMeetings, fetchRuntime, inviteMeetingMember, meetingAction, sendMeetingNote, previewMeetingDraft, startMeetingExecution, updateMeeting } from '../lib/api';
import { cn } from '../lib/cn';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { usePageTitle } from '../lib/use-page-title';
import type { AgentProfile } from '../types/agent';
import type { AgentInterval, InterviewView, MeetingSettings, MeetingSummary, MeetingView } from '../types/operations';

const statuses: Record<MeetingSummary['status'], string> = {
  draft: '待讨论', organizing: '正在分配角色', running: '进行中', paused: '已暂停', failed: '失败', complete: '已有方案',
};
const formatTime = (at: string) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
const specLink = (id: string) => '/new?spec=' + id;
const rooms = [{ id: 'discussion', label: '讨论时间线' }, { id: 'review', label: '方案与复核' }, { id: 'adjudication', label: '人工裁决' }, { id: 'flow', label: '协作编排' }] as const;
type RoomTab = (typeof rooms)[number]['id'];

export function MeetingsPage() {
  usePageTitle('会议协作');
  const { meetingId } = useParams();
  const [query] = useSearchParams();
  const sourceSpecId = query.get('spec');
  const { data: catalogue } = useApiResource(fetchAgents, []);
  const { data: runtime } = useApiResource(fetchRuntime, null);
  const agents = useMemo(() => catalogue.filter((agent) => agent.enabled && agent.availability !== 'missing')
    .sort((a, b) => Number(b.availability === 'ready') - Number(a.availability === 'ready')), [catalogue]);

  return <div className="studio-page space-y-4">
    {runtime?.runner === 'mock' && <Notice tone="warning">当前使用回放模式。</Notice>}
    {meetingId ? <MeetingRoom key={meetingId} id={meetingId} agents={agents} /> :
      <MeetingIndex key={sourceSpecId ?? 'all'} agents={agents} sourceSpecId={sourceSpecId}
        canBrowse={Boolean(runtime?.canPickDirectory)} directory={runtime?.defaultWorkspaceRoot ?? undefined} />}
  </div>;
}

function meetingBrief(spec: InterviewView): MeetingSettings {
  const title = spec.idea.split('\n')[0]!.slice(0, 56) + ' · 规格讨论';
  const questions = spec.rounds.at(-1)?.questions.map((question) => '• ' + question.title + ' · ' + question.question).join('\n');
  const agenda = [spec.idea, questions && '待讨论的问题\n' + questions].filter(Boolean).join('\n\n').slice(0, 8000);
  return { title, agenda, host: { agentId: spec.agentId, model: spec.model }, mode: 'auto', roles: [] };
}

function MeetingIndex({ agents, sourceSpecId, canBrowse, directory }: {
  agents: AgentProfile[]; sourceSpecId: string | null; canBrowse: boolean; directory?: string;
}) {
  const { data: records, loading, connected, reload, refresh } = useLiveSnapshot(() => fetchMeetings(undefined, sourceSpecId ?? undefined));
  useLiveRefresh(connected, refresh, { refreshIntervalMs: 700, accepts: ({ raw }) => !raw?.type || raw.type === 'meeting.updated' });
  const meetings = records ?? [];
  const [spec, setSpec] = useState<InterviewView | null>();
  useEffect(() => {
    if (!sourceSpecId) return;
    const controller = new AbortController();
    void fetchInterview(sourceSpecId, null, controller.signal).then((next) => {
      if (!controller.signal.aborted) setSpec(next);
    });
    return () => controller.abort();
  }, [sourceSpecId]);
  const [creating, setCreating] = useState(Boolean(sourceSpecId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [queue, setQueue] = useState<MeetingQueue>('all');
  const navigate = useNavigate();
  const candidates = meetings.filter((room) => (!status || room.status === status) && room.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  const queueItems = [
    { key: 'all', label: '全部会议', total: candidates.length },
    { key: 'decision', label: '待人工裁决', total: candidates.filter((r) => inMeetingQueue(r, 'decision')).length },
    { key: 'stale', label: '方案待更新', total: candidates.filter((r) => inMeetingQueue(r, 'stale')).length },
  ] as const;
  const filtered = candidates.filter((room) => inMeetingQueue(room, queue));

  async function create(settings: MeetingSettings, workspaceRoot: string) {
    setBusy(true);
    setError('');
    try {
      const room = await createMeeting({ ...settings, workspaceRoot, sourceSpecId: sourceSpecId ?? undefined });
      if (settings.mode === 'auto') await meetingAction(room.id, 'organize').catch(() => {});
      navigate('/meetings/' + room.id);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <>
    <PageHeading title={sourceSpecId ? '规格协作会议' : '会议协作'} detail="组织成员、跟踪讨论与查阅历史决策。"
      eyebrow={sourceSpecId && <Link className="inline-flex items-center gap-1 text-accent hover:underline" to={specLink(sourceSpecId)}>
          <ArrowLeft className="size-3.5" />规格访谈
        </Link>} actions={!creating && <Button onClick={() => setCreating(true)}><Plus className="size-4" />新建会议</Button>} />
    {sourceSpecId && !spec && <p className="text-xs text-muted">{spec === undefined ? '正在读取关联规格…' : '无法读取关联规格。'}</p>}
    {creating && (!sourceSpecId || spec) && <section className="meeting-compose-shell" aria-label="新建会议">
      <div className="meeting-compose-intro">
        <span className="meeting-compose-intro-mark"><UsersRound className="size-5" aria-hidden="true"/></span>
        <div><h2>新建会议</h2><p>先明确想讨论的问题和要做的决定，再安排谁来参与。</p></div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <MeetingEditor agents={agents} canBrowse={canBrowse} directory={spec?.workspaceRoot ?? directory} fixedDirectory={Boolean(spec)}
        prefill={spec ? meetingBrief(spec) : undefined} busy={busy} onSave={create} onCancel={() => setCreating(false)} />
    </section>}
    {!creating && <Card className="divide-y divide-line" aria-label="会议记录">
      <div className="studio-toolbar !border-b-0">
        <SearchControl label="搜索会议名称" value={query} onChange={setQuery} />
        <RoundedSelect className="studio-control text-xs" aria-label="会议状态" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </RoundedSelect>
        {(query || status || queue !== 'all') && <Button size="sm" variant="ghost" className="ml-auto"
          onClick={() => { setQuery(''); setStatus(''); setQueue('all'); }}>清除筛选</Button>}
      </div>
      <div className="meeting-queue" role="group" aria-label="按待办筛选会议">
        {queueItems.map((item) => <button key={item.key} type="button" aria-pressed={queue === item.key}
          onClick={() => setQueue(item.key)}>{item.label}<span>{records ? item.total : '—'}</span></button>)}
      </div>
      {deleteError && <Notice tone="error">{deleteError}</Notice>}
      {!records && !loading ? <div role="status" className="flex flex-wrap items-center gap-3 p-5 text-sm text-muted">
        暂时无法读取会议记录。
        <Button variant="secondary" size="sm" onClick={refresh} data-meeting-retry>重新读取</Button>
      </div> : !filtered.length && <p className="p-5 text-sm text-muted">{loading ? '正在读取会议…' : meetings.length ? '没有符合筛选条件的会议。' : '这里还没有会议记录。'}</p>}
      {filtered.map((room) => <div key={room.id} className="flex min-w-0 items-center gap-1 pr-2">
        <Link to={meetingQueueLink(room.id, queue)} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-subtle/50">
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink"><UsersRound className="size-4 shrink-0 text-accent" />
            <span className="[overflow-wrap:anywhere]">{room.title}</span>
          </span>
          <span className="flex flex-wrap items-center gap-2 text-[11px] text-muted"><Badge dot tone={room.status === 'complete' ? 'green' : room.status === 'failed' ? 'red' : room.status === 'running' || room.status === 'organizing' ? 'blue' : 'neutral'}>{statuses[room.status]}</Badge>{room.round > 0 && '第 ' + room.round + ' 轮'}
            {room.needsAdjudication && <Badge tone="amber">待裁决</Badge>}
            {room.reportStale ? <Badge tone="amber">方案待更新</Badge> : room.reportOutcome && <Badge tone={room.reportOutcome === 'converged' ? 'green' : 'amber'}>
              {room.reportOutcome === 'converged' ? '已达共识' : '仍有待决事项'}
            </Badge>}
            <time dateTime={room.updatedAt}>{new Date(room.updatedAt).toLocaleString('zh-CN')}</time>
          </span>
        </Link>
        <DeleteMeetingButton room={room} onDeleted={reload} onError={setDeleteError} />
      </div>)}
    </Card>}
  </>;
}

type Action = 'organize' | 'discuss' | 'summarize' | 'pause' | 'clarify';

function MeetingRoom({ id, agents }: { id: string; agents: AgentProfile[] }) {
  const navigate = useNavigate();
  const { data: room, connected, loading, reload, refresh } = useLiveSnapshot(() => fetchMeeting(id));
  useLiveRefresh(connected, refresh, { runId: id, refreshIntervalMs: 300 });
  const [picked, setPicked] = useState<string | null>(null);
  const [speaker, setSpeaker] = useState<MeetingSpeaker | null>(null);
  const [query, setQuery] = useSearchParams();
  const view: RoomTab = rooms.find(({ id: tab }) => tab === query.get('tab'))?.id ?? 'discussion';
  const showDelivery = view === 'review' && query.get('section') === 'report';
  function setView(next: RoomTab, delivery = false) {
    setQuery((previous) => {
      const params = new URLSearchParams(previous);
      params.set('tab', next);
      if (delivery) params.set('section', 'report');
      else params.delete('section');
      return params;
    }, { replace: true });
  }
  const panelId = useId();
  const discussionRef = useRef<HTMLDivElement>(null);
  const reviewRef = useRef<HTMLDivElement>(null);
  const deliveryRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [handoff, setHandoff] = useState<Awaited<ReturnType<typeof previewMeetingDraft>>>();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const inProgress = room?.status === 'running' || room?.status === 'organizing';
  const rosterReview = Boolean(room?.rosterNeedsReview && !inProgress && editing === null);
  const editingRevision = editing ?? (rosterReview ? room?.revision : undefined);
  const intervals = useMemo(() => room?.turns.map((turn) => ({ ...turn,
    agentLabel: agents.find((agent) => agent.id === turn.agentId)?.label ?? turn.agentId,
  })).reverse() ?? [], [room?.turns, agents]);
  const active = intervals.filter((turn) => turn.status === 'running' && !isMeetingHost(turn));
  useEffect(() => {
    if (!inProgress) return;
    const timer = window.setInterval(refresh, 2500);
    return () => window.clearInterval(timer);
  }, [inProgress, refresh]);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2800);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const loaded = Boolean(room);
  useEffect(() => {
    if (loaded && showDelivery) deliveryRef.current?.scrollIntoView({ block: 'nearest' });
  }, [loaded, showDelivery]);

  async function action(kind: Action) {
    setBusy(true);
    setError('');
    try { await meetingAction(id, kind); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); reload(); }
  }

  async function save(settings: MeetingSettings) {
    if (editingRevision === undefined) return;
    setBusy(true);
    setError('');
    try { await updateMeeting(id, { ...settings, revision: editingRevision }); setEditing(null); setSaved(true); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); reload(); }
  }

  async function previewDraft() {
    if (busy) return;
    setBusy(true);
    setError('');
    try { setHandoff(await previewMeetingDraft(id)); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function startExecution() {
    if (busy || !handoff) return;
    setBusy(true);
    setError('');
    try {
      const run = await startMeetingExecution(id, handoff.token);
      navigate('/runs/' + encodeURIComponent(run.id) + '?view=plan');
    } catch (failure) {
      setError((failure as Error).message);
      setHandoff(undefined);
      reload();
    } finally {
      setBusy(false);
    }
  }

  if (!room) return <Notice tone={loading ? 'loading' : 'error'}>{loading ? '正在读取会议…' : <>无法读取这场会议。<Button size="sm" variant="ghost" onClick={reload}>重新读取</Button></>}</Notice>;
  const reportUrl = '/api/meetings/' + id + '/report';
  const hasFailedCall = room.turns.some((turn) => turn.canRetry);
  const tabs = rooms.map((tab) => (tab.id === 'adjudication' && room.needsAdjudication) || (tab.id === 'flow' && hasFailedCall)
    ? { ...tab, indicator: '待处理' } : tab);
  function selectSpeaker(voice: MeetingSpeaker | null) {
    setSpeaker(voice);
    setView('discussion');
    window.requestAnimationFrame(() => discussionRef.current?.scrollIntoView({ block: 'nearest' }));
  }
  function openReview(delivery = false) {
    setView('review', delivery);
    window.requestAnimationFrame(() => {
      const target = delivery ? deliveryRef.current : reviewRef.current;
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus({ preventScroll: true });
    });
  }
  const runHandoff = room.runHandoff && <Link to={'/new?meeting=' + encodeURIComponent(id)} className={buttonStyles({ size: 'sm' })}>
    {room.runHandoff === 'trial' ? '用当前规格试运行' : '用方案新建运行'}<ArrowUpRight className="size-3.5" />
  </Link>;
  return <>
    <PageHeading title={room.title} eyebrow={<Link className="inline-flex items-center gap-1.5 font-medium text-muted hover:text-accent" to="/meetings">
      <ArrowLeft className="size-3.5" />会议协作
    </Link>} detail={<span className="flex flex-wrap items-center gap-2">
      <Badge dot tone={inProgress ? 'blue' : room.status === 'complete' ? 'green' : room.status === 'failed' ? 'red' : 'neutral'}>
        {rosterReview ? '待确认成员' : statuses[room.status]}
      </Badge>
      {room.roles.length} 位成员 · {room.focused ? phaseTitles[room.focused.phase] : '独立评审与研判'}
      {room.needsAdjudication && <Badge tone="amber">待人工裁决</Badge>}
    </span>} actions={<>
        {runHandoff}
        {room.earlyExecutionRunId ? <Link to={'/runs/' + encodeURIComponent(room.earlyExecutionRunId)}
          className={buttonStyles({ size: 'sm' })}>查看关联运行<ArrowUpRight className="size-3.5" /></Link>
          : !room.runHandoff && !room.linkedRunId && <Button size="sm" variant="secondary" disabled={busy || editing !== null}
            onClick={() => void previewDraft()}><FastForward className="size-3.5" />转为任务草案</Button>}
        {room.sourceSpecId && !room.linkedRunId && <Link to={specLink(room.sourceSpecId)}
          className={buttonStyles({ variant: 'secondary', size: 'sm' })}>返回规格访谈<ArrowUpRight className="size-3.5" /></Link>}
        {inProgress ? <Button variant="secondary" disabled={busy} onClick={() => void action('pause')}><Pause className="size-4" />暂停讨论</Button> : <>
          <Button variant="secondary" disabled={busy || editing !== null} onClick={() => setEditing(room.revision)}><Settings2 className="size-4" />编辑会议</Button>
          {room.mode === 'auto' && <Button variant="secondary" disabled={busy || editing !== null} onClick={() => void action('organize')}>
            <UsersRound className="size-4" />{room.roles.length ? '重新分配角色' : '自动分配角色'}
          </Button>}
          {room.needsAdjudication ? <Button onClick={() => setView('adjudication')}>处理人工裁决</Button> :
            !rosterReview && <Button disabled={busy || editing !== null || !room.roles.length} onClick={() => void action('discuss')}>
            <Play className="size-4" />{room.status === 'paused' ? '继续研判' : room.round ? '重新研判' : '开始研判'}
          </Button>}
        </>}
        <DeleteMeetingButton room={room} onDeleted={() => navigate('/meetings', { replace: true })} onError={setError} disabled={busy} />
    </>} />
    <ConfirmDialog confirmVariant="primary" open={Boolean(handoff)} title="确认生成任务草案" action={handoff?.replay ? '生成回放草案' : '生成草案'} busy={busy}
      onCancel={() => setHandoff(undefined)} onConfirm={() => void startExecution()}>
      {handoff && <span className="meeting-draft-preview">
        <strong className="text-ink">{handoff.title} · 第 {handoff.round} 轮</strong>
        <span className="meeting-draft-fields">
          <span>项目目录</span><span>{handoff.workspaceRoot}</span>
          <span>任务拆解</span><span>{handoff.planner}</span>
          <span>方案核对</span><span>{handoff.checker}</span>
        </span>
        <span>将暂停讨论，把议题、人工补充与评审记录写入项目。{handoff.replay ? '回放模式，不调用真实模型。' : '拆解与核对可能产生模型用量。'}</span>
        {handoff.needsAdjudication && <strong className="text-warning">仍有待裁决事项，转为草案不代表通过。</strong>}
        <span className="text-ink">草案需要你确认。确认前不会向 {handoff.implementer} 派发实施任务。</span>
      </span>}
    </ConfirmDialog>
    {(error || room.error) && <Notice tone="error">{error || room.error}</Notice>}
    {!room.focused && room.status === 'paused' && room.discussionBudget?.stopReason && !room.needsAdjudication && <Notice tone="warning">
      {room.discussionBudget.stopReason.length <= 150 ? room.discussionBudget.stopReason : <details>
        <summary className="cursor-pointer font-medium">讨论已暂停 · 查看主持判断</summary>
        <div className="mt-2 max-h-40 overflow-auto overscroll-contain"><MarkdownText text={room.discussionBudget.stopReason} /></div>
      </details>}
    </Notice>}
    {saved && <div className="studio-toast"><Notice tone="success">会议配置已保存。</Notice></div>}
    {editingRevision !== undefined && <Card className="space-y-4 p-4">
      <div>
        <h2 className="text-sm font-semibold text-ink">{rosterReview ? '确认成员与模型' : '会议设置'}</h2>
        {rosterReview && <p className="mt-1 text-xs text-muted">主持模型已拟定角色定位、职责和人格提示词。请为每个角色选择 CLI 或接口及其模型。</p>}
      </div>
      <MeetingEditor key={`${editingRevision}-${rosterReview}`} agents={agents} initial={room} directory={room.workspaceRoot} canBrowse={false}
        rosterOnly={rosterReview} busy={busy} onSave={save} onCancel={rosterReview ? undefined : () => { setError(''); setEditing(null); }} />
    </Card>}
    {view === 'discussion' && editingRevision === undefined && <MeetingDecisionDesk room={room} onReview={() => setView('review')} onAdjudicate={() => setView('adjudication')} />}
    <Card className="meeting-shell">
      <WorkspaceTabs items={tabs} active={view} onChange={setView} label="会议工作区" panel={panelId} />
      {view !== 'flow' && <nav className="meeting-jumps" aria-label="会议面板快捷定位">
        {[[ 'main', rooms.find((tab) => tab.id === view)?.label ], [ 'roster', '成员' ], [ 'brief', '议题与证据' ]].map(([target, label]) =>
          <button key={target} type="button" onClick={() => {
            const panel = document.getElementById(panelId + '-' + target);
            panel?.focus({ preventScroll: true }); panel?.scrollIntoView({ block: 'nearest' });
          }}>{label}</button>)}
      </nav>}
      <div className="meeting-workspace" data-view={view} id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${view}`}>
        {view !== 'flow' && <div className="meeting-left" id={panelId + '-roster'} tabIndex={-1} role="region" aria-label="会议成员"><MeetingMembers room={room} agents={agents} intervals={intervals} selected={speaker}
          onSelect={(voice) => { setPicked(null); selectSpeaker(voice); }} /></div>}
        <div className="meeting-main space-y-3" id={panelId + '-main'} tabIndex={-1} role="region" aria-label={rooms.find((tab) => tab.id === view)?.label}>
          <div ref={discussionRef} hidden={view !== 'discussion'}>
            <MeetingChat room={room} intervals={intervals} inProgress={inProgress} active={active.map((turn) => turn.lane ?? turn.agentLabel)} reload={reload}
              visible={view === 'discussion'} speaker={speaker} onClearSpeaker={() => { setPicked(null); setSpeaker(null); }} />
          </div>
          <div hidden={view !== 'adjudication'}>
            <MeetingAdjudication room={room} busy={busy || inProgress || editing !== null}
              clarifying={intervals.some((turn) => turn.status === 'running' && turn.title === '整理人工裁决')}
              onClarify={() => void action('clarify')} onSaved={() => { reload(); }} />
          </div>
          {view === 'flow' && <MeetingFlow room={room} catalogue={agents} intervals={intervals} speaker={speaker} picked={picked}
            onSpeaker={(voice) => { setPicked(null); selectSpeaker(voice); }}
            onDecision={async (turnId, decision) => {
              try { await decideMeetingTurn(id, turnId, decision); }
              finally { reload(); }
            }}
            onTurn={(turnId) => {
              setPicked(turnId);
              const turn = intervals.find((item) => item.id === turnId);
              if (turn?.lane) selectSpeaker(isMeetingHost(turn) ? 'host' : `role:${turn.lane}`);
            }} onReview={() => openReview()} onDelivery={() => openReview(true)} />}
          {view === 'review' && <>
            <div ref={reviewRef} tabIndex={-1}>{room.focused ? <FocusedReviewPanel room={room} onAdjudicate={() => setView('adjudication')} /> : <MeetingReview room={room} onIntervene={() => {
              if (room.needsAdjudication) { setView('adjudication'); return; }
              selectSpeaker(null);
              window.requestAnimationFrame(() => discussionRef.current?.querySelector('textarea')?.focus({ preventScroll: true }));
            }} />}</div>
            <div ref={deliveryRef} tabIndex={-1} aria-label="会议方案交付">
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-ink">开发计划书</h2>
            {runHandoff}
            {!inProgress && (!room.focused || !room.report || room.reportStale) && (room.report || room.messages.some((entry) => entry.kind === 'agent')) &&
              <Button size="sm" variant="secondary" disabled={busy || editing !== null} onClick={() => void action('summarize')}>
                {room.reportStale ? '更新完整计划书' : '生成完整计划书'}
              </Button>}
          </div>
          {room.report ? <>
            {room.reportStale && <p className="text-xs text-warning">已收到新材料，可以更新计划。</p>}
            {!room.focused && <p className="text-xs text-muted">历史摘要可继续查看。生成完整计划书后可发起 PM 交接。</p>}
            {room.reportOutcome === 'unresolved' && <p className="text-xs text-warning">有条件交付 · 请先核对待决事项与受影响任务。</p>}
            {room.focused?.plan && <MeetingTaskPlan tasks={room.focused.plan.tasks} review={room.focused} />}
            <MarkdownDocument title="开发计划书 Markdown" text={room.report} filename="solution.md" downloadHref={reportUrl} />
            <div className="flex flex-wrap gap-2">
              {room.focused?.phase === 'delivered' && <a href={'/api/meetings/' + id + '/handoff'} download
                className={buttonStyles({ variant: 'secondary', size: 'sm' })}>下载任务与决策记录</a>}
            </div>
          </> : <p className="text-xs text-muted">研判结束后，这里会保存计划书和待确认事项。</p>}
        </Card>
        </div>
            {room.linkedRunId && <MeetingRunProgress key={room.linkedRunId} id={room.linkedRunId} />}
          </>}
        </div>
        {view !== 'flow' && <div className="meeting-right" id={panelId + '-brief'} tabIndex={-1} role="region" aria-label="议题与证据"><MeetingBriefPanel room={room} onReview={() => openReview()}
          onDelivery={() => openReview(true)} onAdjudicate={() => setView('adjudication')} /></div>}
      </div>
    </Card>
  </>;
}

function MeetingChat({ room, intervals, inProgress, active, reload, visible, speaker, onClearSpeaker }: {
  room: MeetingView; intervals: AgentInterval[]; inProgress: boolean; active: string[]; reload: () => void; visible: boolean;
  speaker: MeetingSpeaker | null; onClearSpeaker: () => void;
}) {
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(80);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [readingHistory, setReadingHistory] = useState(false);
  const seen = useRef(0);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const name = speaker === 'host' ? '主持人' : speaker?.slice(5);
  const all = useMemo(() => meetingTimeline(room, intervals)
    .filter((message) => !speaker || message.speaker === speaker), [room, intervals, speaker]);
  const windowed = meetingWindow(all.length, limit, readingHistory ? seen.current : null);
  const messages = all.slice(windowed.start, windowed.end);
  useLayoutEffect(() => {
    follow.current = true; prepend.current = null; setReadingHistory(false); setLimit(80);
  }, [speaker]);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (view && prepend.current && visible) {
      view.scrollTop = prepend.current.top + view.scrollHeight - prepend.current.height;
      prepend.current = null;
    }
  }, [limit, visible]);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (visible && panel && follow.current) { panel.scrollTop = panel.scrollHeight; seen.current = all.length; }
  }, [all.length, inProgress, speaker, visible, readingHistory]);

  async function speak(interrupt: boolean, invite = false) {
    if (!note.trim() || sending) return;
    setSending(true);
    setError('');
    try {
      if (invite && speaker?.startsWith('role:')) await inviteMeetingMember(room.id, speaker.slice(5), note.trim());
      else await sendMeetingNote(room.id, note.trim(), interrupt);
      // The user may already be composing the next note when the previous POST resolves.
      setNote(current => current === note ? '' : current);
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setSending(false); reload(); }
  }

  let previousRound: number | undefined;
  return <Card className="min-w-0 overflow-hidden">
    <div className="border-b border-line px-4 py-3"><PanelHeading title={<span className="flex items-center gap-2">
      <MessageCircle className="size-4 text-accent" />{name ? name + '的会议记录' : '会议群聊'}</span>}
      actions={speaker && <Button size="sm" variant="ghost" onClick={onClearSpeaker}>查看群聊</Button>} /></div>
    <div ref={scroll} onScroll={() => {
      const view = scroll.current;
      if (!view || !visible) return;
      const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 48;
      if (follow.current) seen.current = all.length;
      follow.current = atEnd;
      if (atEnd) seen.current = all.length;
      setReadingHistory(!atEnd);
    }} className="meeting-chat-feed" role="log" aria-live={readingHistory || !visible ? 'off' : 'polite'} aria-label="会议发言" tabIndex={0}>
      {!messages.length && <p className="text-xs text-muted">{name ? '这个角色还没有发言。' : '讨论开始后，各成员的发言会出现在这里。'}</p>}
      {windowed.start > 0 && <Button size="sm" variant="secondary" onClick={() => { const feed = scroll.current;
        if (feed) prepend.current = { height: feed.scrollHeight, top: feed.scrollTop };
        if (follow.current) seen.current = all.length;
        follow.current = false; setReadingHistory(true); setLimit(limit + 80); }}>查看更早的记录</Button>}
      {messages.map((message) => {
        const divider = message.round !== undefined && message.round !== previousRound;
        if (message.round !== undefined) previousRound = message.round;
        return <div key={message.id}>
          {divider && <div className="meeting-round-divider">第 {message.round} 轮</div>}
          <div className={cn('flex items-start gap-2', message.kind === 'human' && 'flex-row-reverse')}>
            {message.kind === 'human' ? <div className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent" aria-hidden="true">{message.author.slice(0, 1)}</div> :
              <AgentAvatar agentId={message.agentId} src={message.agentLogo} label={message.author} className="meeting-chat-avatar" />}
            <article className="meeting-message" data-author={message.kind}>
              <header className={cn('meeting-message-meta', message.kind !== 'human' && 'meeting-chat-attribution agent-brand-surface')}
                data-agent-tone={message.kind !== 'human' ? agentTone(message.agentId) : undefined}>
                <span className="font-semibold text-ink">{message.author}</span>
                {message.phase && <Badge tone={message.tone ?? 'blue'}>{message.phase}</Badge>}
                {message.stance && <Badge tone={message.stance === '支持' ? 'green' : message.stance === '有异议' ? 'amber' : 'neutral'}>{message.stance}</Badge>}
                {message.model && <span className="truncate" title={message.model}>{modelLabel(message.model)}</span>}
                <ReasoningBadge value={message.reasoning} />
                <time dateTime={message.at}>{formatTime(message.at)}</time>
              </header>
              <ReadableReply text={message.text} previewAt={message.phase === '提案' || message.phase === '主持判断' ? 380 : 650}
                action={message.phase === '提案' ? '展开本轮提案' : message.phase === '主持判断' ? '展开主持判断' : '阅读全文'} />
              {Boolean(message.requestId || message.attempts) && <details className="mt-2 text-[11px] text-muted">
                <summary className="cursor-pointer">调用明细</summary>
                {message.attempts && <p>本阶段调用 {message.attempts} 次</p>}
                {message.requestId && <p className="[overflow-wrap:anywhere]">请求 ID <code>{message.requestId}</code></p>}
              </details>}
            </article>
          </div>
        </div>;
      })}
      {inProgress && <p role="status" className="text-[11px] text-accent">{[...new Set(active)].join('、') || '主持人'} 正在处理…</p>}
    </div>
    {readingHistory && <div className="meeting-follow-bar">
      <span>正在查看历史记录</span>
      <button type="button" onClick={() => {
        const feed = scroll.current;
        if (feed) { feed.scrollTop = feed.scrollHeight; feed.focus({ preventScroll: true }); }
        follow.current = true; seen.current = all.length; setReadingHistory(false);
      }}><ArrowDown size={14} aria-hidden="true" />{windowed.unread > 0 ? `查看 ${windowed.unread} 条新发言` : '回到最新发言'}</button>
    </div>}
    <form onSubmit={(event) => { event.preventDefault(); void speak(false); }} className="space-y-2 border-t border-line p-3">
      <label className="block space-y-1 text-xs font-medium text-muted"><span>向群聊发言</span>
        <textarea className={inputStyle} value={note} onChange={(event) => setNote(event.target.value)} maxLength={4000}
          rows={2} placeholder="补充条件、纠正方向或提出新问题" />
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!note.trim() || sending}>{sending ? '正在发送…' : '发送发言'}</Button>
        {inProgress && <Button type="button" size="sm" variant="secondary" disabled={!note.trim() || sending}
          onClick={() => void speak(true)}>打断并发送</Button>}
        {speaker?.startsWith('role:') && !room.rosterNeedsReview &&
          <Button type="button" size="sm" variant="secondary" disabled={!note.trim() || sending || inProgress}
            onClick={() => void speak(false, true)}>请所选成员回应</Button>}
      </div>
    </form>
  </Card>;
}
