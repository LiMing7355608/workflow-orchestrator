import { Download, MessagesSquare } from 'lucide-react';
import { fetchBlackboard } from '../../lib/api';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import { WorkDocumentPreview } from './WorkDocumentPreview';
import { Button } from '../ui/Button';

export function RunBlackboard({ runId, onDiscuss }: { runId: string; onDiscuss?: () => void }) {
  const { data, source, reload } = useApiResource(() => fetchBlackboard(runId), null);
  useLiveRefresh(source === 'live', reload, { runId, refreshIntervalMs: 600 });
  if (!data?.directory) return null;

  return (
    <details className="shrink-0 border-b border-line px-3 py-2.5">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 text-[12px] font-medium text-ink outline-offset-4">
        <MessagesSquare className="h-4 w-4 text-accent" />
        协作黑板
        <span className="ml-auto text-[11px] text-muted">{data.entries.length}</span>
      </summary>
      <div className="mt-2 space-y-2">
        <div className="break-all text-[10px] text-muted" title={data.directory}>{data.directory}</div>
        {data.archiveStatus === 'held' && <p className="text-xs text-warning">{data.releaseGate?.message}</p>}
        {data.hasOutput && (
          <a className="inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline" href={'/api/runs/' + encodeURIComponent(runId) + '/output' + (data.outputRevision ? '?revision=' + encodeURIComponent(data.outputRevision) : '')}>
            <Download className="h-3.5 w-3.5" />
            导出 ZIP
          </a>
        )}
        <ul className="space-y-1.5" aria-label="共享消息">
          {data.entries.map((entry) => (
            <li key={entry.id} className="min-w-0 space-y-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 font-medium text-muted">
                {entry.author}
                {entry.nodeId && <span className="break-all font-mono text-[10px]">{entry.nodeId}</span>}
                <time className="ml-auto text-passive" dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString('zh-CN')}</time>
              </div>
              <WorkDocumentPreview text={entry.text} />
            </li>
          ))}
          {!data.entries.length && <li className="text-[11px] text-muted">尚无共享消息。</li>}
        </ul>
        <p className="text-xs text-muted">黑板只展示协作记录。想调整任务，请向编排器反馈，不会发给所有成员。</p>
        {onDiscuss && <Button size="sm" variant="secondary" onClick={onDiscuss}>向编排器反馈</Button>}
      </div>
    </details>
  );
}
