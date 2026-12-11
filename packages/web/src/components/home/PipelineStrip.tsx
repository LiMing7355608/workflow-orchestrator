import { Activity, ChevronRight, FileText, GitBranch, Network } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/cn';

export function PipelineStrip({ className, runId, hasPlan, recordsHref = '/runs' }: {
  className?: string; runId?: string; hasPlan?: boolean; recordsHref?: string;
}) {
  const run = runId ? '/runs/' + encodeURIComponent(runId) : undefined;
  const steps = [
    { label: '设计规格', icon: FileText, to: '/new', detail: '新建运行并设计规格' },
    { label: '任务拆解', icon: Network, to: run && hasPlan ? run + '?view=plan' : undefined, detail: '打开最近运行的任务拆解' },
    { label: '流程编排', icon: GitBranch, to: run && hasPlan ? run + '?view=graph' : undefined, detail: '打开最近运行的编排图' },
    { label: '运行监控', icon: Activity, to: run ? run + '?view=monitor' : recordsHref, detail: run ? '打开最近运行的 Agent 监控' : '打开运行记录' },
  ];
  return <nav aria-label="流程导览" className={cn('home-workflow-guide',className)}>
    <p className="home-workflow-label">流程导览</p>
    <ol>{steps.map(({label,icon:Icon,to,detail}, index) => {
      const labelView = <><Icon aria-hidden="true" />{label}</>;
      return <li key={label}>
        {index > 0 && <ChevronRight aria-hidden="true" className="home-workflow-arrow" />}
        {to ? <Link to={to} className="home-workflow-step" aria-label={detail} title={detail}>{labelView}</Link> :
          <span className="home-workflow-step">{labelView}</span>}
      </li>;
    })}</ol>
  </nav>;
}
