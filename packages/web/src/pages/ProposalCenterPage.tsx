import { ArrowUpRight, FileCheck2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';

import { Notice, PageHeading, SearchControl } from '../components/ui/Workspace';
import { fetchMeetings } from '../lib/api';
import { useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { usePageTitle } from '../lib/use-page-title';
import type { MeetingSummary } from '../types/operations';
import './tooling-surfaces.css';
import './proposal-center.css';

type ProposalFilter = '' | 'decide' | 'refresh' | 'draft' | 'report';

function groupOf(meeting: MeetingSummary): Exclude<ProposalFilter, ''> {
  if (meeting.needsAdjudication) return 'decide';
  if (meeting.reportStale) return 'refresh';
  return meeting.reportOutcome ? 'report' : 'draft';
}
const groups = [
  { id: 'decide', title: '待裁决' },
  { id: 'refresh', title: '待更新' },
  { id: 'draft', title: '未交付' },
  { id: 'report', title: '有交付' },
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
  const { data, loading, connected, reload, refresh } = useLiveSnapshot(() => fetchMeetings(AbortSignal.timeout(8_000)));
  useLiveRefresh(connected, refresh, { refreshIntervalMs: 500, accepts: ({ raw }) => !raw?.type || raw.type === 'meeting.updated' });
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<ProposalFilter>('');
  const search = query.trim().toLocaleLowerCase();
  const proposals = (data ?? []).filter((meeting) => meeting.hasProposal || meeting.reportOutcome);
  const matching = proposals.filter((meeting) => meeting.title.toLocaleLowerCase().includes(search));
  const visible = matching.filter(meeting => !status || groupOf(meeting) === status);
  const categories = [{ id: '', title: '全部方案' }, ...groups] as const;

  return <div className="studio-page max-w-[1150px]">
    <PageHeading title="方案中心" actions={<Link className={buttonStyles({size:'sm',variant:'secondary'})} to="/documents">阅读项目计划书<ArrowUpRight size={14} aria-hidden="true"/></Link>}/>
    <Card>
      {proposals.length > 0 && <div className="proposal-tools">
        <div className="proposal-filters" role="group" aria-label="方案状态">
          {categories.map(item => <button type="button" key={item.id}
            aria-pressed={status === item.id} onClick={() => setStatus(item.id)}>
            {item.title} <span>{item.id ? matching.filter(entry => groupOf(entry) === item.id).length : matching.length}</span>
          </button>)}
        </div>
        <SearchControl inputRef={searchRef} label="搜索提案所属会议" value={query} onChange={setQuery} />
        <p className="sr-only" role="status">匹配 {visible.length} 条方案</p>
      </div>}
      {loading ? <div className="p-3"><Notice tone="loading">正在读取方案…</Notice></div> :
        !data ? <div className="p-4"><Notice tone="warning">暂时无法读取方案。<Button size="sm" variant="ghost" onClick={reload}>重试</Button></Notice></div> :
        !visible.length ? <ProposalEmpty filtered={proposals.length > 0} onClear={() => {
          setQuery(''); setStatus(''); searchRef.current?.focus();
        }} /> :
          <ul className="divide-y divide-line">
            {visible.map((meeting) => {
              const target = meeting.needsAdjudication ? 'adjudication' : 'review' + (meeting.reportOutcome ? '&section=report' : '');
              return <li key={meeting.id}>
                <Link className="studio-list-row tooling-live-row" to={`/meetings/${encodeURIComponent(meeting.id)}?tab=${target}`}>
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
