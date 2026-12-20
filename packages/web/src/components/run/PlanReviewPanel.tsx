import { ArchiveIntegrityPanel } from './ArchiveIntegrityPanel';
import { ModelAssignmentPreview, GrantedRetry } from './ModelAssignmentPreview';
import { grantMismatch } from '../../lib/model-grants';
import { SnakeArchiveReleasePanel } from './SnakeArchiveReleasePanel';
import { WorkspacePreviewPanel } from './WorkspacePreviewPanel';
import { DeliveryReviewDesk } from './DeliveryReviewDesk';
import { ReleaseContractPanel } from './ReleaseContractPanel';
import { OpenLocalDelivery } from './OpenLocalDelivery';
import { AcceptanceMatrix } from './AcceptanceMatrix';
import { MeetingTeam } from './MeetingTeam';
import { meetingRoleMismatch, taskRole } from '../../lib/meeting-team';
import { MeetingDecisionTrace } from './MeetingDecisionTrace';
import { AcceptanceComparison } from './AcceptanceComparison';
import { analyzePlan } from './plan-analysis';
import { ArrowDown, BookOpen, Check, ChevronDown, Circle, CircleAlert, Copy, Download, Folder, Layers3, Loader2, MessageSquare, Pencil, RotateCw, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { checkLabels } from './AcceptanceCaseEditor';
import { DispatchQueue } from './DispatchQueue';
import { PlanPreflight } from './PlanPreflight';
import { confirmPlanDraft, fetchAgents, fetchBlackboard, fetchPlanDraft, retryPlanReview } from '../../lib/api';
import { cn } from '../../lib/cn';
import { AgentModelField, canSelectModel, modelLabel } from '../agents/AgentModelField';
import { RoundedSelect } from '../ui/RoundedSelect';
import { formatClock, formatDateTime } from '../../lib/format';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { PlanDraftView } from '../../types/operations';
import type { NodeType, SavedTaskFiles, TaskDeliverable, WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { Button, buttonStyles } from '../ui/Button';
import { MarkdownDocument } from '../ui/MarkdownDocument';
import { PlanDraftEditor } from './PlanDraftEditor';
import { filterTaskLayers } from './task-search';
import { NodeTimes, TaskBreakdown } from './TaskBreakdown';

interface PlanTask {
  id: string;
  title: string;
  type: NodeType;
  description: string;
  dependsOn: string[];
  files: string[];
  agentId?: string;
  agent?: string;
  meetingRoleId?: string;
  roleName?: string;
  deliverables?: TaskDeliverable[];
  acceptance?: string[];
  delivery?: SavedTaskFiles;
}

export function PlanningSteps({ phase }: { phase: 'drafting' | 'checking' | 'approval' }) {
  const current = phase === 'drafting' ? 0 : phase === 'checking' ? 1 : 2;
  return <ol className="grid grid-cols-3 gap-2 border-b border-line bg-surface px-4 py-2.5" aria-label="拆解进程">
    {['任务拆解', '核对交付与验收', '人工确认'].map((step, index) => {
      const Icon = index < current ? Check : index === current && index < 2 ? Loader2 : Circle;
      return <li key={step} aria-current={index === current ? 'step' : undefined}
        className={cn('flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-medium', index === current ? 'bg-accent-soft text-accent' : 'text-muted')}>
        <Icon className={cn('size-3.5 shrink-0', index === current && index < 2 && 'animate-spin motion-reduce:animate-none')} />
        {step}
      </li>;
    })}
  </ol>;
}

function PlanFiles({ runId, draft, directory, archive }: { runId: string; draft?: boolean; directory?: string | null; archive?: boolean }) {
  const base = '/api/runs/' + encodeURIComponent(runId);
  const specUrl = base + '/plan-files/spec.md';
  const [spec, setSpec] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  async function toggleSpec() {
    if (spec !== null) { setSpec(null); return; }
    setReading(true);
    setReadError('');
    try {
      const response = await fetch(specUrl);
      if (!response.ok) throw new Error('这条运行的规格文件暂不可读。');
      setSpec(await response.text());
    } catch (error) {
      setReadError((error as Error).message);
    } finally {
      setReading(false);
    }
  }
  return <section className="space-y-2" aria-label="已写入的规划文件">
  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2.5">
    <div className="min-w-0">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-ink"><Folder className="size-3.5 shrink-0 text-accent" />规划文件</p>
      {directory && <details className="mt-1 text-[10px] text-muted"><summary className="cursor-pointer">内部记录路径</summary><p className="break-all font-mono">{directory}</p></details>}
    </div>
    <div className="flex flex-wrap gap-1.5">
      <Button variant="secondary" size="sm" aria-expanded={spec !== null} disabled={reading} onClick={() => void toggleSpec()}>
        <BookOpen className="size-3.5" />{reading ? '正在读取…' : spec !== null ? '收起规格' : '阅读规格'}
      </Button>
      <a href={base + '/plan-files/' + (draft ? 'plan-draft.json' : 'plan.json')}
        className={buttonStyles({ size: 'sm', variant: 'secondary', className: 'font-mono text-[11px]' })}>
        <Download className="size-3" />{draft ? 'plan-draft.json' : 'plan.json'}
      </a>
      {archive && <a href={base + '/output'} className={buttonStyles({ size: 'sm', variant: 'secondary' })}><Download className="size-3.5" />导出 ZIP</a>}
    </div>
  </div>
    {readError && <p role="alert" className="text-xs text-danger">{readError}</p>}
    {spec !== null && <MarkdownDocument title="设计规格 Markdown" text={spec} filename="spec.md" downloadHref={specUrl} />}
  </section>;
}

function TaskPlan({
  runId, tasks, team, liveNodes, onDetails, directories, focusRequest, live = false,
}: {
  runId: string; tasks: PlanTask[]; team?: WorkflowRunDetail['meetingTeam'];
  liveNodes?: WorkflowNode[];
  live?: boolean;
  directories?: Record<string, {task?: string; recovery?: string}>;
  onDetails?: (id: string) => void;
  focusRequest?: {id:string};
}) {
  const plan = useMemo(() => analyzePlan(team?.length ? tasks.map(task => ({ ...task, roleName: taskRole(team, task) })) : tasks), [tasks, team]);
  const groups = useMemo(() => plan.unresolved.length ? [...plan.layers, plan.unresolved] : plan.layers, [plan]);
  const gates = tasks.filter(t => t.type === 'approval' || t.type === 'review');
  const [query, setQuery] = useState('');
  const matches = useMemo(() => filterTaskLayers(groups, query), [groups, query]);
  const labels = useMemo(() => new Map(tasks.map((task) => [task.id, task.title])), [tasks]);
  const actual = useMemo(() => new Map(liveNodes?.map((node) => [node.id, node])), [liveNodes]);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const focusId=useId();
  const requestedId=focusRequest?.id;
  useEffect(()=>{
    if(requestedId===undefined)return;
    setQuery('');
    setCollapsed(new Set());
    setOpened(previous=>new Set([...previous,requestedId]));
    const frame=requestAnimationFrame(()=>{
      const target=document.getElementById(focusId+requestedId);
      target?.scrollIntoView({block:'center',behavior:'auto'});
      target?.focus({preventScroll:true});
    });
    return()=>cancelAnimationFrame(frame);
  },[focusId,focusRequest,requestedId]);
  const fileCount = tasks.reduce((sum, task) => sum + (task.deliverables?.filter((item) => item.kind !== 'remove').length ?? 0), 0);
  const finished = liveNodes?.filter((node) => node.status === 'completed').length;

  function toggle<T>(previous: Set<T>, key: T) {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  }

  return <section aria-label="分层任务清单" className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Layers3 className="size-4 text-accent" />按依赖展开</h3>
        <p className="mt-0.5 text-[11px] text-muted">{tasks.length} 个节点 · {plan.layers.length} 个依赖层 · {fileCount} 项计划文件{finished !== undefined && ' · ' + finished + ' 个已完成'}</p>
      </div>
      <div className="flex gap-0.5">
        <Button variant="ghost" size="sm" onClick={() => { setCollapsed(new Set()); setOpened(new Set(tasks.map((task) => task.id))); }}>展开全部</Button>
        <Button variant="ghost" size="sm" onClick={() => setOpened(new Set())}>收起详情</Button>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-muted focus-within:border-accent">
        <Search aria-hidden="true" className="size-3.5 shrink-0" />
        <input type="search" aria-label="查找任务" placeholder="查找任务、负责人或文件路径" value={query} onChange={event => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent py-2 text-xs text-ink outline-none" />
      </label>
      {query.trim() && <Button size="sm" variant="ghost" onClick={() => setQuery('')}>清除筛选</Button>}
    </div>
    <details className="px-1 text-xs text-muted">
      <summary className="w-fit cursor-pointer font-medium">计划说明</summary>
      <div className="mt-2 space-y-1 rounded-lg border border-line bg-subtle/35 px-3 py-2">
      <p><strong className="text-ink">并行机会：</strong>{plan.parallelLayers ? plan.parallelLayers + ' 层包含彼此无依赖的任务' : '无多任务并行层'}。依赖满足后才有机会同时执行，不代表已启动；实际还受并发上限、审批和文件冲突约束。</p>
      <p><strong className="text-ink">审查与审批：</strong>{gates.length ? gates.map(t => t.title).join('、') : '此图未单列审查或审批节点'}。</p>
      <p><strong className="text-ink">验收证据：</strong>展开任务可对照验收条件、计划交付及已记录的文件；有文件不等于验收通过。</p>
      </div>
    </details>
    {plan.unresolved.length > 0 && <p role="alert" className="text-warning">有 {plan.unresolved.length} 项无法确定顺序。{plan.missing.length ? '引用了不存在的节点：' + plan.missing.join('、') : '请检查循环依赖或重复编号。'}</p>}
    {query.trim() && <p role="status" className="text-xs text-muted">{matches.length ? '匹配 ' + matches.reduce((sum, layer) => sum + layer.tasks.length, 0) + ' 项任务' : '没有匹配的任务。试试任务名称、负责人或文件名。'}</p>}
    {matches.map(({ tasks: group, index }) => {
      const shown = !collapsed.has(index);
      const layerId = focusId + '-layer-' + index;
      const fullCount = groups[index]?.length ?? group.length;
      return <div key={index} className="overflow-hidden rounded-xl border border-line bg-surface">
        <button type="button" data-plan-layer={index + 1} aria-expanded={shown} aria-controls={layerId}
          onClick={() => setCollapsed((current) => toggle(current, index))} className="plan-layer-heading">
          <span className="plan-layer-icon"><Layers3 className="size-3.5" aria-hidden="true" /></span>
          <span className="plan-layer-title">{index === plan.layers.length ? '依赖待修正' : '依赖层 ' + (index + 1)}</span>
          <span className="plan-layer-count">{group.length < fullCount ? group.length + ' / ' + fullCount : group.length} 项任务</span>
          <ChevronDown aria-hidden="true" className={cn('size-4 text-muted transition-transform motion-reduce:transition-none', !shown && '-rotate-90')} />
        </button>
        <div id={layerId} hidden={!shown} className="divide-y divide-line border-t border-line">
          {shown && group.map((task) => {
            const node = actual.get(task.id);
            const meta = nodeTypeMeta[task.type];
            const status = node && nodeStatusMeta[displayNodeStatus(node)];
            const expanded = opened.has(task.id);
            return <article key={task.id} className={cn(expanded && 'bg-accent-soft/15')}>
              <button id={focusId+task.id} data-plan-task={task.id} type="button" aria-expanded={expanded} onClick={() => setOpened((current) => toggle(current, task.id))}
                className="plan-task-row">
                <span className={cn('grid size-8 shrink-0 place-items-center rounded-lg', meta.tile)} title={meta.label}><meta.icon className="size-4" aria-hidden="true" /></span>
                <span className="min-w-0">
                  <span className="block break-words text-sm font-semibold text-ink">{task.title}</span>
                  <span className="sr-only">，{meta.label}节点</span>
                  {task.type === 'approval' ? <span className="plan-task-owner">人工审批</span> :
                    (task.agent || task.agentId || task.type === 'route') && <span className="plan-task-owner" title={task.agent || task.agentId}>
                      {task.roleName && <span data-meeting-role-id={task.meetingRoleId}>{task.roleName} · </span>}
                      {task.type === 'route' ? '编排器' : task.agent || task.agentId}
                    </span>}
                </span>
                <span className="plan-task-state">
                  {status && <span className={status.text}>{status.label}</span>}
                  <ChevronDown aria-hidden="true" className={cn('size-3.5 text-muted transition-transform motion-reduce:transition-none', !expanded && '-rotate-90')} />
                </span>
              </button>
              {expanded && <div className="run-plan-rail space-y-2.5">
                {node && <NodeTimes node={node} />}
                {node?.failureReason && <p className="break-words rounded bg-red-50 px-2 py-1.5 text-xs text-danger">{node.failureReason}</p>}
                <TaskBreakdown directories={directories?.[task.id]} task={task} runId={runId} dependencies={labels} onSelectNode={onDetails} />
                {live && node?.type === 'implement' && node.status === 'completed' && node.publishedCommit &&
                  (!node.delivery || node.delivery.files.some(f => f.path === 'index.html' && f.bytes > 0)) &&
                  <WorkspacePreviewPanel runId={runId} nodeId={task.id} commit={node.publishedCommit} revision={node.delivery?.revision} />}
                {onDetails && <Button size="sm" variant="secondary" onClick={() => onDetails(task.id)}>打开节点记录</Button>}
              </div>}
            </article>;
          })}
        </div>
      </div>;
    })}
  </section>;
}

function FrozenCases({cases}:{cases?:WorkflowRunDetail['acceptanceCases']}){
  if(!cases?.length)return null;
  return <details data-frozen-acceptance-cases className="rounded-xl border border-line bg-surface p-3">
        <summary className="cursor-pointer text-sm font-semibold">已冻结的验收用例 · {cases.length}</summary>
        <ul className="mt-2 space-y-1.5 text-xs">{cases.map(test=><li key={JSON.stringify([test.path,test.field])}
          className="rounded-lg bg-subtle p-2 [overflow-wrap:anywhere]">
          <strong>{test.scenario}</strong> · {test.blocking?'未通过时阻断':'仅记录'}<div className="text-muted">{test.path} · {test.check && checkLabels[test.check]+" · "}{test.field} = <code>{JSON.stringify(test.equals)}</code></div>
        </li>)}</ul>
      </details>;
}

export function PlanReviewPanel({ runId, revision, at, paused, onDiscuss, onCommit, acceptanceCases, meetingSource, supervised }: {
  supervised?: boolean;
  meetingSource?: boolean;
  acceptanceCases?:WorkflowRunDetail['acceptanceCases']; runId: string; revision: string; at: string; paused: boolean; onDiscuss: () => void; onCommit: () => void;
}) {
  const { data, loading, reload } = useApiResource(() => fetchPlanDraft(runId), null);
  const { data: board } = useApiResource(() => fetchBlackboard(runId), null);
  const [busy, setBusy] = useState(false);
  const [retryOpen, setRetryOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const plan = data?.revision === revision ? data : null;
  const checking = retrying || Boolean(plan?.retrying);
  useLiveRefresh(true, reload, { runId, refreshIntervalMs: 250,
    accepts: ({ raw }) => !raw?.type || raw.type === 'plan.checking' || raw.type === 'plan.drafted' || raw.type === 'run.paused' });
  const openIssues = plan?.verification.findings.filter((finding) => finding.severity === 'required').length ?? 0;
  const invalidRoles = Boolean(plan?.modelGrants && meetingRoleMismatch(plan.meetingTeam, plan.dag.nodes));
  const blockers=invalidRoles || Boolean(plan?.preflight?.issues.some(issue=>issue.severity==='block')) ||
    Boolean(plan && grantMismatch(plan.modelGrants, plan.dag.nodes));
  const [focusRequest,setFocusRequest]=useState<{id:string}>();

  async function retry(agentId: string, model?: string, modelSlot?: string) {
    if (!plan || busy || checking || paused || editing) return;
    setRetrying(true);
    setError('');
    try {
      await retryPlanReview(runId, revision, agentId, model, modelSlot);
      setRetryOpen(false);
      reload();
      onCommit();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '核对请求未完成。');
      reload();
    } finally { setRetrying(false); }
  }

  async function approve() {
    setBusy(true);
    setError('');
    try { await confirmPlanDraft(runId, revision); onCommit(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="flex h-full min-h-0 flex-col bg-canvas" aria-label="任务草案">
    <PlanningSteps phase="approval" />
    <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-5">
      <div className="mx-auto max-w-[980px] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-ink">任务草案</h2>
            <p className="mt-1 text-[11px] text-muted">生成于 <time dateTime={at}>{formatDateTime(at)} · {formatClock(at)}</time>{plan && ' · ' + plan.attempts + ' 次生成尝试'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" disabled={!plan || busy || checking || paused || editing} onClick={() => setEditing(true)}><Pencil className="size-3.5" />{supervised ? '检查或编辑画布' : '临时编辑'}</Button>
            <Button variant="secondary" size="sm" disabled={saving || checking} onClick={onDiscuss}><MessageSquare className="size-3.5" />补充或要求重拆</Button>
            <Button size="sm" disabled={!plan || busy || checking || paused || editing || blockers} onClick={() => void approve()}>{blockers ? '需修正阻断项' : busy ? '正在提交…' : openIssues ? (supervised ? '带待核项确认并开工' : '带待核项确认并派发') : (plan?.verification.status === 'unavailable' || plan?.verification.status === 'partial') ? (supervised ? '人工核对后开工' : '人工核对后确认并派发') : supervised ? '确认草案并开工' : '确认草案并派发'}</Button>
          </div>
        </div>
        {(error || paused) && <p role="status" className={cn('text-xs', error ? 'text-danger' : 'text-muted')}>{error || '运行已暂停，继续后可以确认草案。'}</p>}
        {plan ? <>
          {!editing && <>
            <MeetingTeam team={plan.meetingTeam} tasks={plan.dag.nodes} onNode={id => setFocusRequest({ id })} />
            {invalidRoles && <p role="alert" className="text-xs text-danger">任务与会议角色不匹配，请让 PM 重新拆解。</p>}
            {plan.modelGrants && <ModelAssignmentPreview grants={plan.modelGrants} tasks={plan.dag.nodes}
              draft onNode={id => setFocusRequest({ id })} />}
            <PlanPreflight plan={plan} onNode={id => setFocusRequest({ id })} />
            {plan.preflight?.firstDispatch && <DispatchQueue draft preview={plan.preflight.firstDispatch}
              tasks={plan.dag.nodes} onNode={id => setFocusRequest({ id })} />}
          </>}
          {meetingSource && <MeetingDecisionTrace key={runId} runId={runId} knownSource surface="plan" />}
          <FrozenCases cases={acceptanceCases} />
          <PlanFiles runId={runId} draft directory={board?.directory} />
          <Verification verification={plan.verification} tasks={plan.dag.nodes} />
          {plan.verification.status === 'unavailable' &&
            <section className="space-y-3 rounded-xl border border-line bg-surface p-3.5" aria-label="恢复草案核对">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-ink">{plan.dag.nodes.length} 项草案已保存 · {checking ? '正在重新核对' : '待确认'}</p>
                <Button variant="secondary" size="sm" disabled={busy || editing || paused || checking}
                  aria-expanded={retryOpen} onClick={() => setRetryOpen(open => !open)}>
                  {checking ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
                  {checking ? '核对中…' : retryOpen ? '收起选项' : '重试核对'}
                </Button>
              </div>
              {retryOpen && (plan.modelGrants
                ? <GrantedRetry key={plan.revision} grants={plan.modelGrants} disabled={checking || paused || editing || busy} onRetry={retry} />
                : <PlanCheckRetry plan={plan} disabled={checking || paused || editing || busy} onRetry={retry} />)}
            </section>}
          {editing ? <PlanDraftEditor key={plan.revision} runId={runId} plan={plan}
            onCancel={() => setEditing(false)} onSaving={setSaving} onSaved={() => { setEditing(false); onCommit(); reload(); }} />
            : <TaskPlan team={plan.meetingTeam} runId={runId} tasks={plan.dag.nodes} focusRequest={focusRequest} />}
        </> : <div className="py-6 text-xs text-muted">{loading ? '正在读取草案…' : <Button size="sm" variant="secondary" onClick={reload}>重读草案</Button>}</div>}
      </div>
    </div>
  </section>;
}

function PlanCheckRetry({ plan, disabled, onRetry }: {
  plan: PlanDraftView; disabled: boolean; onRetry: (agentId: string, model?: string) => Promise<void>;
}) {
  const { data, loading } = useApiResource(fetchAgents, null);
  const agents = (data ?? []).filter(agent => agent.enabled && agent.availability !== 'missing');
  const [selected, setSelected] = useState(plan.verification.agentId);
  const [model, setModel] = useState(plan.verification.model ?? '');
  const agent = agents.find(entry => entry.id === selected);
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (!disabled && agent) void onRetry(agent.id, canSelectModel(agent) && model ? model : undefined);
  }}>
    <p className="text-xs text-muted">只核对这份草案，不重新拆解。核对完成后仍由你确认是否派发。</p>
    {plan.verification.model && <p className="text-xs text-muted">上次模型：{modelLabel(plan.verification.model)}</p>}
    <div className="grid gap-2 sm:grid-cols-2">
      <RoundedSelect aria-label="核对 Agent" disabled={disabled || loading} value={agent?.id ?? ''}
        onChange={event => { setSelected(event.target.value); setModel(''); }}>
        <option value="">{loading ? '正在读取 Agent…' : agents.length ? '选择核对 Agent' : '没有可用的 Agent'}</option>
        {agents.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </RoundedSelect>
      {canSelectModel(agent) && <AgentModelField label="核对模型" agent={agent} value={model} onChange={setModel}
        workspaceRoot={plan.workspaceRoot} disabled={disabled} />}
    </div>
    <Button size="sm" type="submit" disabled={disabled || !agent}>开始核对</Button>
  </form>;
}

function Verification({ verification, tasks }: { verification: PlanDraftView['verification']; tasks: PlanTask[] }) {
  const required = verification.findings.some((finding) => finding.severity === 'required');
  const coverage = verification.coverage;
  const needsAttention = required || verification.status !== 'checked' || Boolean(coverage?.excerpt);
  const Icon = needsAttention ? CircleAlert : Check;
  const labels = new Map(tasks.map((task) => [task.id, task.title]));
  return <details open={needsAttention} className="group rounded-xl border border-line bg-surface">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 text-xs font-semibold text-ink">
      <Icon className={cn('size-4', needsAttention ? 'text-warning' : 'text-success')} />
      核对结果
      <span className="font-normal text-muted">{verification.status === 'manual' ? '人工修改 · 已重新校验'
        : verification.status === 'unavailable' ? '交叉核对未完成'
        : verification.status === 'partial' ? coverage ? `部分核对 ${coverage.includedNodeIds.length}/${coverage.includedNodeIds.length + coverage.omittedNodeIds.length}` : '部分核对'
        : coverage?.excerpt ? '已核对输入节录 · ' + verification.findings.length + ' 条反馈'
        : '已交叉核对 · ' + verification.findings.length + ' 条反馈'}</span>
      <ChevronDown className="ml-auto size-3.5 -rotate-90 text-muted group-open:rotate-0" />
    </summary>
    <div className="space-y-2 border-t border-line px-3.5 py-2.5 text-xs leading-5 text-muted">
      <p>结构、依赖、环路和并行范围已校验。</p>
      <p className="break-words text-ink">{verification.summary}</p>
      {coverage && coverage.omittedNodeIds.length > 0 && <details>
        <summary className="cursor-pointer text-warning">查看未纳入核对的 {coverage.omittedNodeIds.length} 项任务</summary>
        <p className="mt-1">这些任务因输入预算未送给核对 Agent，需人工核对。</p>
        <ul className="list-disc pl-5">
          {coverage.omittedNodeIds.map((id) => <li key={id}>{labels.get(id) ?? id}</li>)}
        </ul>
      </details>}
      {verification.findings.length > 0 && <ul className="space-y-1">
        {verification.findings.map((finding, index) => <li key={index} className="rounded-md bg-subtle px-2 py-1.5">
          <strong className={finding.severity === 'required' ? 'text-warning' : 'text-ink'}>{finding.severity === 'required' ? '待修正' : '建议'}</strong> {finding.text}
          {finding.nodeIds.length > 0 && <span className="mt-0.5 block text-[11px]">{finding.nodeIds.map((id) => labels.get(id) ?? id).join(' · ')}</span>}
        </li>)}
      </ul>}
    </div>
  </details>;
}

export function RunPlanPanel({ run, live, onSelectNode }: { run: WorkflowRunDetail; live: boolean; onSelectNode: (id: string) => void }) {
  const { data: board, source, reload } = useApiResource(() => live ? fetchBlackboard(run.id) : Promise.resolve(null), null);
  useLiveRefresh(source === 'live', reload, { runId: run.id, refreshIntervalMs: 700 });
  const integration = run.nodes.filter((node) => node.type === 'route' && node.delivery)
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0];
  const [copyNotice, setCopyNotice] = useState('');
  const outputDirectory = board?.resultDirectory ?? board?.deliveryDirectory;
  async function copyDirectory() {
    if (!outputDirectory) return;
    try {
      await navigator.clipboard.writeText(outputDirectory);
      setCopyNotice('已复制');
    } catch {
      setCopyNotice('请手动选中路径复制');
    }
  }
  return <section className="workspace-scroll h-full bg-canvas p-4 sm:p-5" aria-label="任务拆解" tabIndex={0}>
    <div className="mx-auto max-w-[980px] space-y-3">
      <h2 className="text-xl font-semibold tracking-tight text-ink">任务拆解</h2>
      <MeetingTeam team={run.meetingTeam} tasks={run.nodes} onNode={onSelectNode} />
      {run.modelGrants && <ModelAssignmentPreview grants={run.modelGrants} tasks={run.nodes} onNode={onSelectNode} />}
      {run.dispatchQueue && <DispatchQueue preview={run.dispatchQueue} tasks={run.nodes} onNode={onSelectNode} />}
      {outputDirectory && <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/65 px-3.5 py-2.5 text-xs">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 font-semibold text-emerald-800"><ArrowDown className="size-3.5" />
            {board?.resultDirectory ? '成品目录 · ' + (integration?.delivery?.fileCount ?? 0) + ' 个文件' : '本次运行的文件目录'}
          </p>
          {board?.resultDirectory ?
            <details className="mt-1 text-[11px] text-emerald-900"><summary className="cursor-pointer">本地保存路径</summary><p className="select-all break-all font-mono">{outputDirectory}</p></details> :
            <p className="mt-1 select-all break-all font-mono text-[10px] text-emerald-900">{outputDirectory}</p>}
          {!board?.resultDirectory && <p className="mt-1 text-emerald-800">此目录按节点归档交付文件和恢复草稿。集成通过后会另外生成完整成品。</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="text-[10px] text-emerald-800" role="status">{copyNotice}</span>
          {board?.resultDirectory&&integration?.delivery&&<OpenLocalDelivery runId={run.id} revision={integration.delivery.revision} path={outputDirectory}/>}
          <Button size="sm" variant="secondary" onClick={() => void copyDirectory()}><Copy className="size-3.5" />复制路径</Button>
        </div>
      </div>}
      {(board?.directory || board?.hasOutput) && <PlanFiles runId={run.id} directory={board?.directory} archive={board?.hasOutput} />}
      {run.applicationGate && <p className="break-all rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs leading-5 text-muted">
        <strong className="text-ink">应用源码 · </strong>
        {integration?.delivery?.application?.revision === integration?.delivery?.revision && integration?.delivery?.application
          ? <>集成版本已核对入口 <code>{integration.delivery.application.entry}</code>。这里只检查源码结构，不代表启动或业务验收通过。</>
          : '等待集成核对入口与实际源码。仅交付文档无法完成。'}
      </p>}
      {live && integration?.delivery && <ArchiveIntegrityPanel key={run.id + ':' + integration.delivery.revision}
        runId={run.id} revision={integration.delivery.revision} />}
      {live && integration?.delivery && (run.artifactExpectation || !!run.acceptanceCases?.length || run.iteration) &&
        <ReleaseContractPanel key={run.id + ':' + integration.delivery.revision} runId={run.id}
          revision={integration.delivery.revision} hasBaseline={!!run.iteration} />}
      {live && board?.releaseGate?.eligible && (integration || board.releaseGate.status !== 'disabled') && <SnakeArchiveReleasePanel key={run.id} runId={run.id} gate={board.releaseGate} reload={reload} />}
      <DeliveryReviewDesk key={run.id} run={run} live={live}
        fixedBehaviorRevision={board?.releaseGate?.eligible ? integration?.delivery?.revision : undefined} />
      {live && (run.sourceMeetingId || run.sourceMeetingIds?.length) ? <MeetingDecisionTrace key={run.id} runId={run.id} knownSource surface="plan" /> : null}
      {live ? <AcceptanceMatrix run={run} /> : <FrozenCases cases={run.acceptanceCases} />}
      {live && run.iteration && <AcceptanceComparison key={run.id} run={run} />}
      <TaskPlan team={run.meetingTeam} live={live} directories={board?.nodeDirectories} tasks={run.nodes} liveNodes={run.nodes} runId={run.id} onDetails={onSelectNode} />
    </div>
  </section>;
}
