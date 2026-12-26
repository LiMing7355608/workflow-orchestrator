import { RoundedSelect } from '../components/ui/RoundedSelect';
import { MeetingDecisionDesk } from '../components/meetings/MeetingDecisionDesk';
import { MeetingDecisionRehearsal } from '../components/meetings/MeetingDecisionRehearsal';
import '../components/meetings/meeting-workspace.css';
import { ArrowLeft, ArrowUpRight, FastForward, Pause, Play, Plus, Settings2, UsersRound } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MeetingChatTools } from '../components/meetings/MeetingChatTools';
import { readBookmark } from '../components/meetings/meeting-chat-session';
import { MeetingChat, MeetingConnection } from '../components/meetings/MeetingChat';
import { DeleteMeetingButton } from '../components/meetings/DeleteMeetingButton';
import { FocusedReviewPanel, MeetingTaskPlan, phaseTitles } from '../components/meetings/FocusedReviewPanel';
import { MeetingAdjudication } from '../components/meetings/MeetingAdjudication';
import { MeetingEditor } from '../components/meetings/MeetingEditor';
import { isMeetingHost, MeetingFlow, type MeetingSpeaker } from '../components/meetings/MeetingFlow';
import { MeetingReview } from '../components/meetings/MeetingReview';
import { MeetingRunProgress } from '../components/meetings/MeetingRunProgress';
import { MeetingBriefPanel, MeetingMembers } from '../components/meetings/MeetingWorkspacePanels';
import { inMeetingQueue, meetingQueueLink, meetingTab, meetingTabs as rooms, type RoomTab, type MeetingQueue } from '../components/meetings/meeting-records';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { reportLink } from '../lib/meeting-document';
import { MarkdownText } from '../components/ui/MarkdownDocument';
import { ConfirmDialog, Notice, PageHeading, SearchControl, WorkspaceTabs } from '../components/ui/Workspace';
import { createMeeting, decideMeetingTurn, fetchAgents, fetchInterview, fetchMeeting, fetchMeetings, fetchRuntime, meetingAction, previewMeetingDraft, startMeetingExecution, updateMeeting } from '../lib/api';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { usePageTitle } from '../lib/use-page-title';
import type { AgentProfile } from '../types/agent';
import type { InterviewView, MeetingSettings, MeetingSummary } from '../types/operations';

const statuses: Record<MeetingSummary['status'], string> = {
  draft: '待讨论', organizing: '正在分配角色', running: '进行中', paused: '已暂停', failed: '失败', complete: '已有方案',
};
const specLink = (id: string) => '/new?spec=' + id;

