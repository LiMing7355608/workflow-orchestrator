import { ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, ChevronRight, RefreshCw } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { RunStatusBadge } from '../components/run/RunStatusBadge';
import { Badge, type BadgeTone } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { RoundedSelect } from '../components/ui/RoundedSelect';
import { Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { failureFocusParams } from '../lib/failure-location';
import {
  checks, differences, matches, matchesFilter, readBaseline, readCandidates, readComparison, relations, validRunId,
  type ComparisonRead, type ComparisonRow, type Filter, type RunComparison, type TaskSummary,
} from '../lib/run-comparison';
import { RunListContext } from '../lib/run-list-source';
import { usePageTitle } from '../lib/use-page-title';
import { nodeStatusMeta, nodeTypeMeta } from '../lib/workflow-meta';
import './run-comparison.css';

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' });
const updated = (at: string) => at ? date.format(Date.parse(at)) : '时间未记录';
const tones: Record<ComparisonRow['match'], BadgeTone> = {
  same: 'neutral', replaced: 'violet', added: 'blue', removed: 'amber', changed: 'blue',
};
const metrics = {
  nodeCount: '任务数', edges: '依赖数', completed: '已完成', failed: '失败',
  attempts: '尝试次数', verified: '交付规则通过',
};
const filters = { all: '全部', attention: '目标需关注', ...matches };
const problems = {
  invalid: '对比链接有误。请指定一条与目标不同的基准运行。',
  unavailable: '无法读取这组运行。请确认两次运行有关联、已确认任务图，且记录均已载入并可用。',
  too_large: '任务或依赖数量超过对比上限，请分别查看运行详情。',
  inconsistent: '对比记录不完整或与所选运行不符。请刷新后重新核对。',
  offline: '暂时无法读取对比记录。请检查本地服务后刷新。',
};

function Problem({ status }: { status: keyof typeof problems }) {
  return <div data-comparison-state={status}><Notice tone="warning">{problems[status]}</Notice></div>;
}

function taskLink(id: string, nodeId: string, failure = false) {
  const params = failure ? failureFocusParams(new URLSearchParams(), nodeId) : new URLSearchParams({ node: nodeId });
  return '/runs/' + encodeURIComponent(id) + '?' + params;
}

function TaskSide({ runId, label, nodeId, task }: {
  runId: string; label: string; nodeId: string; task?: TaskSummary;
}) {
  return <section>
    <h3>{label}{task && <span> · {nodeTypeMeta[task.type].label}</span>}</h3>
    {!task ? <p>没有此编号的任务</p> : <>
      <strong><bdi>{task.title || nodeId}</bdi></strong>
      <p>{nodeStatusMeta[task.status].label} · 尝试 {task.attempts} 次 · 依赖 {task.dependencies} 项</p>
      {task.type === 'implement' && <p>交付核验：{checks[task.verification]}</p>}
      <div className="flex flex-wrap items-center gap-x-4">
        <Link to={taskLink(runId, nodeId)} aria-label={label + '任务详情：' + nodeId}>
          任务详情<ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>
        {task.status === 'failed' && <Link to={taskLink(runId, nodeId, true)} aria-label={label + '失败证据：' + nodeId}>
          失败证据<ArrowUpRight aria-hidden="true" className="size-3.5" />
        </Link>}
      </div>
    </>}
  </section>;
}

function Status({ task }: { task?: TaskSummary }) {
  return task ? <span className={nodeStatusMeta[task.status].text}>{nodeStatusMeta[task.status].label}</span>
    : <span className="text-muted">无此任务</span>;
}

function TaskRow({ row, data }: { row: ComparisonRow; data: RunComparison }) {
  const { nodeId, before, after, match, changes } = row;
  return <li>
    <details data-comparison-row={nodeId} data-comparison-match={match}>
      <summary>
        <Badge tone={tones[match]}>{matches[match]}</Badge>
        <span className="compare-task">
          <strong><bdi>{after?.title || before?.title || nodeId}</bdi></strong>
          <small><bdi>{nodeId}</bdi>{changes.length > 0 && ' · ' + changes.map(key => differences[key]).join('、')}</small>
        </span>
        <span className="compare-transition">
          <span className="sr-only">基准：</span><Status task={before} /><ArrowRight aria-hidden="true" className="size-3.5 text-passive" />
          <span className="sr-only">目标：</span><Status task={after} />
        </span>
        <ChevronRight aria-hidden="true" className="compare-chevron size-4 text-muted" />
      </summary>
      {match === 'replaced' && <p className="compare-caution">编号相同，但任务定义已变。请分别核对内容，不能据此判断回归。</p>}
      <div className="compare-detail">
        <TaskSide label="基准" runId={data.baseline.id} nodeId={nodeId} task={before} />
        <TaskSide label="目标" runId={data.current.id} nodeId={nodeId} task={after} />
      </div>
    </details>
  </li>;
}

function Differences({ data }: { data: RunComparison }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [limit, setLimit] = useState(25);
  const term = search.trim().toLowerCase();
  const matches = data.rows.filter(r => !term ||
    [r.nodeId, r.before?.title, r.after?.title].some(value => value?.toLowerCase().includes(term)));
  const visible = matches.filter(row => matchesFilter(row, filter));
  if (!data.rows.length) return <Notice>两次运行都没有任务图，暂时没有可比较的任务。</Notice>;
  return <Card className="compare-rows">
    <div className="compare-toolbar">
      <h2>逐项核对</h2>
      <SearchControl inputRef={searchRef} label="搜索任务名或编号" value={search} onChange={value => { setSearch(value); setLimit(25); }} />
      <div className="compare-filters" role="group" aria-label="筛选任务">
        {(Object.keys(filters) as Filter[]).map(key =>
          <button key={key} type="button" aria-pressed={key === filter} data-comparison-filter={key}
            onClick={() => { setFilter(key); setLimit(25); }}>
            {filters[key]}<span>{matches.filter(row => matchesFilter(row, key)).length}</span>
          </button>)}
      </div>
    </div>
    <p className="sr-only" role="status">匹配 {visible.length} 项，显示 {Math.min(visible.length, limit)} 项。</p>
    {visible.length ? <ul aria-label="任务记录差异" className="divide-y divide-line">
      {visible.slice(0, limit).map(row => <TaskRow key={row.nodeId} row={row} data={data} />)}
    </ul> : <p className="flex flex-wrap items-center justify-center gap-3 p-6 text-sm text-muted">
      没有符合条件的任务
      <Button variant="secondary" size="sm" onClick={() => {
        setSearch(''); setFilter('all'); setLimit(25); searchRef.current?.focus();
      }}>清除筛选</Button>
    </p>}
    {limit < visible.length && <div className="flex justify-center border-t border-line p-2">
      <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 25)}>显示更多（{limit} / {visible.length}）</Button>
    </div>}
  </Card>;
}

