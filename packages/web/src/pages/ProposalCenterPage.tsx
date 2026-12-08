import { ArrowUpRight, FileCheck2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { fetchMeetings } from '../lib/api';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';

export function ProposalCenterPage() {
  usePageTitle('方案中心');
  const { data, loading, source, reload } = useApiResource(fetchMeetings, []);
  useLiveRefresh(source === 'live', reload, { refreshIntervalMs: 700 });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const proposals = data.filter((meeting) => meeting.hasProposal || meeting.reportOutcome);
  const visible = proposals.filter((meeting) => meeting.title.toLocaleLowerCase().includes(search) &&
    (!status || (status === 'decide' ? meeting.needsAdjudication : status === 'draft' ? !meeting.reportOutcome : meeting.reportOutcome)));

  return <div className="studio-page max-w-[1150px]">
    <PageHeading title="方案中心" detail="查阅会议提案、人工裁决状态和已经保存的交付。" />
    <Card>
      <div className="studio-toolbar">
        <SearchControl label="搜索提案所属会议" value={query} onChange={setQuery} />
        <select className="studio-control text-xs" aria-label="方案状态" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部方案</option><option value="draft">待交付</option><option value="decide">待人工裁决</option><option value="report">已有交付</option>
        </select>
        <span className="ml-auto text-xs tabular-nums text-muted">{visible.length} 场会议</span>
      </div>
      {loading && !data.length ? <div className="p-3"><Notice tone="loading">正在读取方案…</Notice></div> :
        !visible.length ? <EmptyState icon={FileCheck2} title={proposals.length ? '没有符合条件的方案' : '还没有会议提案'}
          description={proposals.length ? '可以清除筛选后再查看。' : '提案生成后会出现在这里，可返回原会议阅读复核与交付。'} /> :
          <ul className="divide-y divide-line">
            {visible.map((meeting) => {
              const target = meeting.needsAdjudication ? 'adjudication' : 'review' + (meeting.reportOutcome ? '&section=report' : '');
              return <li key={meeting.id}>
                <Link className="studio-list-row" to={`/meetings/${meeting.id}?tab=${target}`}>
                  <FileCheck2 className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold [overflow-wrap:anywhere]">{meeting.title}</p>
                    <p className="mt-1 text-xs text-muted">第 {meeting.round} 轮 · <time dateTime={meeting.updatedAt}>{new Date(meeting.updatedAt).toLocaleString('zh-CN')}</time></p>
                  </div>
                  <Badge tone={meeting.needsAdjudication || meeting.reportStale || meeting.reportOutcome === 'unresolved' ? 'amber' :
                    meeting.reportOutcome === 'converged' ? 'green' : 'neutral'}>
                    {meeting.needsAdjudication ? '待裁决' : meeting.reportStale ? '待更新' :
                      meeting.reportOutcome === 'converged' ? '已收敛' : meeting.reportOutcome === 'unresolved' ? '阶段方案' : '待交付'}
                  </Badge>
                  <ArrowUpRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
                </Link>
              </li>;
            })}
          </ul>}
    </Card>
  </div>;
}
