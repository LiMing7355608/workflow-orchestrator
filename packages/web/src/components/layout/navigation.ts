import { BookOpenText, Activity, CircleCheck, CirclePause, FilePenLine, Hand, OctagonAlert, AppWindow, Bot, Files, History, LayoutDashboard, SlidersHorizontal, UsersRound } from 'lucide-react';

export const recentStatus = {
  running: [Activity, '运行中'], waiting_for_boss: [Hand, '待处理'], failed: [OctagonAlert, '失败'],
  completed: [CircleCheck, '已完成'], paused: [CirclePause, '已暂停'], draft: [FilePenLine, '草稿'],
} as const;

export const navigation = [
  { label: '工作流程', items: [
    { to: '/', label: '工作台', short: '概览', icon: LayoutDashboard },
    { to: '/meetings', label: '会议协作', short: '会议', icon: UsersRound },
    { to: '/proposals', label: '方案中心', short: '方案', icon: Files },
    { to: '/documents', label: '项目文档', short: '文档', icon: BookOpenText },
    { to: '/runs', label: '运行记录', short: '记录', icon: History },
    { to: '/preview', label: '运行与预览', short: '预览', icon: AppWindow },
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

/** Meeting details used to have a second back button in the title row. */
export function routeSectionParent(path: string) {
  return /^\/meetings\/[^/]+\/?$/.test(path) ? '/meetings' : undefined;
}

export function routeLabel(path: string) {
  if (path === '/new') return '新建运行';
  if (/^\/runs\/[^/]+\/compare\/?$/.test(path)) return '运行对比';
  if (/^\/runs\/[^/]+\/recovery\/?$/.test(path)) return '恢复工作台';
  if (path.startsWith('/runs/')) return '运行详情';
  return navigation.flatMap(({ items }) => items).find(({ to }) => matchesNavigation(path, to))?.label ?? '页面未找到';
}