export function ComparisonResults({ data, readAt }: { data: RunComparison; readAt: number }) {
  const { baseline, current } = data;
  return <div data-comparison-state="ready" className="space-y-4">
    <Card className="compare-overview">
      <div className="compare-sides">
        {([baseline, current]).map((side, index) => <div key={side.id}>
          <div className="compare-caption">
            <span>{index ? '目标' : '基准'}</span>
            <RunStatusBadge status={side.status} hasGraph={side.nodeCount > 0} />
          </div>
          <Link to={'/runs/' + encodeURIComponent(side.id)}>
            <bdi>{side.title || side.id}</bdi><ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
          </Link>
          <small><bdi>{side.id}</bdi> · {updated(side.updatedAt)}</small>
        </div>)}
      </div>
      <dl className="compare-metrics" aria-label="基准到目标的运行统计">
        {(Object.keys(metrics) as (keyof typeof metrics)[]).map(key => <div key={key}>
          <dt>{metrics[key]}</dt>
          <dd>
            <span className="sr-only">基准：</span>{baseline[key]}<ArrowRight aria-hidden="true" className="size-3.5" />
            <span className="sr-only">目标：</span><strong>{current[key]}</strong>
          </dd>
        </div>)}
      </dl>
      <div className="compare-notes">
        <span>{relations[data.relation]} · 按编号对齐，不比较代码。规则通过不代表人工批准。</span>
        <div className="studio-actions">
          <span role="status">只读快照 · {time.format(readAt)} 读取</span>
          <Link data-comparison-swap="" to={'/runs/' + encodeURIComponent(baseline.id) + '/compare?baseline=' + encodeURIComponent(current.id)}
            className={buttonStyles({ variant: 'ghost', size: 'sm' })} aria-label="交换基准与目标">
            <ArrowLeftRight aria-hidden="true" className="size-3.5" />交换
          </Link>
        </div>
      </div>
    </Card>
    {data.rulesChanged && <Notice tone="warning">两次运行的验收规则不同，交付规则通过数不能直接比较。</Notice>}
    <Differences data={data} />
  </div>;
}

