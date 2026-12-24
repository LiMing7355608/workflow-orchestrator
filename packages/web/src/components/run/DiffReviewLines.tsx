import { Link } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import { fetchDiffComments, type DiffComment, type DiffVersion } from '../../lib/api';
import type {ReviewReworkTicket} from '../../lib/api';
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
const sameVersion = (comment: DiffComment, version?: DiffVersion) =>
  Boolean(version && comment.baseCommit === version.baseCommit && comment.commit === version.commit);
const color = { meta: 'font-medium text-accent', context: 'text-ink', add: 'bg-emerald-50 text-emerald-900', remove: 'bg-rose-50 text-rose-800' };
const lineLabel = (line?: DiffLine) => line?.newLine ? '新 ' + line.newLine + ' 行' : line?.oldLine ? '旧 ' + line.oldLine + ' 行' : '差异行';

export function DiffReviewLines({ patch, version, runId, nodeId }: {
  patch: string; version?: DiffVersion; runId: string; nodeId: string; agent: string;
}) {
  const lines = useMemo(() => parseDiffLines(patch), [patch]);
  const [expanded, setExpanded] = useState(false);
  const [comments, setComments] = useState<DiffComment[]>();
  const [reworkTicket,setReworkTicket]=useState<ReviewReworkTicket|null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!version) return;
    let active = true;
    void fetchDiffComments(runId, nodeId).then(result => {
      if (active) {setComments(result.comments);setReworkTicket(result.reworkTicket??null);}
    }, () => { if (active) setError('未能读取批注；请刷新后再试。'); });
    return () => { active = false; };
  }, [runId, nodeId, version]);

  const current = (comments ?? []).filter(comment => sameVersion(comment, version));
  const history = (comments ?? []).filter(comment => !sameVersion(comment, version));
  const marked = new Set(current.map(comment => comment.lineIndex));
  const labelFor = (comment: DiffComment) => comment.path
    ? comment.path + ' · ' + (comment.newLine ? '新 ' + comment.newLine + ' 行' : comment.oldLine ? '旧 ' + comment.oldLine + ' 行' : '差异行')
    : lineLabel(lines[comment.lineIndex]);

  return <div className="space-y-2">
    {!lines.length ? <p className="text-muted">这两个提交之间没有文件差异。</p> :
      <pre className="max-h-80 overflow-auto whitespace-pre rounded-lg bg-subtle py-1 font-mono text-[11px]" tabIndex={0} aria-label="采集到的代码差异">
        {lines.slice(0, expanded ? expandedCap : cap).map(line => {
          return <span key={line.index} className={'flex min-w-max items-center gap-1 px-1.5 leading-5 ' + color[line.kind]}>
            <span aria-hidden="true" className="inline-block w-7 shrink-0 text-right font-normal text-muted">{line.oldLine ?? ''}</span>
            <span aria-hidden="true" className="inline-block w-7 shrink-0 text-right font-normal text-muted">{line.newLine ?? ''}</span>
            <span className="inline-block w-4 shrink-0 text-accent" title={marked.has(line.index)?'已有历史批注':undefined} aria-hidden="true">{marked.has(line.index)?'·':''}</span>
            <code className="pr-2">{line.text || ' '}</code>
          </span>;
        })}
      </pre>}
    {lines.length > cap && <Button size="sm" variant="secondary" onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起长差异' : '展开更多差异'}
    </Button>}
    {expanded && lines.length > expandedCap && <p className="text-muted">显示前 {expandedCap} 行；还有 {lines.length - expandedCap} 行未展开。</p>}
    <p className="text-muted">差异和历史批注只读。<Link className="text-accent underline" to={'/runs/'+encodeURIComponent(runId)+'?node='+encodeURIComponent(nodeId)}>查看此节点</Link>，向编排器反馈想法。</p>
    {([['当前提交',current],['历史版本',history]] as const).map(([label,rows])=>rows.length>0 && <details className="rounded-lg border border-line p-2" key={label}>
      <summary className="cursor-pointer">{label}批注 · {rows.length}</summary>
      <ul className="mt-2 space-y-2">{rows.map(c=><li key={c.id} className="rounded bg-subtle p-2 [overflow-wrap:anywhere]">
        <strong>{labelFor(c)}</strong> · {c.commit.slice(0,10)} · {c.handedOffAt?'历史已转交':'未转交'}
        <p className="whitespace-pre-wrap">{c.text}</p>
        {c.reviews?.map(r=><p key={r.id} className="mt-1 text-muted">{r.reviewer} · 第 {r.attempt} 轮 · {r.decision==='verify'?'已验证':'重新打开'}：{r.evidence}</p>)}
      </li>)}</ul>
    </details>)}
    {reworkTicket && <p className="text-muted">已记录历史返工单 · 第 {reworkTicket.attempt} 轮 · {reworkTicket.commentIds.length} 条</p>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </div>;
}
