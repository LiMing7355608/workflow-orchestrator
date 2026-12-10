import { MonitorPlay } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { closeWorkspacePreview, startWorkspacePreview } from '../../lib/workspace-preview-api';
import { Button } from '../ui/Button';

import { isolatedPreview } from '../../lib/workspace-preview-document';

export function WorkspacePreviewPanel({runId, nodeId, commit}: {runId: string; nodeId: string; commit: string}) {
  const [preview, setPreview] = useState<{ id: string; document: string; expiresAt: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => { setError('预览已过期，可重新打开。'); setPreview(null); },
      Math.max(0, Date.parse(preview.expiresAt) - Date.now()));
    return () => { clearTimeout(timer); closeWorkspacePreview(preview.id); };
  }, [preview]);

  async function open() {
    setPending(true);
    setError('');
    let opened: string | undefined;
    try {
      const result = await startWorkspacePreview(runId, nodeId, commit);
      opened = result.id;
      if (!active.current) { closeWorkspacePreview(opened); return; }
      setPreview({ id: opened, expiresAt: result.expiresAt, document: isolatedPreview(result.html, result.assetBase) });
    } catch (failure) {
      if (opened) closeWorkspacePreview(opened);
      if (active.current) setError((failure as Error).message);
    } finally {
      if (active.current) setPending(false);
    }
  }

  return <section aria-label="工作区预览" className="space-y-2 rounded-xl border border-line bg-surface p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <h4 className="flex items-center gap-2 text-xs font-semibold text-ink"><MonitorPlay className="size-4 text-accent" />工作区预览</h4>
        <p className="mt-1 text-xs text-muted">已发布版本 <code>{commit.slice(0, 8)}</code> · 仅渲染静态页面，不运行脚本或后端，不等于验收通过。</p>
      </div>
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => preview ? setPreview(null) : void open()}>
        {pending ? '正在准备…' : preview ? '关闭预览' : '运行静态预览'}
      </Button>
    </div>
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    {preview && <iframe title="已发布页面的隔离预览" className="h-96 w-full rounded-lg border border-line bg-white"
      sandbox="" referrerPolicy="no-referrer" srcDoc={preview.document} />}
  </section>;
}
