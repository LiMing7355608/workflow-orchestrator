import { RoundedSelect } from '../components/ui/RoundedSelect';
import { ArrowUpRight, FileCheck2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';

import { Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { fetchMeetings } from '../lib/api';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';
import type { MeetingSummary } from '../types/operations';
import './tooling-surfaces.css';

type ProposalFilter = '' | 'decide' | 'refresh' | 'draft' | 'report';

function groupOf(meeting: MeetingSummary): Exclude<ProposalFilter, ''> {
  if (meeting.needsAdjudication) return 'decide';
  if (meeting.reportStale) return 'refresh';
  return meeting.reportOutcome ? 'report' : 'draft';
}
const groups = [
  { id: 'decide', title: '待你裁决', detail: '需要人工选择或确认' },
  { id: 'refresh', title: '待更新', detail: '现有交付需重新核对' },
  { id: 'draft', title: '未交付', detail: '已有提案，尚未生成报告' },
  { id: 'report', title: '有交付', detail: '可查阅报告与复核结果' },
] as const;

export function ProposalEmpty({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  return <section aria-labelledby="proposal-empty-title" data-proposal-empty=""
    className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-6 sm:px-6 sm:py-8">
    <div className="flex min-w-0 flex-1 basis-64 items-center gap-3">
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent">
        <FileCheck2 className="size-[18px]" strokeWidth={1.65} />
      </span>
      <div className="min-w-0">
        <h2 id="proposal-empty-title" className="text-sm font-semibold text-ink">{filtered ? '没有符合条件的方案' : '还没有会议提案'}</h2>
        <p className="mt-1 text-xs leading-5 text-muted">{filtered ? '清除筛选后，可以查看全部方案。' : '会议产生提案后，可以在这里查看内容与裁决结果。'}</p>
      </div>
    </div>
    {filtered ? <Button size="sm" variant="secondary" onClick={onClear}>清除筛选</Button> :
      <Link className={buttonStyles({ size: 'sm', variant: 'secondary' })} to="/meetings">前往会议协作<ArrowUpRight aria-hidden="true" className="size-3.5"/></Link>}
  </section>;
}

export function ProposalCenterPage() {
  usePageTitle('方案中心');
  const { data, loading, source, reload } = useApiResource(fetchMeetings, []);
  useLiveRefresh(source === 'live', reload, { refreshIntervalMs: 500, accepts: ({ raw }) => !raw?.type || raw.type === 'meeting.updated' });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ProposalFilter>('');
  const search = query.trim().toLocaleLowerCase();
  const proposals = data.filter((meeting) => meeting.hasProposal || meeting.reportOutcome);
  const visible = proposals.filter((meeting) => meeting.title.toLocaleLowerCase().includes(search) &&
    (!status || groupOf(meeting) === status));

  return <div className="studio-page max-w-[1150px]">
    <PageHeading title="方案中心" detail="查阅会议提案、人工裁决状态和已经保存的交付。" />
    {source === 'live' && <section className="tooling-stat-grid mb-4" aria-label="方案处理状态">
      {groups.map((item) => <button type="button" key={item.id} className="tooling-stat"
        aria-pressed={status === item.id} onClick={() => setStatus(status === item.id ? '' : item.id)}>
        <span className="tooling-stat-number">{proposals.filter((entry) => groupOf(entry) === item.id).length}</span>
        <strong>{item.title}</strong><small>{item.detail}</small>
      </button>)}
    </section>}
    <Card>
      <div className="studio-toolbar">
        <SearchControl label="搜索提案所属会议" value={query} onChange={setQuery} />
        <RoundedSelect className="studio-control text-xs" aria-label="方案状态" value={status} onChange={(event) => setStatus(event.target.value as ProposalFilter)}>
          <option value="">全部方案</option>{groups.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </RoundedSelect>
        <span className="ml-auto text-xs tabular-nums text-muted">{visible.length} 场会议</span>
      </div>
      {loading && !data.length ? <div className="p-3"><Notice tone="loading">正在读取方案…</Notice></div> :
        source !== 'live' ? <div className="p-4"><Notice tone="warning">暂时无法读取方案。<Button size="sm" variant="ghost" onClick={reload}>重试</Button></Notice></div> :
        !visible.length ? <ProposalEmpty filtered={proposals.length > 0} onClear={() => { setQuery(''); setStatus(''); }} /> :
          <ul className="divide-y divide-line">
            {visible.map((meeting) => {
              const target = meeting.needsAdjudication ? 'adjudication' : 'review' + (meeting.reportOutcome ? '&section=report' : '');
              return <li key={meeting.id}>
                <Link className="studio-list-row tooling-live-row" to={`/meetings/${meeting.id}?tab=${target}`}>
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
                  <ArrowUpRight className="tooling-arrow size-4 shrink-0 text-muted" aria-hidden="true" />
                </Link>
              </li>;
            })}
          </ul>}
    </Card>
  </div>;
}
