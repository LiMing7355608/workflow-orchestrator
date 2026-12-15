import { ArrowUpRight, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { RunStatus } from '../../types/workflow';

export function StatCard({ to, status, label, value, total, icon: Icon }: {
  to: string; status: RunStatus; label: string; value: number; total: number; icon: LucideIcon;
}) {
  return (
    <Link to={to} className="workbench-stat" data-run-state={status}
      title={status === 'waiting_for_boss' ? '仅统计正在等待人工确认的运行，不含会议或仍在执行的并行任务' : undefined}
      aria-label={label + ' · ' + value + ' 次运行，查看运行记录'}>
      <span><Icon size={16} aria-hidden="true" />{label}</span>
      <strong>{value}</strong>
      <ArrowUpRight size={14} className="workbench-open" aria-hidden="true" />
      <span className="workbench-track" aria-hidden="true">
        <span style={{ width: (total ? 100 * value / total : 0) + '%' }} />
      </span>
    </Link>
  );
}
