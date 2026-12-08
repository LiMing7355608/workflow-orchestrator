import { ChevronRight, Database } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useDataSource } from '../../lib/data-source';
import { useIdentity } from '../../lib/identity-store';
import { Avatar } from '../ui/Avatar';
import { Badge } from '../ui/Badge';

function getPageTitle(pathname: string): string {
  if (pathname === '/') {
    return '工作台';
  }
  if (pathname === '/new') {
    return '新建运行';
  }
  if (pathname === '/runs') {
    return '运行记录';
  }
  if (pathname.startsWith('/runs/')) {
    return '运行详情';
  }
  if (pathname === '/agents') {
    return 'Agent 管理';
  }
  if (pathname === '/meetings' || pathname.startsWith('/meetings/')) {
    return '会议协作';
  }
  return '页面未找到';
}

export function Topbar() {
  const location = useLocation();
  const title = getPageTitle(location.pathname);
  const live = useDataSource((state) => state.live);
  const actor = useIdentity((state) => state.actor);

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-2 border-b border-line bg-surface px-6 max-[900px]:px-4">
      <div className="flex min-w-0 items-center gap-2 text-[12px]">
        <span className="text-passive">SE Workflow</span>
        <ChevronRight className="h-3.5 w-3.5 text-passive" strokeWidth={1.8} />
        <span className="truncate font-medium text-ink">{title}</span>
      </div>

      <div className="flex items-center gap-3">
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
        <Avatar label={actor.slice(0, 1)} size="sm" />
      </div>
    </header>
  );
}
