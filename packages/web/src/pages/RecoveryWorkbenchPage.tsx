import { ArrowLeft, ArrowUpRight, Check, GitBranch, ListChecks, RefreshCw } from 'lucide-react';
import { useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { NodeRetryReceiptHistory } from '../components/run/NodeRetryPreview';
import { RunStatusBadge } from '../components/run/RunStatusBadge';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Notice, PageHeading } from '../components/ui/Workspace';
import { fetchRunDetailState } from '../lib/api';
import { failureFocusParams } from '../lib/failure-location';
import { validRunId } from '../lib/run-comparison';
import { RunListContext } from '../lib/run-list-source';
import { deriveRecovery, type RecoveryBlocker } from '../lib/run-recovery';
import { useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { usePageTitle } from '../lib/use-page-title';
import { displayNodeStatus, nodeStatusMeta } from '../lib/workflow-meta';
import type { WorkflowNode, WorkflowRunDetail } from '../types/workflow';
import './recovery-workbench.css';

const blocked = {
  demo: '示例回放不读取本机的恢复记录。',
  invalid: '运行链接有误，请从运行记录重新进入。',
  checking: '正在检查本地服务…',
  offline: '本地服务未连接。请在连接恢复后刷新。',
  journal: '日志待核验。此时无法可靠判断影响范围，请先核对运行事件。',
  unavailable: '这条运行已移除或未载入。请先检查运行记录和项目目录。',
  inconsistent: '运行记录不完整或与当前链接不符，请刷新后重新核对。',
  failed: '未能读取这次运行，暂时无法判断影响范围。请刷新后重试。',
  loading: '正在核对阻塞点和任务依赖…',
};
type Boundary = keyof typeof blocked;
const labels = { failed: '失败', interrupted: '已停止', approval: '待审批', retry: '退回重做' };
const tones = { failed: 'red', interrupted: 'neutral', approval: 'amber', retry: 'violet' } as const;

function BoundaryNotice({ state, id }: { state: Boundary; id?: string }) {
  return <div data-recovery-state={state}>
    <Notice tone={state === 'checking' || state === 'loading' ? 'loading' : state === 'demo' ? 'info' : 'warning'}>
      {blocked[state]}
      {state === 'journal' && id && <Link className="ml-2 text-accent underline" to={'/runs/' + encodeURIComponent(id) + '?view=events'}>查看运行事件</Link>}
    </Notice>
  </div>;
}

function nodeHref(base: string, id: string, delivery = false) {
  const params = new URLSearchParams({ node: id });
  if (delivery) params.set('section', 'delivery');
  return base + '?' + params;
}

function Evidence({ runId, base, blocker }: { runId: string; base: string; blocker: RecoveryBlocker }) {
  const { node, kind } = blocker;
  return <div className="recovery-links">
    {kind === 'failed' &&
      <Link data-recovery-failure="" to={base + '?' + failureFocusParams(new URLSearchParams(), node.id)}>
        失败证据<ArrowUpRight aria-hidden="true" />
      </Link>}
    <Link data-recovery-node="" to={nodeHref(base, node.id)}>
      {kind === 'approval' ? '审批记录' : '任务详情'}<ArrowUpRight aria-hidden="true" />
    </Link>
    {(node.type === 'implement' || node.recovery || node.delivery || node.verification) &&
      <Link data-recovery-delivery="" to={nodeHref(base, node.id, true)}>
        交付证据<ArrowUpRight aria-hidden="true" />
      </Link>}
    {(kind === 'failed' || kind === 'interrupted') && <NodeRetryReceiptHistory runId={runId} nodeId={node.id} />}
  </div>;
}

type Cause = { id: string; direct: boolean; gate: boolean };
function indexCauses(blockers: RecoveryBlocker[]) {
  const index = new Map<string, Cause[]>();
  for (const { node, downstream, direct, gateOnly } of blockers) {
    const first = new Set(direct.map(item => item.id));
    const gate = new Set(gateOnly.map(item => item.id));
    for (const task of downstream) {
      const causes = index.get(task.id) ?? [];
      causes.push({ id: node.id, direct: first.has(task.id), gate: gate.has(task.id) });
      index.set(task.id, causes);
    }
  }
  return index;
}

function LimitedRows<T>({ rows, children }: { rows: T[]; children: (row: T) => ReactNode }) {
  const [limit, setLimit] = useState(20);
  return <>
    {rows.slice(0, limit).map(children)}
    {rows.length > limit && <li className="recovery-more">
      <Button size="sm" variant="ghost" onClick={() => setLimit(count => count + 20)}>
        显示更多（{limit} / {rows.length}）
      </Button>
    </li>}
  </>;
}

const pathLabel = { direct: '直接等待', transitive: '间接等待', gate: '验收约束', mixed: '多种约束' };
function causeType(cause: Cause) {
  return cause.direct ? 'direct' : cause.gate ? 'gate' : 'transitive';
}

function CauseSummary({ causes }: { causes: Cause[] }) {
  const groups = (['direct', 'transitive', 'gate'] as const).map(type => {
    const ids = causes.filter(cause => causeType(cause) === type).map(cause => cause.id);
    return ids.length ? pathLabel[type] + '：' + ids.join('、') : '';
  }).filter(Boolean);
  const text = <p>{groups.length === 1 ? '上游：' + causes.map(cause => cause.id).join('、') : groups.join(' · ')}</p>;
  return causes.length <= 3 ? text :
    <details><summary>查看 {causes.length} 个上游阻塞点</summary>{text}</details>;
}

function TaskLink({ base, task, causes, filter }: {
  base: string; task: WorkflowNode; causes?: Cause[]; filter?: string;
}) {
  const scoped = filter ? causes?.filter(cause => cause.id === filter) : causes;
  const depth = scoped?.[0] && (new Set(scoped.map(causeType)).size > 1 ? 'mixed' : causeType(scoped[0]));
  const shared = causes && causes.length > 1;
  return <li data-recovery-affected={causes && task.id} data-recovery-independent={!causes ? task.id : undefined}
    data-recovery-depth={depth} data-recovery-shared={shared || undefined}>
    <Link to={nodeHref(base, task.id)}>
      <span><strong><bdi>{task.title || task.id}</bdi></strong>
        <small><bdi>{task.id}</bdi> · {nodeStatusMeta[displayNodeStatus(task)].label}
          {depth && <> · {pathLabel[depth]}</>}
        </small>
      </span>
      {shared && <Badge tone="violet">共同影响</Badge>}
      <ArrowUpRight aria-hidden="true" />
    </Link>
    {causes && (!filter || shared) && <CauseSummary causes={causes} />}
  </li>;
}

// Called only after an explicit selection. A snapshot update must never
// steal focus or pull the user away from a receipt or a different task.
export function revealRecoveryHeading(heading: HTMLHeadingElement | null) {
  if (!heading?.isConnected) return;
  const header = document.querySelector('.studio-topbar')?.getBoundingClientRect().bottom ?? 0;
  const rect = heading.getBoundingClientRect();
  if (rect.bottom > header && rect.top < window.innerHeight) return;
  heading.focus({ preventScroll: true });
  window.scrollBy({ top: rect.top - header - 16, behavior: 'instant' });
}

export function RecoveryResults({ run }: { run: WorkflowRunDetail }) {
  const report = useMemo(() => deriveRecovery(run), [run]);
  const [filter, setFilter] = useState<string>();
  const resultHeading = useRef<HTMLHeadingElement>(null);
  function selectBlocker(id: string, trigger: HTMLButtonElement) {
    if (filter === id) { setFilter(undefined); return; }
    setFilter(id);
    requestAnimationFrame(() => {
      if (trigger.isConnected && trigger.getAttribute('aria-pressed') === 'true') {
        revealRecoveryHeading(resultHeading.current);
      }
    });
  }
  const causes = useMemo(() => indexCauses(report.blockers), [report]);
  const base = '/runs/' + encodeURIComponent(run.id);
  if (report.unavailable || run.recoveryIssue) {
    return <div data-recovery-state="unavailable"><Notice tone="warning">
      {run.recoveryIssue ? '运行日志需要核验，暂不判断影响范围。' : report.unavailable}
      {' '}<Link className="text-accent underline" to={base + '?view=events'}>查看运行事件</Link>
    </Notice></div>;
  }
  const { blockers, affected, independent, shared, completed } = report;
  const selected = blockers.find(entry => entry.node.id === filter);
  const visible = filter ? selected?.downstream ?? [] : affected;
  return <div data-recovery-state="ready" className="space-y-4">
    <Card className="recovery-overview">
      <div className="recovery-topline">
        <strong><bdi>{run.title || run.id}</bdi></strong>
        <RunStatusBadge status={run.status} hasGraph />
        <span>已完成 {completed} / {run.nodes.length}</span>
      </div>
      <p role="status">阻塞点 <strong>{blockers.length}</strong> 项，影响 <strong>{affected.length}</strong> 项下游任务。
        {shared.length > 0 && <>其中 {shared.length} 项受多个阻塞点影响，已去重。</>}
      </p>
      {run.status === 'paused' && <p className="text-warning">运行已暂停。以下是暂停时的记录，不代表任务能继续执行或审批。</p>}
    </Card>
    <div className="recovery-columns">
      <Card className="recovery-blockers">
        <h2><ListChecks aria-hidden="true" />先核对这些任务</h2>
        {blockers.length ? <ol aria-label="阻塞点"><LimitedRows rows={blockers}>{blocker => {
          const { node, kind, downstream, evidence } = blocker;
          return <li key={node.id} data-recovery-blocker={node.id}>
            <div className="recovery-topline">
              <Badge tone={tones[kind]}>{labels[kind]}</Badge>
              <h3><bdi>{node.title || node.id}</bdi></h3>
              <small><bdi>{node.id}</bdi></small>
            </div>
            {evidence.map((line, index) => <p key={index}>{line}</p>)}
            <Evidence runId={run.id} base={base} blocker={blocker} />
            {downstream.length ? <button type="button" data-recovery-filter={node.id} aria-controls="recovery-downstream"
              aria-pressed={filter === node.id} aria-label={'查看影响 · 下游 ' + downstream.length + ' 项：' + node.id}
              onClick={event => selectBlocker(node.id, event.currentTarget)}>
              {filter === node.id ? <Check aria-hidden="true" /> : <GitBranch aria-hidden="true" />}
              查看影响 · 下游 {downstream.length} 项
            </button> : <small>没有等待此任务的下游</small>}
          </li>;
        }}</LimitedRows></ol> : <div className="recovery-empty">
          <p>{run.status === 'completed' ? '本次运行已完成。' : '未发现失败、已停止或待审批的任务。请从事件流核对运行状态。'}</p>
          <Link to={base + '?view=events'}>查看运行事件</Link>
        </div>}
      </Card>
      <div className="space-y-4">
        <Card id="recovery-downstream">
          <div className="recovery-group">
            <h2 ref={resultHeading} tabIndex={-1} aria-describedby={filter ? 'recovery-scope' : undefined}>
              受影响的下游 <span>{visible.length}</span>
            </h2>
            {filter && <Button size="sm" variant="ghost" data-recovery-clear="" onClick={() => {
              // The button disappears after clearing. Keep keyboard navigation in the results.
              resultHeading.current?.focus({ preventScroll: true });
              setFilter(undefined);
            }}>显示全部</Button>}
          </div>
          {filter && <p id="recovery-scope" className="recovery-scope" role="status">{selected ? <>只看 <bdi>{selected.node.title || filter}</bdi> 的影响</> :
            '所选任务已不在阻塞列表。请重新选择或显示全部。'}</p>}
          {visible.length ? <ul aria-label="受影响的下游"><LimitedRows key={filter ?? ''} rows={visible}>{task =>
            <TaskLink key={task.id} base={base} task={task} causes={causes.get(task.id)} filter={filter} />}</LimitedRows></ul>
            : (!filter || selected) && <p className="recovery-empty">没有受影响的等待任务。</p>}
        </Card>
        <Card>
          <div className="recovery-group"><h2>其他未完成分支 <span>{independent.length}</span></h2></div>
          {independent.length ? <>
            <p className="recovery-scope">当前未发现由上述阻塞点造成的等待，不代表可以立即执行。</p>
            <ul aria-label="其他未完成分支"><LimitedRows rows={independent}>{task => <TaskLink key={task.id} base={base} task={task} />}</LimitedRows></ul>
          </> : <p className="recovery-empty">没有其他未完成任务。</p>}
        </Card>
      </div>
    </div>
  </div>;
}

function RecoveryFrame({ id, boundary }: { id: string; boundary?: Boundary }) {
  const source = useContext(RunListContext);
  const { data, loading, connected, refresh, reload } =
    useLiveSnapshot(() => boundary ? Promise.resolve(null) : fetchRunDetailState(id));
  useLiveRefresh(!boundary && connected, refresh, {
    runId: id, refreshIntervalMs: 500,
    accepts: ({ raw }) => raw?.type !== 'agent.output' && raw?.type !== 'agent.activity',
  });
  const demo = boundary === 'demo';
  const valid = !demo && boundary !== 'invalid';
  const back = valid && boundary !== 'unavailable';
  return <div data-recovery-workbench="" className="studio-page max-w-[1120px]">
    <PageHeading title="恢复工作台" detail="只读核对，不会重跑任务或提交审批。" actions={<>
      <Link className={buttonStyles({ size: 'sm', variant: 'ghost' })}
        to={back ? '/runs/' + encodeURIComponent(id) : '/runs' + (demo ? '?demo=1' : '')}>
        <ArrowLeft aria-hidden="true" className="size-3.5" />{back ? '返回运行' : '运行记录'}
      </Link>
      {valid && <Button size="sm" variant="secondary" data-recovery-refresh="" onClick={() => {
        void source?.reload();
        if (!boundary) void reload();
      }}><RefreshCw aria-hidden="true" className="size-3.5" />刷新</Button>}
    </>} />
    {boundary ? <BoundaryNotice state={boundary} id={id} /> :
      loading ? <BoundaryNotice state="loading" /> :
      !data ? <BoundaryNotice state="failed" /> :
      typeof data !== 'object' ? <BoundaryNotice state="inconsistent" /> :
      'error' in data ? <BoundaryNotice state="unavailable" /> :
      data.id !== id || typeof data.title !== 'string' ? <BoundaryNotice state="inconsistent" /> :
      <RecoveryResults run={data} />}
  </div>;
}

export function RecoveryWorkbenchPage() {
  usePageTitle('恢复工作台');
  const source = useContext(RunListContext);
  const { runId } = useParams();
  const [params] = useSearchParams();
  const demo = params.getAll('demo').includes('1') || source?.source === 'demo';
  const entry = source?.runs.find(run => run?.id === runId);
  const boundary = demo ? 'demo' : !validRunId(runId) ? 'invalid' :
    source?.source === 'checking' || source?.source === 'offline' ? source.source :
    source && !entry ? 'unavailable' : entry?.recoveryIssue ? 'journal' : undefined;
  return <RecoveryFrame key={JSON.stringify([runId, boundary])} id={runId ?? ''} boundary={boundary} />;
}
