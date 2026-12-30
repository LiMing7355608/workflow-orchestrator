import { shortcutModifier } from '../../lib/platform';
import { ChevronRight, Plus, Search } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { buttonStyles } from '../ui/Button';
import { routeLabel, routeSection, routeSectionParent } from './navigation';
import './navigation-chrome.css';

export function Topbar({ openShortcuts }: { openShortcuts: () => void }) {
  const { pathname } = useLocation();
  const title = routeLabel(pathname);
  const section = routeSection(pathname);
  const parent = routeSectionParent(pathname);

  return (
    <header className="studio-topbar">
      <nav aria-label="面包屑导航" className="flex min-w-0 items-center gap-2 text-[12px]">
        {section && <>{parent ? <Link to={parent} className="studio-breadcrumb-back" aria-label={section + '：返回会议协作列表'} title="返回会议协作列表">{section}</Link> :
          <span className="studio-topbar-brand text-muted">{section}</span>}
          <ChevronRight className={parent ? 'studio-breadcrumb-arrow size-3 text-passive' : 'studio-topbar-brand size-3 text-passive'} aria-hidden="true" /></>}
        <span key={title} aria-current="page" className="studio-route-name truncate font-medium text-ink">{title}</span>
      </nav>
      <div className="studio-session-context">
        <button type="button" className="studio-quick-mobile" aria-label="快速跳转" aria-haspopup="dialog" title={'快速跳转 (' + shortcutModifier + '+K)'} onClick={openShortcuts}>
          <Search size={16} aria-hidden="true" />
        </button>
        {!['/', '/new', '/runs'].includes(pathname.replace(/\/$/, '') || '/') && <Link to="/new" className={buttonStyles({ size: 'sm', variant: 'secondary', className: 'studio-mobile-create' })}>
          <Plus className="size-3.5" aria-hidden="true" />新建运行
        </Link>}
      </div>
    </header>
  );
}
