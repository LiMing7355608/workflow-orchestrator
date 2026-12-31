import { Library } from 'lucide-react';
import { useState } from 'react';

export function LibraryExample({ sidebar = false }: { sidebar?: boolean }) {
  const [pending, setPending] = useState(false);
  const open = typeof window !== 'undefined' && window.orchestratorDesktop?.openLibraryExample;
  if (!open) return null;
  return <button type="button" className={sidebar ? 'studio-quick-trigger' : 'my-3 flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900'}
    title="智慧图书馆 · 两轮历史运行、协作会议与实时预览" disabled={pending}
    onClick={async () => {
      setPending(true);
      try { await open(); }
      catch { window.alert('未能打开智慧图书馆，请检查桌面包内的展示档案。'); }
      finally { setPending(false); }
    }}>
    <Library className="size-4 shrink-0" aria-hidden="true" />
    <span className={sidebar ? 'studio-nav-label' : undefined}>{pending ? '正在打开…' : sidebar ? '智慧图书馆' : '示例项目 · 智慧图书馆　查看 V1 / V2 运行记录、会议与实时预览 ↗'}</span>
  </button>;
}
