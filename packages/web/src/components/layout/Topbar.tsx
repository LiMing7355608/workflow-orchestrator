import { ChevronRight, Plus, Search, UserRound } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useDataSource } from '../../lib/data-source';
import { useIdentity } from '../../lib/identity-store';
import { buttonStyles } from '../ui/Button';
import { routeLabel, routeSection } from './navigation';
import './navigation-chrome.css';

export function Topbar({ openShortcuts }: { openShortcuts: () => void }) {
  const { pathname } = useLocation();
  const title = routeLabel(pathname);
  const section = routeSection(pathname);
  const live = useDataSource((state) => state.live);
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
        <span className="studio-source-indicator" role="status" data-live={live} title={live ? '当前显示本地服务数据' : '当前显示演示数据'}>
          <span className="studio-source-dot" aria-hidden="true" />
          <span>{live ? '实时数据' : '演示数据'}</span>
        </span>
        <span className="studio-actor" title={`当前审批人：${actor}（可在审批卡片修改）`}>
          <UserRound aria-hidden="true" /><span className="sr-only">当前审批人：</span><span className="truncate">{actor}</span>
        </span>
      </div>
    </header>
  );
}
