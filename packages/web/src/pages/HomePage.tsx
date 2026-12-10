import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Hand,
  Compass,
  Plus,
} from 'lucide-react';
import './entry-surfaces.css';
import { Link } from 'react-router-dom';
import { PipelineStrip } from '../components/home/PipelineStrip';
import { RecentRunItem } from '../components/home/RecentRunItem';
import { RunOverview } from '../components/home/RunOverview';
import { StatCard } from '../components/home/StatCard';
import { buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { PageHeading, PanelHeading } from '../components/ui/Workspace';
import { seedRuns } from '../data/seed';
import { priorityRun } from '../lib/run-focus';
import { fetchRuns } from '../lib/api';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';

export function HomePage() {
  usePageTitle('工作台');

  const { data: runs, source, reload } = useApiResource(fetchRuns, seedRuns);
  useLiveRefresh(source === 'live', reload);

  const runningCount = runs.filter((run) => run.status === 'running').length;
  const waitingCount = runs.filter(
    (run) => run.status === 'waiting_for_boss',
  ).length;
  const completedCount = runs.filter(
    (run) => run.status === 'completed',
  ).length;

  const recentRuns = [...runs]
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )
    .slice(0, 3);

  const attention = priorityRun(runs);

  return (
    <div className="studio-page max-w-[1260px]">
      <PageHeading title="工作台" detail="从规格到交付，在这里跟进每一次运行。" actions={<>
        <Link to="/meetings" className={buttonStyles({ variant: 'secondary' })}>会议协作</Link>
        <Link to="/new" className={buttonStyles()}><Plus className="size-4" />新建运行</Link>
      </>} />

      <section className="desk-focus entry-priority" aria-label="优先事项">
        <div className="desk-marker"><Compass aria-hidden="true" className="size-5" /></div>
        <div className="desk-copy">
          <p className="desk-kicker">{source === 'seed' ? '示例工作区' : '当前工作区'} · 优先事项</p>
          <h2>{attention ? attention.title : '没有待处理的审批、失败或任务草案'}</h2>
          <p>{attention ? attention.status === 'waiting_for_boss' ? '正在等人工决定。先看审批节点，再核对上游交付。' : attention.status === 'failed' ? '运行受阻。先看具体原因，再决定是否重试。' : '已生成任务草案。先核对依赖与验收条件，再开始执行。' : '可以继续跟踪运行中的任务，也可以从一份新规格开始。'}</p>
        </div>
        <Link className="desk-link" to={attention ? '/runs/' + encodeURIComponent(attention.id) + (attention.planDraft && attention.status === 'draft' ? '?view=plan' : '') : '/runs'}>
          {attention ? '打开运行' : '查看运行'}<ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </section>
      <section
        className="entry-stat-grid mt-4 grid grid-cols-3 gap-3"
        aria-label="运行概览"
      >
        <StatCard to="/runs?status=running"
          label="运行中"
          value={runningCount}
          hint="正在执行的编排"
          icon={Activity}
          tone="blue"
        />
        <StatCard to="/runs?status=waiting_for_boss"
          label="待你处理"
          value={waitingCount}
          hint="等待人工决定"
          icon={Hand}
          tone="amber"
        />
        <StatCard to="/runs?status=completed"
          label="已完成"
          value={completedCount}
          hint="已交付的编排"
          icon={CheckCircle2}
          tone="green"
        />
      </section>

      <section className="mt-8 grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start gap-3 max-[950px]:grid-cols-1">
        <div>
          <div className="flex items-end justify-between gap-4">
            <PanelHeading
              title="最近运行"
              detail="按最近更新时间排列"
            />
            <Link
              to="/runs"
              className="inline-flex items-center gap-1 text-[11px] text-muted transition-colors hover:text-ink"
            >
              查看全部
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.8} />
            </Link>
          </div>

          <Card className="mt-3 divide-y divide-line overflow-hidden">
            {!recentRuns.length && <p className="p-5 text-muted">还没有运行记录。新建一次运行后，它会出现在这里。</p>}
            {recentRuns.map((run) => (
              <RecentRunItem key={run.id} run={run} />
            ))}
          </Card>
        </div>

        <div>
          <PanelHeading
            title="运行概览"
            detail="按状态统计"
          />
          <RunOverview runs={runs} className="mt-3" />
        </div>
      </section>
      <details className="studio-disclosure mt-5">
        <summary className="cursor-pointer font-medium">工作流阶段</summary>
        <PipelineStrip className="mt-3" />
      </details>
    </div>
  );
}