export function MeetingsPage() {
  usePageTitle('会议协作');
  const { meetingId } = useParams();
  const [query] = useSearchParams();
  const sourceSpecId = query.get('spec');
  const { data: catalogue } = useApiResource(fetchAgents, []);
  const { data: runtime } = useApiResource(fetchRuntime, null);
  const agents = useMemo(() => catalogue.filter((agent) => agent.enabled && agent.availability !== 'missing')
    .sort((a, b) => Number(b.availability === 'ready') - Number(a.availability === 'ready')), [catalogue]);

  return <div className={"studio-page space-y-4" + (meetingId ? " meeting-room-page" : "")}>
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
    <PageHeading title={sourceSpecId ? '规格协作会议' : '会议协作'}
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
  const { data: room, connected, loading, reload, refresh, stale, lastSuccessAt } = useLiveSnapshot(() => fetchMeeting(id), { retainOnError: true });
  useLiveRefresh(connected, refresh, { runId: id, refreshIntervalMs: 300 });
  const [picked, setPicked] = useState<string | null>(null);
  const [speaker, setSpeaker] = useState<MeetingSpeaker | null>(() => readBookmark(id)?.speaker ?? null);
  const [query, setQuery] = useSearchParams();
  const view = meetingTab(query.get('tab'), query.get('section'), room);
  function setView(next: RoomTab) {
    setQuery((previous) => {
      const params = new URLSearchParams(previous);
      params.set('tab', next);
      params.delete('section');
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
  useEffect(() => {
    if (!inProgress || stale) return;
    const timer = window.setInterval(refresh, 2500);
    return () => window.clearInterval(timer);
  }, [inProgress, stale, refresh]);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2800);
    return () => window.clearTimeout(timer);
  }, [saved]);
  // A confirmation preview must be requested again after a failed room read.
  useEffect(() => { if (stale) setHandoff(undefined); }, [stale]);

  async function action(kind: Action) {
    if (busy || stale) return;
    setBusy(true);
    setError('');
    try {
      await meetingAction(id, kind);
      if (kind === 'discuss') { setSpeaker(null); setPicked(null); setView('discussion'); }
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); reload(); }
  }

  async function save(settings: MeetingSettings) {
    if (busy || stale || inProgress || editingRevision === undefined) return;
    setBusy(true);
    setError('');
    try {
      await updateMeeting(id, { ...settings, revision: editingRevision });
      setEditing(null);
      setSaved(true);
      setSpeaker(null);
      setPicked(null);
      if (settings.roles.length) setView('discussion');
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); reload(); }
  }

  async function previewDraft() {
    if (busy || stale) return;
    setBusy(true);
    setError('');
    try { setHandoff(await previewMeetingDraft(id)); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function startExecution() {
    if (busy || stale || !handoff) return;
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
  // Old bookmarks open the same document as the left navigation, never a second reader.
  if (query.get('tab') === 'plan') return <Navigate replace to={room.report
    ? reportLink(id) : '/meetings/' + encodeURIComponent(id) + '?tab=delivery'} />;
  const openPlan = () => navigate(reportLink(id));
  const hasFailedCall = room.turns.some((turn) => turn.canRetry);
  const tabs = rooms.map((tab) => (tab.id === 'adjudication' && room.needsAdjudication) || (tab.id === 'flow' && hasFailedCall) ||
    (tab.id === 'roles' && (room.rosterNeedsReview || editing !== null)) || (tab.id === 'delivery' && room.reportStale)
    ? { ...tab, indicator: '待处理' } : tab);
  function selectSpeaker(voice: MeetingSpeaker | null) {
    setSpeaker(voice);
    setView('discussion');
    window.requestAnimationFrame(() => discussionRef.current?.scrollIntoView({ block: 'nearest' }));
  }
  function openReview(delivery = false) {
    setView(delivery ? 'delivery' : 'review');
    window.requestAnimationFrame(() => {
      const target = delivery ? deliveryRef.current : reviewRef.current;
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus({ preventScroll: true });
    });
  }
  const blocked = stale || busy || editingRevision !== undefined;
  const singleColumn = view === 'discussion' || view === 'roles' || view === 'flow' || view === 'delivery';
  const runHandoff = !stale && room.runHandoff && <Link to={'/new?meeting=' + encodeURIComponent(id)} className={buttonStyles({ size: 'sm' })}>
    {room.runHandoff === 'trial' ? '用当前规格试运行' : '用方案新建运行'}<ArrowUpRight className="size-3.5" />
  </Link>;
  const draft = room.earlyExecutionRunId ? <Link to={'/runs/' + encodeURIComponent(room.earlyExecutionRunId)}
    className={buttonStyles({ variant: 'secondary', size: 'sm' })}>查看关联运行<ArrowUpRight className="size-3.5" /></Link>
    : !room.runHandoff && !room.linkedRunId && <Button size="sm" variant="secondary" disabled={blocked}
      onClick={() => void previewDraft()}><FastForward className="size-3.5" />转为任务草案</Button>;
  const rolesNeeded = editingRevision !== undefined || !room.roles.length;
  const runningAction = !stale && (inProgress ?
    <Button variant="secondary" disabled={busy} onClick={() => void action('pause')}><Pause className="size-4" />暂停讨论</Button> :
    rolesNeeded ? view !== 'roles' && <Button onClick={() => setView('roles')}><UsersRound className="size-4" />
      {editingRevision !== undefined ? '确认成员配置' : '分配角色'}</Button> :
    room.needsAdjudication ? view !== 'adjudication' && <Button onClick={() => setView('adjudication')}>处理人工裁决</Button> :
    <Button variant={room.report && !room.reportStale && room.status !== 'paused' ? 'secondary' : 'primary'} disabled={busy} onClick={() => void action('discuss')}>
      <Play className="size-4" />{room.status === 'paused' || room.reportStale ? '继续研判' : room.round ? '重新研判' : '开始研判'}
    </Button>);
  const pinAction = !stale && !rolesNeeded && !inProgress && !room.needsAdjudication &&
    (room.status === 'paused' || Boolean(room.round && room.reportStale));
  return <>
    <PageHeading title={room.title} eyebrow={<Link className="inline-flex items-center gap-1.5 font-medium text-muted hover:text-accent" to="/meetings">
      <ArrowLeft className="size-3.5" />会议协作
    </Link>} detail={<span className="flex flex-wrap items-center gap-2">
      <Badge tone={stale ? 'amber' : inProgress ? 'blue' : room.status === 'complete' ? 'green' : room.status === 'failed' ? 'red' : 'neutral'}>
        {stale ? '上次记录' : rosterReview ? '待确认成员' : statuses[room.status]}
      </Badge>
      {room.roles.length + 1} 位成员{room.round > 0 && ' · 第 ' + room.round + ' 轮'}{room.focused && ' · ' + phaseTitles[room.focused.phase]}
      {room.needsAdjudication && <Badge tone="amber">待人工裁决</Badge>}
    </span>} actions={<>
      <MeetingConnection stale={stale} lastSuccessAt={lastSuccessAt} reload={reload} />
      {!pinAction && runningAction}
    </>} />
    {stale && <div data-meeting-stale>
      <Notice tone="warning">暂时无法更新会议，以下为上次读取的记录。草稿仍在，恢复前不会发送。
        <Button size="sm" variant="ghost" data-meeting-retry onClick={reload}>重新读取</Button>
      </Notice>
    </div>}
    <ConfirmDialog confirmVariant="primary" open={!stale && Boolean(handoff)} title="确认生成任务草案" action={handoff?.replay ? '生成回放草案' : '生成草案'} busy={busy}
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
    {pinAction && <div className="meeting-resume">
      <span>{room.reportStale ? '会议内容已更新，等待重新研判' : '讨论已暂停'}</span>
      {runningAction}
    </div>}
    <Card className="meeting-shell">
      <WorkspaceTabs items={tabs} active={view} onChange={setView} label="会议工作区" panel={panelId} />
      {!singleColumn && <nav className="meeting-jumps" aria-label="会议面板快捷定位">
        {[[ 'main', rooms.find((tab) => tab.id === view)?.label ], [ 'roster', '成员' ], [ 'brief', '议题与证据' ]].map(([target, label]) =>
          <button key={target} type="button" aria-controls={panelId + '-' + target}
            onClick={() => {
            window.requestAnimationFrame(() => {
              const panel = document.getElementById(panelId + '-' + target);
              panel?.focus({ preventScroll: true }); panel?.scrollIntoView({ block: 'nearest' });
            });
          }}>{label}</button>)}
      </nav>}
      <div className="meeting-workspace" data-view={view} id={panelId} role="tabpanel" tabIndex={0} aria-labelledby={`${panelId}-${view}`}>
        {!singleColumn && <div className="meeting-left" id={panelId + '-roster'} tabIndex={-1} role="region" aria-label="会议成员"><MeetingMembers stale={stale} room={room} agents={agents} intervals={intervals} selected={speaker}
          onSelect={(voice) => { setPicked(null); selectSpeaker(voice); }} /></div>}
        <div className="meeting-main space-y-3" id={panelId + '-main'} tabIndex={-1} role="region" aria-label={rooms.find((tab) => tab.id === view)?.label}>
          <div hidden={view !== 'roles'}>
            {(view === 'roles' || editingRevision !== undefined) && <Card className="meeting-setup">
              <header>
                <div><h2>{rosterReview ? '确认成员与模型' : editing !== null ? '会议设置' : '角色与议题'}</h2>
                  <p>{rosterReview ? '主持人已拟定职责。为每个角色选择客户端和模型，确认后再开始研判。' :
                    room.status === 'organizing' ? '主持人正在分配角色，完成后请确认成员与模型。' :
                    inProgress ? '讨论进行中，暂停后可以修改成员配置。' :
                    room.roles.length ? '核对职责与模型，保存配置不会自动开始讨论。' : '先分配角色，再开始讨论。'}</p>
                </div>
                <div className="studio-actions">
                  {!inProgress && editing === null && <Button variant={room.roles.length ? 'secondary' : 'primary'} disabled={stale || busy}
                    onClick={() => setEditing(room.revision)}><Settings2 className="size-4" />{room.roles.length ? '编辑会议' : '添加角色'}</Button>}
                  {!inProgress && room.mode === 'auto' && <Button variant="secondary" disabled={blocked} onClick={() => void action('organize')}>
                    <UsersRound className="size-4" />{room.roles.length ? '重新分配角色' : '自动分配角色'}
                  </Button>}
                  {room.sourceSpecId && !room.linkedRunId && <Link to={specLink(room.sourceSpecId)}
                    className={buttonStyles({ variant: 'secondary', size: 'sm' })}>返回规格访谈<ArrowUpRight className="size-3.5" /></Link>}
                  {!stale && <DeleteMeetingButton room={room} onDeleted={() => navigate('/meetings', { replace: true })} onError={setError} disabled={busy} />}
                </div>
              </header>
              {editingRevision !== undefined ? <MeetingEditor key={`${editingRevision}-${rosterReview}`} agents={agents} initial={room} directory={room.workspaceRoot} canBrowse={false}
                rosterOnly={rosterReview} busy={stale || busy || inProgress} onSave={save} onCancel={rosterReview ? undefined : () => { setError(''); setEditing(null); }} /> :
                <><details className="studio-disclosure"><summary className="cursor-pointer">会议议题 · {room.agenda.split('\n')[0]?.slice(0, 80)}</summary>
                  <MarkdownText text={room.agenda} />
                </details><MeetingMembers stale={stale} room={room} agents={agents} intervals={intervals} selected={speaker}
                  onSelect={(voice) => { setPicked(null); selectSpeaker(voice); }} /></>}
            </Card>}
          </div>
          <div ref={discussionRef} data-chat-panel hidden={view !== 'discussion'}>
            <MeetingChat room={room} intervals={intervals} inProgress={inProgress} stale={stale} reload={reload} onMonitor={() => setView('flow')}
              visible={view === 'discussion'} speaker={speaker} onClearSpeaker={() => { setPicked(null); setSpeaker(null); }}
              tools={<MeetingChatTools id={id} count={room.roles.length + 1} report={Boolean(room.reportOutcome && room.report?.trim())} stale={Boolean(room.reportStale)}
                pending={Boolean(room.needsAdjudication)}
                members={close => <MeetingMembers room={room} agents={agents} intervals={intervals} selected={speaker} stale={stale}
                  onSelect={voice => { close(); setPicked(null); selectSpeaker(voice); }} />}
                brief={close => <>
                  {editingRevision === undefined && <MeetingDecisionDesk room={room} onReview={() => { close(); setView('review'); }}
                    onAdjudicate={() => { close(); setView('adjudication'); }} />}
                  <MeetingBriefPanel room={room} onReview={() => { close(); openReview(); }} onDelivery={() => { close(); openPlan(); }}
                    onAdjudicate={() => { close(); setView('adjudication'); }}>
                    {draft && <div onClickCapture={close}>{draft}</div>}
                  </MeetingBriefPanel></>} />} />
          </div>
          <div hidden={view !== 'adjudication'}>
            <MeetingAdjudication room={room} busy={blocked || inProgress}
              clarifying={!stale && intervals.some((turn) => turn.status === 'running' && turn.title === '整理人工裁决')}
              onClarify={() => void action('clarify')} onSaved={() => { reload(); }} />
          </div>
          {view === 'flow' && <MeetingFlow stale={stale} room={room} catalogue={agents} intervals={intervals} speaker={speaker} picked={picked}
            onSpeaker={(voice) => { setPicked(null); selectSpeaker(voice); }}
            onDecision={async (turnId, decision) => {
              if (stale) throw new Error('请先刷新会议记录。');
              try { await decideMeetingTurn(id, turnId, decision); }
              finally { reload(); }
            }}
            onTurn={(turnId) => {
              setPicked(turnId);
              const turn = intervals.find((item) => item.id === turnId);
              if (turn?.lane) selectSpeaker(isMeetingHost(turn) ? 'host' : `role:${turn.lane}`);
            }} onReview={() => openReview()} onDelivery={() => room.report ? openPlan() : openReview(true)} />}
          {view === 'review' && <>
            <div ref={reviewRef} tabIndex={-1}>{room.focused ? <FocusedReviewPanel room={room} onAdjudicate={() => setView('adjudication')} /> : <MeetingReview room={room} onIntervene={() => {
              if (room.needsAdjudication) { setView('adjudication'); return; }
              selectSpeaker(null);
              window.requestAnimationFrame(() => discussionRef.current?.querySelector('textarea')?.focus({ preventScroll: true }));
            }} />}</div>
          </>}
          {view === 'delivery' && <>
            <div ref={deliveryRef} tabIndex={-1} aria-label="会议方案交付">
              <Card className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink">计划书交付</h2>
                  {draft}
                  {runHandoff}
                  {!inProgress && (!room.focused || !room.report || room.reportStale) && (room.report || room.messages.some((entry) => entry.kind === 'agent')) &&
                    <Button size="sm" variant="secondary" disabled={blocked} onClick={() => void action('summarize')}>
                      {room.reportStale ? '更新完整计划书' : '生成完整计划书'}
                    </Button>}
                </div>
                {room.report ? <>
                  {room.reportStale && <p className="text-xs text-warning">已收到新材料，可以更新计划。</p>}
                  {!room.focused && <p className="text-xs text-muted">历史摘要可继续查看。生成完整计划书后可发起 PM 交接。</p>}
                  {room.reportOutcome === 'unresolved' && <p className="text-xs text-warning">有条件交付 · 请先核对待决事项与受影响任务。</p>}
                  <Link to={reportLink(id)} className={buttonStyles({ variant: 'secondary' })}>
                    在项目文档中阅读计划书<ArrowUpRight className="size-3.5" aria-hidden />
                  </Link>
                  <MeetingDecisionRehearsal room={room} stale={stale} />
                  {room.focused?.plan && <details className="studio-disclosure">
                    <summary className="cursor-pointer">执行明细 · {room.focused.plan.tasks.length} 项任务与依赖</summary>
                    <MeetingTaskPlan tasks={room.focused.plan.tasks} review={room.focused} />
                  </details>}
                  <div className="flex flex-wrap gap-2">
                    {room.focused?.phase === 'delivered' && <a href={'/api/meetings/' + id + '/handoff'} download
                      className={buttonStyles({ variant: 'secondary', size: 'sm' })}>下载任务与决策记录</a>}
                  </div>
                </> : <p className="text-xs text-muted">研判结束后，这里会保存计划书和待确认事项。</p>}
              </Card>
              </div>
            {!stale && room.linkedRunId && <MeetingRunProgress key={room.linkedRunId} id={room.linkedRunId} />}
          </>}
        </div>
        {!singleColumn && <div className="meeting-right" id={panelId + '-brief'} tabIndex={-1} role="region" aria-label="议题与证据"><MeetingBriefPanel room={room} onReview={() => openReview()}
          onDelivery={openPlan} onAdjudicate={() => setView('adjudication')}>{draft}</MeetingBriefPanel></div>}
      </div>
    </Card>
  </>;
}
