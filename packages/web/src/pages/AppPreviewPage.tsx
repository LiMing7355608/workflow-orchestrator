import { AppWindow, ArrowRight, Code2, Images, ExternalLink, GitBranch, ListChecks, RefreshCw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { RunVersionBadge } from '../components/run/RunVersionBadge';
import { RunStatusBadge } from '../components/run/RunStatusBadge';
import { previousRun, runDisplayTitle, runGeneration, runVersion } from '../lib/run-version';
import { recentStatus } from '../components/layout/navigation';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { MeetingDecisionTrace } from '../components/run/MeetingDecisionTrace';
import { RoundedSelect } from '../components/ui/RoundedSelect';
import { Notice, PageHeading } from '../components/ui/Workspace';
import { usePageTitle } from '../lib/use-page-title';
import { useRunListSource } from '../lib/run-list-source';
import { TaskSource } from './ArtifactWorkbenchPage';
import { PublishedTasks } from './DeliveryLibraryPage';
import { RuntimePanel } from './RuntimePanel';
import { ShowcasePanel, ConditionalDesktopPackage } from './ShowcasePanel';
import { VisualRunReview } from './VisualReviewPage';
import './app-preview.css';

const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function PreviewRecords() {
  const [params, setParams] = useSearchParams();
  const { runs, source, reload } = useRunListSource();
  const pick = params.getAll('runId');
  const ordered = [...runs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const matches = ordered.filter(run => run.id === pick[0]);
  const run = pick.length === 1 && matches.length === 1 ? matches[0] : undefined;
  const version = run && runVersion(run);
  const parent = run && previousRun(run);
  const pinned = ['nodeId', 'expectedCommit', 'expectedRevision'].some(key => params.has(key));
  const visual = params.get('visual') === '1';
  const portable=typeof document!=='undefined'&&!!document.querySelector('meta[name="workflow-portable-showcase"]');
  const showcase=portable||params.get('showcase')==='1';
  const files = !visual && (pinned || params.get('files') === '1');
  if (source === 'checking') return <Notice tone="loading">正在读取运行记录…</Notice>;
  if (source !== 'live') return <Notice tone="warning">
    无法核对本机运行记录，已暂停操作。正在运行的应用可能仍在后台。
    <Button variant="ghost" size="sm" onClick={reload}>重新连接</Button>
  </Notice>;
  if (!ordered.length) return <Card className="app-preview-intro">
    <AppWindow aria-hidden="true" />
    <h2>还没有运行记录</h2>
    <p>新建运行并完成应用集成后，就能在这里启动成品。</p>
    <Link className={buttonStyles({ size: 'sm' })} to="/new">新建运行<ArrowRight className="size-4" /></Link>
  </Card>;

  return <>
    <div className="app-preview-picker">
      <label htmlFor="app-preview-run">运行记录</label>
      <RoundedSelect id="app-preview-run" data-preview-run="" value={run?.id ?? ''}
        onChange={event => setParams({ runId: event.currentTarget.value })}>
        <option value="" disabled>选择要预览的运行…</option>
        {ordered.map(entry => <option key={entry.id} value={entry.id}>
          {runDisplayTitle({ ...entry, title: entry.title || entry.id })} · {entry.conditionalDelivery?.status==='conditional-completed'?'条件交付完成':recentStatus[entry.status][1]} · {Number.isFinite(Date.parse(entry.updatedAt))
            ? date.format(Date.parse(entry.updatedAt)) : ''} · {entry.id}
        </option>)}
      </RoundedSelect>
      <Button aria-label="刷新运行记录" variant="ghost" size="icon" onClick={reload}>
        <RefreshCw aria-hidden="true" className="size-4" />
      </Button>
      {run && <Link to={'/runs/' + encodeURIComponent(run.id)}
        className={buttonStyles({ size: 'sm', variant: 'ghost' })}>
        运行详情<ExternalLink className="size-3.5" aria-hidden="true" />
      </Link>}
    </div>
    {run ? <div key={run.id} data-preview-selected={run.id} className="min-w-0">
      {version && <div className="app-preview-version" aria-label="当前预览版本">
        <RunVersionBadge run={run} />
        <RunStatusBadge conditional={run.conditionalDelivery} status={run.status} recoveryHold={Boolean(run.recoveryIssue)} hasGraph={run.nodeCount > 0} />
        <span className="app-preview-version-detail" title={run.id}>独立运行记录 <code>{run.id}</code></span>
        {parent && <Link className="max-w-full" title={parent.version + ' · ' + (parent.title || parent.id)} to={'/runs/' + encodeURIComponent(parent.id)}><GitBranch aria-hidden="true" className="size-3.5" /><span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">承接 {parent.version} · {parent.title || parent.id}</span></Link>}
      </div>}
      {['run-my70krft-bf30d492','run-iteration-c87d33a7-4cd2-46c0-912d-fa3bc930c420'].includes(run.id)&&<div className="flex gap-2 items-center px-2 py-2"><span className="text-xs text-muted">查看版本</span><Button disabled={portable} title={portable?'原交付仅可在展示入口下载':''} size="sm" variant={!showcase?'secondary':'ghost'} onClick={()=>{const next=new URLSearchParams(params);next.delete('showcase');setParams(next);}}>原交付</Button><Button size="sm" variant={showcase?'secondary':'ghost'} onClick={()=>{const next=new URLSearchParams(params);next.set('showcase','1');setParams(next);}}>展示优化版</Button></div>}
      <nav className="app-preview-modes" aria-label="预览内容">
        <Link aria-current={!files && !visual ? 'page' : undefined} to={'/preview?' + new URLSearchParams({ runId: run.id,...(showcase?{showcase:'1'}:{}) })}>
          <AppWindow aria-hidden="true" className="size-4" />启动与实时预览
        </Link>
        <Link data-preview-files="" aria-current={files ? 'page' : undefined}
          to={'/preview?' + new URLSearchParams({ runId: run.id, files: '1',...(showcase?{showcase:'1'}:{}) })}>
          <Code2 aria-hidden="true" className="size-4" />源码与静态检查
        </Link>
        <Link aria-current={visual ? 'page' : undefined} to={'/preview?' + new URLSearchParams({runId:run.id,visual:'1',...(showcase?{showcase:'1'}:{})})}>
          <Images aria-hidden="true" className="size-4" />视觉交付
        </Link>
      </nav>
      {!showcase && !visual && !files && !run.recoveryIssue && <MeetingDecisionTrace key={run.id} runId={run.id} surface="preview" />}
      {showcase?<ShowcasePanel key={run.id+String(visual)+String(files)} runId={run.id} mode={visual?'visual':files?'files':'runtime'}/> : visual ? <VisualRunReview key={run.id} runId={run.id}/> : files ? (pinned ? <TaskSource /> : <PublishedTasks runId={run.id} />) :
        run.conditionalDelivery?.status==='conditional-completed'?<><div className="flex items-center justify-between gap-2 text-xs text-muted px-2 py-1"><span>原候选包 · 本机独立预览（正式复演未验证）</span><a href={run.conditionalDelivery.packageUrl} className={buttonStyles({size:'sm',variant:'secondary'})}>下载已核验 ZIP</a></div><ConditionalDesktopPackage runId={run.id}/><RuntimePanel key={run.id} runId={run.id} title={run.title} generation={runGeneration(run)} canRepair={false}/></> : run.recoveryIssue ? <Notice tone="warning">这条运行记录需要先核对日志，暂不允许启动。</Notice> :
        <RuntimePanel key={run.id} runId={run.id} title={run.title} generation={runGeneration(run)} canRepair={run.status === 'completed'} />}
    </div> : pick.length || pinned ? <Notice tone="warning">
      未找到唯一匹配的本地运行。请重新选择记录，不会自动替换成其他版本。
    </Notice> : <Card className="app-preview-intro">
      <ListChecks aria-hidden="true" />
      <h2>先选择一条运行记录</h2>
      <p>识别集成应用的入口与所需环境，确认后才能在本机启动。也可以只查看任务源码。</p>
      <div className="app-preview-examples">静态网页<span />Vite<span />FastAPI<span />前后端组合</div>
    </Card>}
  </>;
}

export function AppPreviewPage() {
  usePageTitle('运行与预览');
  const [params] = useSearchParams();
  return <div className="studio-page app-preview-page">
    <PageHeading title="运行与预览" />
    {params.getAll('demo').includes('1')
      ? <Notice>示例回放不读取或启动本机应用。<Link className="underline" to="/preview">切换到本地记录</Link></Notice>
      : <PreviewRecords />}
  </div>;
}
