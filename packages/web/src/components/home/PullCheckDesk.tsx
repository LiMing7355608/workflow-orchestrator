import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, GitPullRequest, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fetchPullChecks, fetchRunDetail, listPullBindings, lookupPullBinding, removePullBinding, savePullBinding, handoffPullSignal,
  type PullBinding, type PullChecks, type PullSignalKind } from '../../lib/api';
import type { WorkflowRunDetail, WorkflowRunSummary } from '../../types/workflow';
import { NodeRetryPreviewButton } from '../run/NodeRetryPreview';
import { Button, buttonStyles } from '../ui/Button';

const labels = { failed: '失败', pending: '进行中', passed: '通过', skipped: '已跳过或取消', unknown: '未判定' };
const priorities = { failed: 0, pending: 1, unknown: 2, skipped: 3, passed: 4 };
const pullState = { open: '打开', closed: '关闭', merged: '已合并' };
const signalLabels = { ci: 'CI 失败', review: '审查要求修改', conflict: '合并冲突' };

export function pullSignals(snapshot: PullChecks): PullSignalKind[] {
  const kinds: PullSignalKind[] = [];
  if (snapshot.checks.some(check => check.state === 'failed')) kinds.push('ci');
  if ((snapshot.reviewChanges ?? 0) > 0) kinds.push('review');
  if (snapshot.mergeability === 'conflict') kinds.push('conflict');
  return kinds;
}

export function samePullBinding(binding: PullBinding | null, snapshot: PullChecks, runId: string, nodeId: string) {
  return Boolean(binding && binding.url.toLowerCase() === snapshot.url.toLowerCase() &&
    binding.headSha.toLowerCase() === snapshot.headSha.toLowerCase() && binding.runId === runId && binding.nodeId === nodeId);
}

