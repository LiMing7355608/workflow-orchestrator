import { Activity, CircleCheck, CirclePause, FilePenLine, Hand, OctagonAlert, PackageOpen, Bot, Files, History, LayoutDashboard, SlidersHorizontal, UsersRound } from 'lucide-react';

export const recentStatus = {
  running: [Activity, '运行中'], waiting_for_boss: [Hand, '待处理'], failed: [OctagonAlert, '失败'],
  completed: [CircleCheck, '已完成'], paused: [CirclePause, '已暂停'], draft: [FilePenLine, '草稿'],
} as const;

export const navigation = [
  { label: '工作流程', items: [
    { to: '/', label: '工作台', short: '概览', icon: LayoutDashboard },
    { to: '/meetings', label: '会议协作', short: '会议', icon: UsersRound },
    { to: '/proposals', label: '方案中心', short: '方案', icon: Files },
    { to: '/runs', label: '运行记录', short: '记录', icon: History },
    { to: '/deliveries', label: '交付档案', short: '交付', icon: PackageOpen },
  ] },
  { label: '管理', items: [
    { to: '/agents', label: 'Agent 工作台', short: 'Agent', icon: Bot },
    { to: '/settings', label: '网页 API', short: 'API', icon: SlidersHorizontal },
  ] },
];

export function matchesNavigation(path: string, entry: string) {
  return path === entry || entry !== '/' && path.startsWith(entry + '/');
}

export function routeSection(path: string) {
  if (path === '/new') return navigation[0]?.label;
  return navigation.find(({ items }) => items.some(({ to }) => matchesNavigation(path, to)))?.label;
}

export function routeLabel(path: string) {
  if (path === '/new') return '新建运行';
  if (/^\/runs\/[^/]+\/compare\/?$/.test(path)) return '运行对比';
  if (/^\/runs\/[^/]+\/recovery\/?$/.test(path)) return '恢复工作台';
  if (path.startsWith('/runs/')) return '运行详情';
  if (path.startsWith('/deliveries/')) return '成果工作台';
  return navigation.flatMap(({ items }) => items).find(({ to }) => matchesNavigation(path, to))?.label ?? '页面未找到';
}
