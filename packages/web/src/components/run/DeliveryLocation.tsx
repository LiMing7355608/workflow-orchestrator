import { useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Copy, Folder, PackageCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import type { SavedTaskFiles } from '../../types/workflow';

type Props = {
  path: string; runId: string; published: boolean;
  delivery?: SavedTaskFiles; children?: ReactNode;
};

export function DeliveryLocation({ path, runId, published, delivery, children }: Props) {
  const [notice, setNotice] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const folder = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
  const modernRun = /^[a-z0-9-]+-[0-9a-f]{12}(?:-\d+)?$/.test(folder);
  const artifact = published ? delivery?.artifact : undefined;
  const id = artifact?.id || (published || modernRun ? folder : runId);
  const Icon = published ? PackageCheck : Folder;
  async function copyPath() {
    try {
      await navigator.clipboard.writeText(path);
      setNotice('已复制');
    } catch {
      if (details.current) details.current.open = true;
      setNotice('请选中下方路径复制');
    }
  }
  return <section data-delivery-location="" aria-label={published ? '集成交付目录' : '本次交付目录'}
    className="rounded-xl border border-line bg-surface px-4 py-3.5 text-xs text-ink">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-canvas text-accent"><Icon size={18} aria-hidden="true"/></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3 className="text-sm font-semibold">{published ? '集成交付' : '交付目录'}</h3>
            <span className="text-[11px] text-muted">{published ? (delivery ? delivery.fileCount + ' 个源文件' : '已生成') : '待集成'}</span>
          </div>
          <p className="mt-1 select-all break-all font-mono text-xs text-muted" title={id}>{id}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Button size="sm" variant="secondary" onClick={() => void copyPath()} aria-label="复制完整交付路径">
          {notice === '已复制' ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
          {notice === '已复制' ? '已复制' : '复制路径'}
        </Button>
        <span role="status" aria-live="polite" className={notice && notice !== '已复制' ? 'text-xs text-muted' : 'sr-only'}>{notice}</span>
      </div>
    </div>
    <details ref={details} className="group mt-3 border-t border-line pt-2.5 text-muted">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-[11px] hover:text-ink focus-visible:outline">
        <ChevronRight size={13} aria-hidden="true" className="transition-transform group-open:rotate-90 motion-reduce:transition-none"/>本地保存路径
      </summary>
      <p className="mt-2 select-all break-all rounded-lg bg-canvas px-2.5 py-2 font-mono text-xs text-ink">{path}</p>
      {published ? <p className="mt-1.5">{artifact?.sourceVersion ? '项目声明版本：' + artifact.sourceVersion : '未记录项目声明版本。交付批次不是软件版本号。'}</p>
        : <p className="mt-1.5">{modernRun ? '此目录用于正式交付。节点文件和恢复草稿可在运行记录中查看。' : '保留历史目录原名。节点文件和恢复草稿可在运行记录中查看。'}</p>}
    </details>
  </section>;
}
