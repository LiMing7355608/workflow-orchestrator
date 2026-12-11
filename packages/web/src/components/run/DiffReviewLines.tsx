import { MessageSquarePlus } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { addDiffComment, fetchDiffComments, handoffDiffComments, type DiffComment, type DiffVersion } from '../../lib/api';
import { Badge } from '../ui/Badge';
import {CommentVerification} from './CommentVerification';
import type {DiffReviewTarget,ReviewReworkTicket} from '../../lib/api';
import { Button } from '../ui/Button';

type DiffLine = { text: string; index: number; oldLine?: number; newLine?: number; kind: 'add' | 'remove' | 'context' | 'meta' };

/** Preserve the physical diff index for the API; display Git source line numbers. */
export function parseDiffLines(patch: string): DiffLine[] {
  if (!patch) return [];
  let old = 0, next = 0, oldLeft = 0, nextLeft = 0;
  return patch.split(/\r?\n/).map((text, index) => {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      old = Number(hunk[1]); next = Number(hunk[3]);
      oldLeft = Number(hunk[2] ?? 1); nextLeft = Number(hunk[4] ?? 1);
      return { text, index, kind: 'meta' };
    }
    if (text[0] === '+' && nextLeft > 0) { nextLeft--; return { text, index, newLine: next++, kind: 'add' }; }
    if (text[0] === '-' && oldLeft > 0) { oldLeft--; return { text, index, oldLine: old++, kind: 'remove' }; }
    if (text[0] === ' ' && oldLeft > 0 && nextLeft > 0) {
      oldLeft--; nextLeft--; return { text, index, oldLine: old++, newLine: next++, kind: 'context' };
    }
    if (text[0] !== '\\') { oldLeft = 0; nextLeft = 0; }
    return { text, index, kind: 'meta' };
  });
}

const cap = 240;
const expandedCap = 2000;
const handoffLimit = 12;
const sameVersion = (comment: DiffComment, version?: DiffVersion) =>
  Boolean(version && comment.baseCommit === version.baseCommit && comment.commit === version.commit);
const color = { meta: 'font-medium text-accent', context: 'text-ink', add: 'bg-emerald-50 text-emerald-900', remove: 'bg-rose-50 text-rose-800' };
const lineLabel = (line?: DiffLine) => line?.newLine ? '新 ' + line.newLine + ' 行' : line?.oldLine ? '旧 ' + line.oldLine + ' 行' : '差异行';

