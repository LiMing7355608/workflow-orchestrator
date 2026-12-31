import { LibraryExample } from '../components/layout/LibraryExample';
import { RoundedSelect } from '../components/ui/RoundedSelect';
import { RecentInterviews } from '../components/run/RecentInterviews';
import { Boxes, Clock, Plus, SearchX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import './entry-surfaces.css';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { RunRecordRow } from '../components/runs/RunRecordRow';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { Segmented } from '../components/ui/Segmented';
import { ConfirmDialog, Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { RunSourceNotice } from '../components/runs/RunSourceNotice';
import { checkUnavailableRun, fetchUnavailableRuns, deleteRun, previewRunDeletion, type RunDeletePreview } from '../lib/api';
import { useRunListSource } from '../lib/run-list-source';
import { runDisplayTitle } from '../lib/run-version';
import { usePageTitle } from '../lib/use-page-title';
import type { RunStatus, WorkflowRunSummary } from '../types/workflow';

import { rememberRunOrigin, runOrigin, useRestoreRecord, type SortKey } from '../lib/run-record-return';

type StatusFilter = 'all' | RunStatus;

type DateGroup = '今天' | '昨天' | '更早';

const sortLabels: Record<SortKey, string> = {
  updated: '最近更新',
  progress: '进度从高到低',
  nodes: '节点数从多到少',
};

function getDateGroup(iso: string): DateGroup {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  const time = new Date(iso).getTime();

  if (time >= startOfToday) {
    return '今天';
  }
  if (time >= startOfYesterday) {
    return '昨天';
  }
  return '更早';
}

function UnavailableRecord({ id, stale }: { id: string; stale: boolean }) {
  const [state, setState] = useState<'idle' | 'checking' | 'missing' | 'readable' | 'error'>('idle');
  async function check() {
    setState('checking');
    const result = await checkUnavailableRun(id);
    setState(typeof result?.readable !== 'boolean' ? 'error' : result.readable ? 'readable' : 'missing');
  }
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-2">
      <span className="min-w-0 flex-1 break-all font-mono text-xs">{id}</span>
      <span role="status" className="text-xs text-passive">
        {stale ? '上次读取的记录' : state === 'readable' ? '已读到日志，请重启工作台载入并核验' :
          state === 'missing' ? '仍未读到运行日志' : state === 'error' ? '无法确认，请刷新记录' : ''}
      </span>
      <Button size="sm" variant="secondary" disabled={stale || state === 'checking'} onClick={check}>
        {state === 'checking' ? '检查中…' : '重新检查'}
      </Button>
    </li>
  );
}

export function RunRecordsPage() {
  usePageTitle('运行记录');

  const { key, search } = useLocation();
  const origin = runOrigin(key, search);
  const [query, setQuery] = useState(origin?.query ?? '');
  const searchRef = useRef<HTMLInputElement>(null);
  const [params, setParams] = useSearchParams();
  const rawStatus = params.get('status');
  const status: StatusFilter = rawStatus && ['draft','running','waiting_for_boss','completed','paused','failed'].includes(rawStatus) ? rawStatus as RunStatus : 'all';
  function setStatus(next: StatusFilter) {
    setParams((previous) => {
      const nextParams = new URLSearchParams(previous);
      if (next === 'all') nextParams.delete('status'); else nextParams.set('status', next);
      return nextParams;
    }, { replace: true });
  }
  const [sort, setSort] = useState<SortKey>(origin?.sort ?? 'updated');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<WorkflowRunSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteNotice, setDeleteNotice] = useState('');
  const [sessionPreview, setSessionPreview] = useState<RunDeletePreview | 'unavailable' | null>(null);
  const [syncSessions, setSyncSessions] = useState(false);
  const targetId = confirmDelete?.id;

  useEffect(() => {
    if (!targetId) return;
    let current = true;
    void previewRunDeletion(targetId)
      .then((preview) => { if (current) setSessionPreview(preview); })
      .catch(() => { if (current) setSessionPreview('unavailable'); });
    return () => { current = false; };
  }, [targetId]);

  function requestDelete(run: WorkflowRunSummary) {
    setSessionPreview(null);
    setSyncSessions(false);
    setConfirmDelete(run);
  }

  const { runs, source, lastReadAt, reload } = useRunListSource();
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [indexError, setIndexError] = useState(false);
  useEffect(() => {
    if (source !== 'live') return;
    let active = true;
    void fetchUnavailableRuns().then(ids => {
      if (!active) return;
      if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) {
        setUnavailable(ids);
        setIndexError(false);
      } else {
        setIndexError(true);
      }
    });
    return () => { active = false; };
  }, [source, lastReadAt]);
  const missing = source === 'demo' ? [] : unavailable.filter(id => !runs.some(run => run.id === id));
  const hasData = source === 'demo' || lastReadAt !== undefined;

  useRestoreRecord(origin, source !== 'checking' && hasData);

  async function remove(run: WorkflowRunSummary) {
    if (deleting || source !== 'live') return;
    setDeleting(run.id);
    setDeleteError(null);
    setDeleteNotice('');
    try {
      const token = syncSessions && sessionPreview && sessionPreview !== 'unavailable' ? sessionPreview.token : undefined;
      const { cleanup } = await deleteRun(run.id, token);
      const counts = [
        cleanup?.deleted ? '清理 ' + cleanup.deleted + ' 个 Agent 会话' : '',
        cleanup?.archived ? '归档 ' + cleanup.archived + ' 个 Codex 会话' : '',
        cleanup?.unmanaged ? '保留或未找到 ' + cleanup.unmanaged + ' 个关联会话' : '',
      ].filter(Boolean);
      setDeleteNotice('运行记录已删除。' + (counts.length ? counts.join('、') + '。' : ''));
      reload();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '删除运行失败。');
    } finally {
      setDeleting(null);
      setConfirmDelete(null);
    }
  }

  const counts = useMemo(
    () => ({
      all: runs.length,
      running: runs.filter((run) => run.status === 'running').length,
      waiting: runs.filter((run) => run.status === 'waiting_for_boss').length,
      completed: runs.filter((run) => run.status === 'completed').length,
      paused: runs.filter((run) => run.status === 'paused').length,
      failed: runs.filter((run) => run.status === 'failed').length,
      draft: runs.filter((run) => run.status === 'draft').length,
    }),
    [runs],
  );

  const statusOptions: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: `全部 ${counts.all}` },
    { value: 'draft', label: '草稿 ' + counts.draft },
    { value: 'running', label: `运行中 ${counts.running}` },
    { value: 'waiting_for_boss', label: `待你处理 ${counts.waiting}` },
    { value: 'completed', label: `已完成 ${counts.completed}` },
    { value: 'paused', label: `已暂停 ${counts.paused}` },
    { value: 'failed', label: '失败 ' + counts.failed },
  ];

  const filteredRuns = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const matched = runs.filter((run) => {
      const matchesStatus = status === 'all' || run.status === status;
      const matchesQuery =
        !keyword ||
        `${runDisplayTitle(run)} ${run.summary}`.toLowerCase().includes(keyword);
      return matchesStatus && matchesQuery;
    });

    return [...matched].sort((a, b) => {
      if (sort === 'progress') {
        return b.progress - a.progress;
      }
      if (sort === 'nodes') {
        return b.nodeCount - a.nodeCount;
      }
      return (
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );
    });
  }, [runs, query, status, sort]);

  const groups = useMemo(() => {
    if (sort !== 'updated') return filteredRuns.length ? [{ label: sortLabels[sort], runs: filteredRuns }] : [];
    const order: DateGroup[] = ['今天', '昨天', '更早'];
    return order
      .map((label) => ({
        label,
        runs: filteredRuns.filter((run) => getDateGroup(run.updatedAt) === label),
      }))
      .filter((group) => group.runs.length > 0);
  }, [filteredRuns, sort]);
  const hasFilters = Boolean(query.trim()) || status !== 'all';

  function resetFilters() {
    setQuery('');
    setStatus('all');
    searchRef.current?.focus();
  }

  return (
    <div className="studio-page max-w-[1260px]">
      <PageHeading title="运行记录"
        actions={<Link to="/new" className={buttonStyles({ className: 'rail:hidden' })}><Plus className="size-4" aria-hidden="true" />新建运行</Link>} />

      <LibraryExample />
      <RunSourceNotice source={source} lastReadAt={lastReadAt} reload={reload} />
      {source === 'live' && indexError && <p role="status" className="mt-3 text-sm text-passive">暂时无法核对未载入的项目记录。</p>}
      {missing.length > 0 && (
        <Card className="mt-4 px-5 py-3">
          <h2 className="text-sm font-semibold">项目记录未载入 · {missing.length} 条只读</h2>
          <p className="mb-3 mt-1 text-xs text-passive">启动时未能读取项目日志。请确认原项目目录可用，再重新检查。检查不会重跑任务。</p>
          <ul>{missing.map(id => <UnavailableRecord key={id} id={id} stale={source !== 'live' || indexError} />)}</ul>
        </Card>
      )}
      {hasData && <><Card className="entry-history-toolbar mt-6 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchControl inputRef={searchRef} label="搜索运行" value={query} onChange={setQuery} />

          <div className="entry-status-rail max-w-full overflow-x-auto">
            <Segmented
              options={statusOptions}
              value={status}
              onChange={setStatus}
              ariaLabel="按状态筛选运行"
            />
          </div>

          <div className="ml-auto flex items-center gap-2 max-[700px]:ml-0">
            <label htmlFor="run-sort" className="text-[10px] text-passive">
              排序
            </label>
            <RoundedSelect
              id="run-sort"
              value={sort}
              onChange={(event) => setSort(event.target.value as SortKey)}
              className="studio-control studio-control-small"
            >
              {(Object.keys(sortLabels) as SortKey[]).map((key) => (
                <option key={key} value={key}>
                  {sortLabels[key]}
                </option>
              ))}
            </RoundedSelect>
          </div>
        </div>
      </Card>

      {deleteNotice && <div className="mt-3"><Notice tone="success">{deleteNotice}</Notice></div>}
      {source === 'live' && <div className="mt-4 empty:hidden"><RecentInterviews includeLinked /></div>}
      <div className="mt-3 flex items-center justify-between text-[11px] text-muted">
        <span role="status">{missing.length ? '已载入' : '共'} {filteredRuns.length} 个运行{hasFilters ? ` / 总计 ${runs.length}` : ''}</span>
        <span className="text-passive">
          {hasFilters ? groups.length > 0 && <button type="button" className="entry-clear" onClick={resetFilters}>清除筛选</button> : '全部记录'}
        </span>
      </div>

      {deleteError && <div className="mt-2"><Notice tone="error">{deleteError}</Notice></div>}
      <Card className="record-list mt-2 overflow-hidden">
        {groups.length > 0 && <div className="record-columns record-labels border-b border-line bg-subtle/30 py-2 text-[11px] text-muted">
          <span>运行</span>
          <span>状态</span>
          <span className="record-stage">阶段</span>
          <span>进度</span>
          <span className="record-nodes flex items-center gap-1.5">
            <Boxes className="h-3.5 w-3.5" strokeWidth={1.8} />
            节点
          </span>
          <span className="flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5" strokeWidth={1.8} />
            更新时间
          </span>
          <span />
        </div>}

        {groups.length > 0 ? (
          groups.map((group) => (
            <div key={group.label}>
              <div className="flex items-center gap-2 border-b border-line bg-subtle/30 px-5 py-1.5 text-[10px] font-medium text-muted">
                {group.label}
                <span className="text-passive">· {group.runs.length}</span>
              </div>
              <div className="divide-y divide-line">
                {group.runs.map((run) => (
                  <RunRecordRow
                    key={run.id}
                    run={run}
                    demo={source === 'demo'}
                    recordEntry={key}
                    onOpen={top => rememberRunOrigin(key, { search, query, sort, runId: run.id, top })}
                    deleting={Boolean(deleting)}
                    onDelete={source === 'live' ? () => requestDelete(run) : undefined}
                  />
                ))}
              </div>
            </div>
          ))
        ) : (
          <EmptyState
            icon={SearchX}
            title={hasFilters ? "没有匹配的运行" : missing.length || indexError ? "暂无已载入的运行" : "还没有运行记录"}
            description={hasFilters ? "调整搜索关键词或状态筛选后再试。" : missing.length ? "未载入的项目记录单独列在上方。" : "从一份规格新建运行，任务和执行进度会保存在这里。"}
            action={hasFilters && <Button variant="secondary" size="sm" onClick={resetFilters}>清除筛选</Button>}
          />
        )}
      </Card></>}
      <ConfirmDialog open={source === 'live' && Boolean(confirmDelete)} title="删除运行" action="删除运行" busy={Boolean(deleting)}
        onCancel={() => setConfirmDelete(null)} onConfirm={() => { if (confirmDelete) void remove(confirmDelete); }}>
        <span className="block">将删除「{confirmDelete && runDisplayTitle(confirmDelete)}」在应用内的记录、独立工作区和交付文件。原项目源文件、归档原件和已合入的代码不受影响。</span>
        {sessionPreview == null ? <span className="mt-3 block text-xs" role="status">正在核对关联会话…</span> :
          sessionPreview === 'unavailable' ? <span className="mt-3 block text-xs">无法核对会话归属，本次只删除运行及其应用内文件。</span> :
          sessionPreview.token ? <>
            <label className="mt-3 flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-subtle px-3 py-2 text-xs text-ink">
              <input type="checkbox" checked={syncSessions} onChange={(event) => setSyncSessions(event.target.checked)}
                disabled={Boolean(deleting)} className="size-4 accent-primary" />
              同步清理 {sessionPreview.eligible} 个可归属的 Agent 会话
            </label>
            <span className="mt-1.5 block text-xs">默认保留会话；勾选后，部分旧版 Codex 会话仅归档。
              {sessionPreview.retained > 0 && '另有 ' + sessionPreview.retained + ' 个无法安全清理的关联会话会保留。'}</span>
          </> :
          <span className="mt-3 block text-xs">{sessionPreview.retained > 0
            ? sessionPreview.retained + ' 个关联会话无法确认归属或不支持清理，将保留。'
            : '无可同步清理的 Agent 会话。'}</span>}
      </ConfirmDialog>
    </div>
  );
}
