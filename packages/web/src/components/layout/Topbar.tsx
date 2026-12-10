import { ChevronRight, Database, Plus } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useDataSource } from '../../lib/data-source';
import { useIdentity } from '../../lib/identity-store';
import { Avatar } from '../ui/Avatar';
import { Badge } from '../ui/Badge';
import { buttonStyles } from '../ui/Button';
import { routeLabel } from './navigation';

export function Topbar() {
  const location = useLocation();
  const title = routeLabel(location.pathname);
  const live = useDataSource((state) => state.live);
  const actor = useIdentity((state) => state.actor);

  return (
    <header className="studio-topbar">
      <div className="flex min-w-0 items-center gap-2 text-[12px]">
        <span className="studio-topbar-brand text-passive">SE Workflow</span>
        <ChevronRight className="studio-topbar-brand h-3.5 w-3.5 text-passive" strokeWidth={1.8} aria-hidden="true" />
        <span key={title} className="studio-route-name truncate font-medium text-ink">{title}</span>
      </div>

      <div className="flex items-center gap-3">
        <Link to="/new" className={buttonStyles({ size: 'sm', variant: 'secondary', className: 'studio-mobile-create' })}>
          <Plus className="size-3.5" aria-hidden="true" />新建运行
        </Link>
        <Badge
          tone={live ? 'green' : 'neutral'}
          dot
          className="max-[700px]:hidden"
        >
          <Database className="h-3 w-3" strokeWidth={1.8} />
          {live ? '实时数据' : '演示数据'}
        </Badge>
        {/* 当前审批人：审批记录里的 actor 就是这个名字，界面上得看得见 */}
        <span
          title="当前审批人（在审批卡片里可改）"
          className="max-w-[10rem] truncate text-[11px] text-muted max-[700px]:hidden"
        >
          {actor}
        </span>
        <span title={actor}><Avatar label={actor.slice(0, 1)} size="sm" /></span>
      </div>
    </header>
  );
}
