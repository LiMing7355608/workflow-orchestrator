import {
  Activity,
  ArrowRight,
  OctagonAlert,
  Hand,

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
import { useRunListSource } from '../lib/run-list-source';
import { RunSourceNotice } from '../components/runs/RunSourceNotice';
import { WorkbenchInbox } from '../components/home/WorkbenchInbox';
import { usePageTitle } from '../lib/use-page-title';

export function HomePage() {
  usePageTitle('工作台');

  const { runs, source, lastReadAt, reload, path } = useRunListSource();
  const hasData = source === 'demo' || lastReadAt !== undefined;

  const runningCount = runs.filter((run) => run.status === 'running').length;
  const waitingCount = runs.filter(
    (run) => run.status === 'waiting_for_boss',
  ).length;
  const failedCount = runs.filter((run) => run.status === 'failed').length;

  const recentRuns = [...runs]
    .sort(
      (a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    )
    .slice(0, 3);
  const guideRun = source === 'live' ? recentRuns[0] : undefined;



  return (
    <div className="studio-page max-w-[1260px] workspace-enter" data-workspace="home">
      <PageHeading title="工作台" detail="从规格到交付，在这里跟进每一次运行。" actions={<>
        <Link to="/meetings" className={buttonStyles({ variant: 'secondary' })}>会议协作</Link>
        <Link to="/new" className={buttonStyles()}><Plus className="size-4" />新建运行</Link>
      </>} />


      <RunSourceNotice source={source} lastReadAt={lastReadAt} reload={reload} />
      {hasData && <><section
        className="entry-stat-grid mt-5 grid grid-cols-3 gap-3"
        aria-label="运行概览"
      >
        <StatCard to={path('/runs?status=running')}
          label="运行中"
          value={runningCount}
          hint="正在执行的编排"
          icon={Activity}
          tone="blue"
        />
        <StatCard to={path('/runs?status=waiting_for_boss')}
          label="待你处理"
          value={waitingCount}
          hint="等待人工决定"
          icon={Hand}
          tone="amber"
        />
        <StatCard to={path('/runs?status=failed')}
          label="失败"
          value={failedCount}
          hint="查看失败原因与证据"
          icon={OctagonAlert}
          tone="red"
        />
      </section>

      <section className="home-workspace-grid mt-7">
        <section className="home-run-list" aria-label="最近运行">
          <div className="flex items-end justify-between gap-4">
            <PanelHeading
              title="最近运行"
              detail="按最近更新时间排列"
            />
            <Link
              to={path('/runs')}
              className="inline-flex items-center gap-1 text-[11px] text-muted transition-colors hover:text-ink"
            >
              查看全部
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.8} />
            </Link>
          </div>

          <Card className="mt-3 divide-y divide-line overflow-hidden">
            {!recentRuns.length && <p className="p-5 text-muted">还没有运行记录。新建一次运行后，它会出现在这里。</p>}
            {recentRuns.map((run) => (
              <RecentRunItem key={run.id} run={run} demo={source === 'demo'} />
            ))}
          </Card>
        </section>

        <aside aria-label="运行状态与需确认事项">
          <section aria-label="运行概览">
          <PanelHeading
            title="运行概览"
            detail="按状态统计"
          />
          <RunOverview runs={runs} path={path} className="mt-3" />
          </section>
          {source !== 'demo' && <section className="home-attention" aria-label="需确认事项">
            <WorkbenchInbox runs={runs} live={source === 'live'} />
          </section>}
        </aside>
      </section></>}
      <PipelineStrip className="mt-5" runId={guideRun?.id} hasPlan={Boolean(guideRun?.nodeCount)} recordsHref={path('/runs')} />
    </div>
  );
}
