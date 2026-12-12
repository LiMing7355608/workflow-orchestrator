import { ArrowRight, History, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { PipelineStrip } from '../components/home/PipelineStrip';
import { RecentRunItem } from '../components/home/RecentRunItem';
import { RunOverview } from '../components/home/RunOverview';
import { WorkbenchInbox } from '../components/home/WorkbenchInbox';
import { buttonStyles } from '../components/ui/Button';
import { PageHeading, PanelHeading } from '../components/ui/Workspace';
import { useRunListSource } from '../lib/run-list-source';
import { RunSourceNotice } from '../components/runs/RunSourceNotice';
import { usePageTitle } from '../lib/use-page-title';
import './entry-surfaces.css';
import '../components/home/workbench-design.css';

export function HomePage() {
  usePageTitle('工作台');
  const { runs, source, lastReadAt, reload, path } = useRunListSource();
  const hasData = source === 'demo' || lastReadAt !== undefined;
  const recentRuns = [...runs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 5);
  const guideRun = source === 'live' ? recentRuns[0] : undefined;

  return (
    <div className="studio-page max-w-[1260px] workspace-enter" data-workspace="home">
      <PageHeading title="工作台"
        detail={<div className="flex flex-wrap items-center gap-2">
          <RunSourceNotice source={source} lastReadAt={lastReadAt} reload={reload} />
          {hasData && <span className="text-xs">· 共 {runs.length} 个</span>}
        </div>}
        actions={<>
          <Link to="/meetings" className={buttonStyles({ variant: 'secondary' })}>会议协作</Link>
          <Link to="/new" className={buttonStyles()}><Plus className="size-4" aria-hidden="true" />新建运行</Link>
        </>} />

      {hasData && <>
        <RunOverview runs={runs} path={path} />
        <div className="workbench-columns">
          <section className="workbench-panel" data-home-recent="" aria-label="最近运行">
            <PanelHeading title="最近运行" actions={
              <Link to={path('/runs')} className={buttonStyles({ size: 'sm', variant: 'secondary' })}>
                查看全部 <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            } />
            {!recentRuns.length && <div className="workbench-empty">
              <History aria-hidden="true" />
              <p>还没有运行记录</p>
              <Link to="/new" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>创建第一次运行</Link>
            </div>}
            {recentRuns.map(run => <RecentRunItem key={run.id} run={run} demo={source === 'demo'} />)}
          </section>
          {source !== 'demo' && <WorkbenchInbox runs={runs} live={source === 'live'} />}
        </div>
      </>}
      <PipelineStrip runId={guideRun?.id} hasPlan={Boolean(guideRun?.nodeCount)} recordsHref={path('/runs')} />
    </div>
  );
}