export function DiffReviewLines({ patch, version, runId, nodeId, agent }: {
  patch: string; version?: DiffVersion; runId: string; nodeId: string; agent: string;
}) {
  const lines = useMemo(() => parseDiffLines(patch), [patch]);
  const [expanded, setExpanded] = useState(false);
  const [comments, setComments] = useState<DiffComment[]>();
  const [reviewTarget,setReviewTarget]=useState<DiffReviewTarget|null>(null);
  const [reworkTicket,setReworkTicket]=useState<ReviewReworkTicket|null>(null);
  const [activeLine, setActiveLine] = useState<number>();
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!version) return;
    let active = true;
    void fetchDiffComments(runId, nodeId).then(result => {
      if (active) {setComments(result.comments);setReviewTarget(result.reviewTarget??null);setReworkTicket(result.reworkTicket??null);}
    }, () => { if (active) setError('未能读取批注；请刷新后再试。'); });
    return () => { active = false; };
  }, [runId, nodeId, version]);

  async function reloadReviews(){const next=await fetchDiffComments(runId,nodeId);setComments(next.comments);setReviewTarget(next.reviewTarget??null);setReworkTicket(next.reworkTicket??null);}
  const current = (comments ?? []).filter(comment => sameVersion(comment, version));
  const history = (comments ?? []).filter(comment => !sameVersion(comment, version));
  const marked = new Set(current.map(comment => comment.lineIndex));
  const labelFor = (comment: DiffComment) => comment.path
    ? comment.path + ' · ' + (comment.newLine ? '新 ' + comment.newLine + ' 行' : comment.oldLine ? '旧 ' + comment.oldLine + ' 行' : '差异行')
    : lineLabel(lines[comment.lineIndex]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!version || activeLine === undefined || !draft.trim() || busy || !comments) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const { comment } = await addDiffComment(runId, nodeId, { ...version, lineIndex: activeLine, text: draft.trim() });
      setComments(existing => [...(existing ?? []), comment]);
      setSelected(existing => existing.length < handoffLimit ? [...existing, comment.id] : existing);
      setActiveLine(undefined); setDraft('');
      setNotice('已保存批注，尚未交回 Agent。');
    } catch (e) { setError(e instanceof Error ? e.message : '保存失败。'); } finally { setBusy(false); }
  }

  async function handoff() {
    if (!version || !selected.length || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await handoffDiffComments(runId, nodeId, { ...version, commentIds: selected });
      setComments(previous => [...(previous ?? []).filter(item => !result.comments.some(updated => updated.id === item.id)), ...result.comments]);
      setSelected([]); setNotice('已交回 ' + agent + ' 并记入节点记录。未启动重跑。');
    } catch (e) { setError(e instanceof Error ? e.message : '未交回。'); } finally { setBusy(false); }
  }

  return <div className="space-y-2">
    {!lines.length ? <p className="text-muted">这两个提交之间没有文件差异。</p> :
      <pre className="max-h-80 overflow-auto whitespace-pre rounded-lg bg-subtle py-1 font-mono text-[11px]" tabIndex={0} aria-label="采集到的代码差异">
        {lines.slice(0, expanded ? expandedCap : cap).map(line => {
          const commentable = Boolean(version && (line.kind === 'add' || line.kind === 'remove'));
          return <span key={line.index} className={'flex min-w-max items-center gap-1 px-1.5 leading-5 ' + color[line.kind]}>
            <span aria-hidden="true" className="inline-block w-7 shrink-0 text-right font-normal text-muted">{line.oldLine ?? ''}</span>
            <span aria-hidden="true" className="inline-block w-7 shrink-0 text-right font-normal text-muted">{line.newLine ?? ''}</span>
            {commentable ? <button type="button" disabled={busy || !comments || (activeLine !== undefined && activeLine !== line.index && Boolean(draft.trim()))}
              data-diff-line={line.index} aria-label={'批注' + lineLabel(line)}
              aria-pressed={activeLine === line.index} title={'批注' + lineLabel(line)} onClick={() => { setActiveLine(line.index); setNotice(''); }}
              className={'studio-button mx-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded focus-visible:outline-accent disabled:opacity-40 ' +
                (marked.has(line.index) || activeLine === line.index ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-accent-soft')}>
              <MessageSquarePlus className="size-3" aria-hidden="true" />
            </button> : <span className="mx-0.5 inline-block w-5 shrink-0" aria-hidden="true" />}
            <code className="pr-2">{line.text || ' '}</code>
          </span>;
        })}
      </pre>}
    {lines.length > cap && <Button size="sm" variant="secondary" onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起长差异' : '展开更多差异'}
    </Button>}
    {expanded && lines.length > expandedCap && <p className="text-muted">显示前 {expandedCap} 行；还有 {lines.length - expandedCap} 行未展开。</p>}
    {!version && lines.length > 0 && <p className="text-muted">只有绑定提交的差异可以批注。</p>}
    {activeLine !== undefined && version && <form className="space-y-2 rounded-xl border border-line bg-surface p-2.5" onSubmit={save}>
      <label className="block font-semibold">批注 {lineLabel(lines[activeLine])}
        <textarea autoFocus aria-label="逐行批注" value={draft} onChange={event => setDraft(event.target.value)} maxLength={1500} rows={3}
          className="mt-1 block w-full rounded-lg border border-line bg-surface p-2 text-sm focus-visible:outline-accent disabled:opacity-50"
          disabled={busy} placeholder="写清楚这里需要改什么" />
      </label>
      <div className="flex flex-wrap justify-end gap-1.5">
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { setDraft(''); setActiveLine(undefined); }}>取消</Button>
        <Button type="submit" size="sm" disabled={busy || !draft.trim()}>保存批注</Button>
      </div>
    </form>}
    {!!current.length && <section aria-label="当前提交的批注" className="space-y-2 rounded-xl border border-line p-2.5">
      <h4 className="text-xs font-semibold">当前提交的批注</h4>
      <ul className="space-y-2">{current.map(comment => <li className="space-y-0.5 rounded-lg bg-subtle px-2 py-1.5 [overflow-wrap:anywhere]" key={comment.id}>
        <div className="flex flex-wrap items-center gap-2">
          {!comment.handedOffAt && <input type="checkbox" aria-label={'选择批注：' + labelFor(comment)} checked={selected.includes(comment.id)} disabled={busy || (selected.length >= handoffLimit && !selected.includes(comment.id))}
            onChange={event => setSelected(existing => event.target.checked ? [...existing, comment.id] : existing.filter(id => id !== comment.id))} />}
          <span className="font-mono text-xs">{labelFor(comment)}</span>
          <Badge tone={comment.handedOffAt ? 'green' : 'neutral'}>{comment.handedOffAt ? '已交回' : '待交回'}</Badge>
        </div>
        <p className="whitespace-pre-wrap">{comment.text}</p>
      </li>)}</ul>
      {!!current.some(item => !item.handedOffAt) && <Button type="button" size="sm" disabled={busy || selected.length === 0} onClick={() => void handoff()}>
        交回原 Agent（{selected.length}）
      </Button>}
      {selected.length >= handoffLimit && <p className="text-muted">一次最多交回 {handoffLimit} 条。其余可分批交回。</p>}
    </section>}
    {(comments??[]).some(c=>c.handedOffAt) && <CommentVerification key={runId+':'+nodeId+':'+reviewTarget?.attempt+':'+reviewTarget?.commit} ticket={reworkTicket} runId={runId} nodeId={nodeId}
      target={reviewTarget&&version?.commit===reviewTarget.commit&&version.baseCommit===reviewTarget.baseCommit?reviewTarget:null}
      comments={(comments??[]).filter(c=>c.handedOffAt)} reload={reloadReviews}/>}
    {history.length > 0 && <details className="rounded-xl border border-line p-2.5">
      <summary className="cursor-pointer text-xs font-medium">历史版本批注（{history.length}）</summary>
      <ul className="mt-1.5 space-y-2">{history.map(comment => <li key={comment.id} className="space-y-0.5 [overflow-wrap:anywhere]">
        <Badge tone="amber">旧提交 {comment.commit.slice(0, 9)}</Badge>
        <p className="whitespace-pre-wrap">{comment.text}</p>
      </li>)}</ul>
      <p className="mt-1 text-muted">不会把旧批注转交到当前提交。</p>
    </details>}
    {error && <p role="alert" className="text-danger">{error}</p>}
    {notice && <p role="status" className="text-success">{notice}</p>}
  </div>;
}
