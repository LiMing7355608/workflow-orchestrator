import { ChevronRight, Plus, Search, UserRound } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useEffect } from 'react';
import { fetchRuntime } from '../../lib/api';
import { useApiResource } from '../../lib/use-api';
import { useIdentity } from '../../lib/identity-store';
import { buttonStyles } from '../ui/Button';
import { routeLabel, routeSection } from './navigation';
import './navigation-chrome.css';

export function Topbar({ openShortcuts }: { openShortcuts: () => void }) {
  const { pathname } = useLocation();
  const title = routeLabel(pathname);
  const section = routeSection(pathname);
  const { data: runtime, loading, reload } = useApiResource(fetchRuntime, null);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [reload]);
  const label = runtime ? runtime.runner === 'mock' ? '本地服务 · 回放模式' : '本地服务已连接'
    : loading ? '正在连接本地服务' : '本地服务未连接';
  const actor = useIdentity((state) => state.actor);

  return (
    <header className="studio-topbar">
      <div className="flex min-w-0 items-center gap-2 text-[12px]">
        {section && <><span className="studio-topbar-brand text-muted">{section}</span>
          <ChevronRight className="studio-topbar-brand size-3 text-passive" aria-hidden="true" /></>}
        <span key={title} className="studio-route-name truncate font-medium text-ink">{title}</span>
      </div>
      <div className="studio-session-context">
        <button type="button" className="studio-quick-mobile" aria-label="快速跳转" aria-haspopup="dialog" onClick={openShortcuts}>
          <Search size={16} aria-hidden="true" />
        </button>
        {pathname !== '/new' && <Link to="/new" className={buttonStyles({ size: 'sm', variant: 'secondary', className: 'studio-mobile-create' })}>
          <Plus className="size-3.5" aria-hidden="true" />新建运行
        </Link>}
        <span className="studio-source-indicator" role="status" data-live={Boolean(runtime) && runtime?.runner !== 'mock'} title="表示本地服务的连接与执行模式；数据来源以页面内的标注为准">
          <span className="studio-source-dot" aria-hidden="true" />
          <span>{label}</span>
        </span>
        <span className="studio-actor" title={`当前审批人：${actor}（可在审批卡片修改）`}>
          <UserRound aria-hidden="true" /><span className="sr-only">当前审批人：</span><span className="truncate">{actor}</span>
        </span>
      </div>
    </header>
  );
}