export function PullCheckDesk({ runs, live }: { runs: WorkflowRunSummary[]; live: boolean }) {
  const [url, setUrl] = useState('');
  const [snapshot, setSnapshot] = useState<PullChecks>();
  const [binding, setBinding] = useState<PullBinding | null>(null);
  const [saved, setSaved] = useState<PullBinding[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [handoffState, setHandoffState] = useState<string>();
  const [signal, setSignal] = useState<PullSignalKind>();
  const [runId, setRunId] = useState('');
  const [nodeId, setNodeId] = useState('');
  const [loaded, setLoaded] = useState<WorkflowRunDetail | null>();
  const [reload, setReload] = useState(0);
  const current = runs.find(r => r.id === runId);
  const updatedAt = current?.updatedAt;

  useEffect(() => {
    if (!live) return;
    let active = true;
    void listPullBindings().then(result => { if (active) setSaved(result.bindings); }, () => {});
    return () => { active = false; };
  }, [live]);

  useEffect(() => {
    if (!runId || !live || !updatedAt) return;
    let active = true;
    setLoaded(undefined);
    void fetchRunDetail(runId).then(data => { if (active) setLoaded(data); });
    return () => { active = false; };
  }, [runId, live, updatedAt, reload]);

  function clearSnapshot() {
    setSnapshot(undefined); setBinding(null); setSignal(undefined); setHandoffState(undefined); setRunId(''); setNodeId(''); setLoaded(undefined);
  }

  async function inspect(value: string) {
    if (busy || saving || !live || !value.trim()) return;
    setUrl(value); setBusy(true); setError(''); clearSnapshot();
    try {
      const next = await fetchPullChecks(value.trim());
      setSnapshot(next);
      setSignal(pullSignals(next)[0]);
      const savedBinding = await lookupPullBinding(next.url);
      setBinding(savedBinding.binding);
      if (savedBinding.binding) {
        setRunId(savedBinding.binding.runId); setNodeId(savedBinding.binding.nodeId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '当前无法取得检查或本地关联。');
    } finally {
      setBusy(false);
    }
  }

  async function remember() {
    if (!snapshot || !node || !runId || busy || saving || snapshot.state !== 'open') return;
    setSaving(true); setError('');
    try {
      const result = await savePullBinding({ url: snapshot.url, runId, nodeId: node.id, headSha: snapshot.headSha });
      setBinding(result.binding);
      setSaved(previous => [result.binding, ...previous.filter(item => item.url.toLowerCase() !== result.binding.url.toLowerCase())]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '未能保存关联。');
    } finally {
      setSaving(false);
    }
  }

  async function forget() {
    if (!binding || busy || saving) return;
    setSaving(true); setError('');
    try {
      await removePullBinding(binding.url);
      setSaved(previous => previous.filter(item => item.url.toLowerCase() !== binding.url.toLowerCase()));
      setBinding(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '未能解除关联。');
    } finally {
      setSaving(false);
    }
  }

  async function handoff() {
    if (!snapshot || !signal || !node || !ready || pending) return;
    setSaving(true); setError(''); setHandoffState(undefined);
    try {
      await handoffPullSignal({ url: snapshot.url, headSha: snapshot.headSha, signal, runId, nodeId: node.id });
      setHandoffState('已将「' + signalLabels[signal] + '」记入「' + node.title + '」的 Agent 节点记录，未启动执行。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '没有回派，请刷新检查后再试。');
    } finally {
      setSaving(false);
    }
  }

  const checks = [...(snapshot?.checks ?? [])].sort((a, b) => priorities[a.state] - priorities[b.state] || a.name.localeCompare(b.name));
  const signals = snapshot ? pullSignals(snapshot) : [];
  const node = current && loaded?.id === current.id ? loaded.nodes.find(n => n.id === nodeId && (n.type === 'implement' || n.type === 'review')) : undefined;
  const ready = Boolean(snapshot && samePullBinding(binding, snapshot, runId, nodeId));
  const stale = Boolean(binding && snapshot && binding.headSha.toLowerCase() !== snapshot.headSha.toLowerCase());
  const pending = busy || saving;
  const runList = [...runs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const control = 'min-w-0 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-accent disabled:opacity-50';

  function submit(event: FormEvent) {
    event.preventDefault();
    void inspect(url);
  }

  return <details data-pull-check-desk className="studio-disclosure mt-4 rounded-2xl border border-line bg-surface p-4">
    <summary className="cursor-pointer font-medium"><span className="inline-flex items-center gap-2"><GitPullRequest className="size-4 text-accent" />GitHub 检查与回派</span></summary>
    <p className="mt-2 text-sm text-muted">读取公开 PR 的 CI、审查状态和合并冲突，将选定分支关联到本地责任节点。不会自动重跑或写入 GitHub。</p>
    {saved.length > 0 && <div className="mt-3 flex flex-wrap items-center gap-2">
      <label className="text-xs text-muted" htmlFor="saved-pull-binding">已关联 PR</label>
      <select aria-label="已关联 PR" id="saved-pull-binding" className={control + ' max-w-full'} value="" disabled={!live || pending}
        onChange={event => { if (event.target.value) void inspect(event.target.value); }}>
        <option value="">选择后读取当前状态</option>
        {saved.map(item => <option key={item.url} value={item.url}>{item.url.replace('https://github.com/', '')}</option>)}
      </select>
    </div>}
    <form className="mt-3 flex flex-wrap gap-2" onSubmit={submit}>
      <input aria-label="GitHub PR 链接" type="url" value={url} maxLength={700}
        placeholder="https://github.com/团队/项目/pull/25" className={control + ' min-w-[min(16rem,100%)] flex-1'}
        disabled={!live || pending} onChange={event => { setUrl(event.target.value); setError(''); clearSnapshot(); }} />
      <Button type="submit" variant="secondary" disabled={!live || pending || !url.trim()}>
        <RefreshCw className={'size-4 ' + (busy ? 'motion-safe:animate-spin' : '')} />{busy ? '读取中' : snapshot ? '刷新检查' : '读取检查'}
      </Button>
    </form>
    {!live && <p className="mt-2 text-xs text-muted">未连接实时工作区。</p>}
    {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
    {snapshot && <div className="mt-4 border-t border-line pt-3" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="break-all text-sm font-semibold">{snapshot.repository} #{snapshot.number} · {pullState[snapshot.state]}</p>
          <p className="break-all text-xs text-muted">{snapshot.headRef ? '分支 ' + snapshot.headRef + ' · ' : ''}提交 <code title={snapshot.headSha}>{snapshot.headSha.slice(0, 9)}</code> · {new Date(snapshot.checkedAt).toLocaleString()}</p>
        </div>
        <a href={snapshot.url} target="_blank" rel="noreferrer"
          className={buttonStyles({ variant: 'secondary', size: 'sm' })}>在 GitHub 查看 PR<ExternalLink className="size-3.5" /></a>
      </div>
      <ul className="mt-3 flex flex-wrap gap-1.5 text-xs" aria-label="GitHub 回修信号">
        <li className="rounded-lg bg-subtle px-2 py-1">CI：{signals.includes('ci') ? '有失败' : snapshot.partial || !checks.length ? '结果不足' : '未读到失败'}</li>
        <li className="rounded-lg bg-subtle px-2 py-1">审查：{snapshot.reviewChanges == null ? '未判定' : snapshot.reviewChanges > 0 ? snapshot.reviewChanges + ' 人要求修改' : '未读到修改要求'}</li>
        <li className="rounded-lg bg-subtle px-2 py-1">合并：{snapshot.mergeability === 'conflict' ? '存在冲突' : snapshot.mergeability === 'mergeable' ? '未发现冲突' : '未判定'}</li>
      </ul>
      {checks.length > 0 && <details className="mt-2 rounded-xl border border-line p-2 text-sm">
        <summary className="cursor-pointer">查看当前提交的 CI 检查（{checks.length}）</summary>
        <ul className="mt-1 max-h-56 divide-y divide-line overflow-auto" aria-label="当前提交的检查">{checks.map(check =>
          <li key={check.id} className="flex flex-wrap items-center gap-2 py-1.5">
            <span className={check.state === 'failed' ? 'text-rose-700' : 'text-muted'}>{labels[check.state]}</span>
            <span className="min-w-0 flex-1 break-words">{check.name}</span>
          </li>)}</ul>
      </details>}
      {snapshot.state !== 'open' && <p className="mt-2 text-xs text-muted">历史检查仅供查看，不回派已关闭或合并的 PR。</p>}
      <section className="mt-3 space-y-2 rounded-xl bg-subtle p-3" aria-label="PR 责任节点">
        <p className="text-sm font-medium">本地责任节点</p>
        {stale && <p className="text-xs text-amber-800" role="status">PR 已切换提交。旧关联只用于带出节点，请先确认并保存到当前提交。</p>}
        {binding && !current && !busy && <p className="text-xs text-amber-800">原关联的本地运行不在当前列表，可重新选择。</p>}
        <div className="flex flex-wrap gap-2">
          <select aria-label="本地运行" className={control + ' max-w-full'} value={current?.id ?? ''} disabled={pending} onChange={event => {
            setRunId(event.target.value); setNodeId(''); setLoaded(undefined);
          }}>
            <option value="">选择一次运行</option>
            {runList.map(run => <option key={run.id} value={run.id}>{run.title}</option>)}
          </select>
          <select aria-label="责任节点" className={control + ' max-w-full'} value={node?.id ?? ''}
            disabled={pending || !current || loaded?.id !== current.id} onChange={event => setNodeId(event.target.value)}>
            <option value="">{runId && loaded === undefined ? '正在读取节点' : '选择责任节点'}</option>
            {current && loaded?.id === current.id && loaded.nodes.filter(n => n.type === 'implement' || n.type === 'review').map(n => <option key={n.id} value={n.id}>{n.title}{n.status === 'failed' ? ' · 失败' : ''}</option>)}
          </select>
          {snapshot.state === 'open' && <Button type="button" size="sm" variant="secondary" disabled={pending || !node || ready}
            onClick={() => void remember()}>{ready ? '已保存到当前提交' : stale ? '确认当前提交的关联' : '保存责任关联'}</Button>}
          {binding && <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => void forget()}>解除关联</Button>}
        </div>
        {runId && loaded === null && <p role="status" className="text-xs text-muted">暂时读不到运行详情，请重新选择。</p>}
        {snapshot.state === 'open' && signals.length > 0 && <label className="flex flex-wrap items-center gap-2 text-xs">
          回修原因
          <select aria-label="回修原因" className={control} value={signal ?? ''} disabled={pending}
            onChange={event => setSignal(event.target.value as PullSignalKind)}>
            {signals.map(kind => <option key={kind} value={kind}>{signalLabels[kind]}</option>)}
          </select>
        </label>}
        {node && <div className="flex flex-wrap items-center gap-2">
          <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={'/runs/' + encodeURIComponent(runId) + '?view=graph&node=' + encodeURIComponent(node.id)}>查看节点</Link>
          {ready && signal && snapshot.state === 'open' && node.status === 'failed'
            ? <NodeRetryPreviewButton key={snapshot.headSha + ':' + signal + ':' + runId + ':' + node.id}
              runId={runId} nodeId={node.id} prGuard={{ url: snapshot.url, headSha: snapshot.headSha, signal }}
              disabled={pending} onDone={() => setReload(value => value + 1)} />
            : ready && node.status !== 'failed' && <p className="text-xs text-muted">此节点本地未失败，不强制重跑；需要改已交付成果时，请新建迭代。</p>}
          {ready && signal && snapshot.state === 'open' && node.status !== 'running' && (node.type === 'implement' || node.type === 'review') &&
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => void handoff()}>交给责任 Agent（不重跑）</Button>}
        </div>}
        {handoffState && <p className="text-xs text-success" role="status">{handoffState}</p>}
        <p className="text-xs text-muted">回派与重跑前都会重新读取 GitHub。提交变化或信号消失时，不转交也不启动节点。新迭代不会自动继承节点记录。</p>
      </section>
    </div>}
  </details>;
}