// Each selection has its own keyed reader. A late result cannot populate a different pair.
function Pair({ id, baseline }: { id: string; baseline: string }) {
  const [snapshot, setSnapshot] = useState<{ data: ComparisonRead<RunComparison>; at: number }>();
  useEffect(() => {
    const controller = new AbortController();
    void readComparison(id, baseline, controller.signal).then(data => {
      if (!controller.signal.aborted) setSnapshot({ data, at: Date.now() });
    });
    return () => controller.abort();
  }, [id, baseline]);
  if (!snapshot) return <Notice tone="loading">正在对齐两次运行的任务…</Notice>;
  return snapshot.data.status === 'ready' ? <ComparisonResults data={snapshot.data.value} readAt={snapshot.at} />
    : <Problem status={snapshot.data.status} />;
}

function SelectPair({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const source = useContext(RunListContext);
  const [list, setList] = useState<Awaited<ReturnType<typeof readCandidates>>>();
  const baseline = readBaseline(id, params);
  useEffect(() => {
    const controller = new AbortController();
    void readCandidates(id, controller.signal).then(data => { if (!controller.signal.aborted) setList(data); });
    return () => controller.abort();
  }, [id]);
  if (!list) return <Notice tone="loading">正在查找关联运行…</Notice>;
  if (list.status !== 'ready') return <Problem status={list.status} />;
  const { candidates, truncated } = list.value;
  const available = (key: string) => !source || source.runs.some(run => run.id === key && !run.recoveryIssue);
  const choices = candidates.filter(run => available(run.id));
  const parents = choices.filter(run => run.relation === 'parent');
  if (baseline === undefined && parents.length === 1) {
    return <Navigate replace to={'?baseline=' + encodeURIComponent(parents[0]!.id)} />;
  }
  const found = choices.some(run => run.id === baseline);
  const canRead = baseline && available(baseline) && (found || truncated);
  const target = source?.runs.find(run => run.id === id);
  return <div className="space-y-4">
    <div className="compare-picker">
      <label htmlFor="compare-baseline">基准运行</label>
      <RoundedSelect className="studio-control" id="compare-baseline" data-comparison-baseline=""
        value={baseline ?? ''} disabled={!choices.length} onChange={event => setParams({ baseline: event.target.value })}>
        <option value="" disabled>{baseline === null ? '请重新选择基准运行' : '选择一条关联运行'}</option>
        {baseline && !found && <option value={baseline} disabled>{canRead ? '链接指定的运行' : '指定的运行不可用'}</option>}
        {choices.map(run => <option key={run.id} value={run.id}>
          {run.title} · {relations[run.relation]} · {updated(run.updatedAt)} · {run.id}
        </option>)}
      </RoundedSelect>
    </div>
    {truncated && <p className="text-xs text-muted">仅列出最多 100 条关联运行。</p>}
    {baseline === null ? <Problem status="invalid" /> :
      !baseline ? <div data-comparison-state={choices.length ? 'choose' : 'empty'}>
        <Notice>目标运行：<bdi>{target?.title || id}</bdi>。{choices.length ? '请选择基准，查看任务分配、依赖和执行变化。' :
          '还没有可对比的运行。可对比前后轮次、同一上轮派生的运行，或来自同一会议、同一工作目录的运行。'}</Notice>
      </div> : canRead ? <Pair key={baseline} id={id} baseline={baseline} /> : <Problem status="unavailable" />}
  </div>;
}

export function RunComparisonPage() {
  usePageTitle('运行对比');
  const { runId } = useParams();
  const [params] = useSearchParams();
  const source = useContext(RunListContext);
  const [revision, setRevision] = useState(0);
  const demo = params.getAll('demo').includes('1') || source?.source === 'demo';
  const valid = validRunId(runId);
  return <div data-run-comparison="" className="studio-page max-w-[1150px]">
    <PageHeading title="运行对比" actions={<>
      <Link to={valid && !demo ? '/runs/' + encodeURIComponent(runId) : '/runs' + (demo ? '?demo=1' : '')}
        className={buttonStyles({ size: 'sm', variant: 'ghost' })}>
        <ArrowLeft aria-hidden="true" className="size-3.5" />{valid && !demo ? '返回目标运行' : '运行记录'}
      </Link>
      {!demo && valid && <Button size="sm" variant="secondary" data-comparison-refresh="" onClick={() => {
        void source?.reload();
        setRevision(n => n + 1);
      }}><RefreshCw aria-hidden="true" className="size-3.5" />刷新</Button>}
    </>} />
    {demo ? <div data-comparison-state="demo"><Notice>示例回放不读取本机运行对比。</Notice></div> :
      !valid ? <Problem status="invalid" /> :
      source?.source === 'checking' ? <Notice tone="loading">正在检查本地服务…</Notice> :
      source?.source === 'offline' ? <Problem status="offline" /> :
      source && !source.runs.some(run => run.id === runId && !run.recoveryIssue) ? <Problem status="unavailable" /> :
      <SelectPair key={runId + ':' + revision} id={runId} />}
  </div>;
}
