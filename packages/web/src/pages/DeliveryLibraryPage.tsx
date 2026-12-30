import { ArrowUpRight, ChevronRight, FileStack, GitCommitHorizontal, PackageOpen, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RunVersionBadge } from '../components/run/RunVersionBadge';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Notice, SearchControl } from '../components/ui/Workspace';
import { fetchDeliveryIndex } from '../lib/api';
import { affectsDeliveryIndex, deliveryLink, deliveryMatches, type DeliveryEvidence, type DeliveryIndex, type DeliveryItem } from '../lib/delivery-library';
import { useLiveRefresh } from '../lib/use-api';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import './delivery-library.css';

const evidence = {
  failed: { label: '规则未通过', tone: 'red', detail: '本版有未通过的检查项，可在验收台核对具体结果。' },
  stale: { label: '凭证已过期', tone: 'amber', detail: '已有凭证与本版不匹配，不能沿用之前的结论。' },
  unverified: { label: '未核验', tone: 'neutral', detail: '缺少本版完整凭证，不能判定是否通过。个别检查通过不代表整项通过。' },
  passed: { label: '规则通过', tone: 'green', detail: '本版通过了配置的必过规则，不代表人工批准或实际功能已通过测试。' },
} as const;
const categories = ['all', 'failed', 'stale', 'unverified', 'passed'] as const;
const batchSize = 20;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function DeliveryRow({ item }: { item: DeliveryItem }) {
  const status = evidence[item.evidence] ?? evidence.unverified;
  const at = Date.parse(item.at);
  return <li>
    <details data-delivery-item="">
      <summary>
        <span className="delivery-icon"><FileStack aria-hidden="true" className="size-[18px]" /></span>
        <span className="delivery-title">
          <span className="block font-semibold">{item.nodeTitle || item.nodeId}</span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted"><RunVersionBadge run={item} /><span className="truncate">{item.runTitle || item.runId}</span></span>
        </span>
        <span className="delivery-meta">
          <span className="inline-flex items-center gap-1">
            <GitCommitHorizontal className="size-4" aria-hidden="true" />
            <code title={item.commit}>{item.commit.slice(0, 8)}</code>
          </span>
          {Number.isFinite(at) && <time dateTime={item.at}>{dateFormat.format(at)}</time>}
        </span>
        <Badge tone={status.tone}>{status.label}</Badge>
        <ChevronRight aria-hidden="true" className="delivery-chevron size-4 text-muted" />
      </summary>
      <div className="delivery-content">
        <p>{status.detail}</p>
        <dl>
          <dt>文件</dt><dd>交付 {item.fileCount} 个 · 删除 {item.removedCount} 个</dd>
          <dt>提交</dt><dd><code>{item.commit}</code></dd>
          <dt>交付修订</dt><dd><code>{item.revision}</code></dd>
          <dt>任务</dt><dd><code>{item.runId} / {item.nodeId}</code></dd>
        </dl>
        <div className="flex flex-wrap gap-2">
          <Link data-delivery-jump="visual" className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={deliveryLink(item, 'visual')}>
            查看交付图片
          </Link>
          <Link data-delivery-jump="workbench" className={buttonStyles({ size: 'sm' })} to={deliveryLink(item, 'workbench')}>
            <PackageOpen aria-hidden="true" className="size-3.5" />查看任务源码
          </Link>
          <Link data-delivery-jump="evidence" className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={deliveryLink(item, 'evidence')}>
            查看交付证据<ArrowUpRight aria-hidden="true" className="size-3.5" />
          </Link>
          <Link data-delivery-jump="review" className={buttonStyles({ size: 'sm', variant: 'secondary' })} to={deliveryLink(item, 'review')}>
            打开验收台
          </Link>
        </div>
      </div>
    </details>
  </li>;
}

function DeliveryResults({ index, runId }: { index: DeliveryIndex; runId: string }) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<DeliveryEvidence | 'all'>('all');
  const [limit, setLimit] = useState(batchSize);
  const items = index.items.filter(item => item.runId === runId);
  const matching = deliveryMatches(items, query);
  const visible = matching.filter(item => filter === 'all' || item.evidence === filter);
  const clear = () => { setQuery(''); setFilter('all'); setLimit(batchSize); searchRef.current?.focus(); };
  const excluded = [
    index.frozenCount && `${index.frozenCount} 条待核验运行`,
    index.unavailableCount && `${index.unavailableCount} 条未载入的项目运行`,
  ].filter(Boolean).join('、');

  return <div className="space-y-3" data-delivery-state={items.length ? 'ready' : 'empty'}>
    {index.runner === 'mock' && <Notice>本地服务处于回放模式，不能据此确认真实模型调用。</Notice>}
    {excluded && <Notice tone="warning">{excluded}未计入任务清单。<Link to="/runs" className="text-accent underline">查看运行记录</Link></Notice>}
    {index.total > index.items.length && <Notice>索引共 {index.total} 项，仅能检索最近 {index.items.length} 项。</Notice>}
    <Card>
      {!items.length ? <section className="flex flex-wrap items-center gap-4 p-6">
        <PackageOpen aria-hidden="true" className="size-6 text-accent" />
        <div className="flex-1 basis-60">
          <h2 className="text-sm font-semibold">未找到本次运行的已发布任务</h2>
          <p className="mt-1 text-xs text-muted">仅列出本次运行中已发布的任务。较早的记录也可从运行详情查看。</p>
        </div>
        <Link to="/runs" className={buttonStyles({ variant: 'secondary', size: 'sm' })}>查看运行记录</Link>
      </section> : <>
        <div className="delivery-tools">
          <div className="delivery-filters" role="group" aria-label="核验状态">
            {categories.map(category => <button type="button" key={category}
              data-delivery-filter={category} aria-pressed={filter === category}
              onClick={() => { setFilter(category); setLimit(batchSize); }}>
              {category === 'all' ? '全部' : evidence[category].label}
              <span>{category === 'all' ? matching.length : matching.filter(item => item.evidence === category).length}</span>
            </button>)}
          </div>
          <SearchControl inputRef={searchRef} label="搜索任务、提交或版本" value={query} onChange={value => { setQuery(value); setLimit(batchSize); }} />
        </div>
        <p className="sr-only" role="status">匹配 {visible.length} 项，显示 {Math.min(visible.length, limit)} 项</p>
        {visible.length ? <ul aria-label="已发布的任务交付" className="divide-y divide-line">
          {visible.slice(0, limit).map(item =>
            <DeliveryRow key={JSON.stringify([item.runId, item.nodeId, item.commit, item.revision])} item={item} />)}
        </ul> : <div className="flex flex-wrap items-center justify-center gap-3 px-4 py-8 text-sm text-muted">
          未找到匹配的交付
          <Button variant="secondary" size="sm" onClick={clear}>清除筛选</Button>
        </div>}
        {limit < visible.length && <div className="flex justify-center border-t border-line p-2">
          <Button size="sm" variant="ghost" onClick={() => setLimit(limit + batchSize)}>显示更多（{limit} / {visible.length}）</Button>
        </div>}
      </>}
    </Card>
  </div>;
}

function LocalDeliveries({ runId }: { runId: string }) {
  const { data, loading, connected, reload, refresh } = useLiveSnapshot(fetchDeliveryIndex);
  const [refreshing, setRefreshing] = useState(false);
  useLiveRefresh(connected, refresh, { refreshIntervalMs: 750,
    accepts: ({ raw }) => affectsDeliveryIndex(raw?.type) });
  return <>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
      <span>展开单个任务查看已发布文件、规则和验收证据。任务快照与集成应用可能不同。</span>
      {data && <Button size="sm" variant="secondary" disabled={refreshing} onClick={async () => {
        setRefreshing(true);
        try { await reload(); } finally { setRefreshing(false); }
      }}>
        <RefreshCw aria-hidden="true" className="size-3.5" />{refreshing ? '正在刷新…' : '刷新任务'}
      </Button>}
    </div>
    {loading ? <div data-delivery-state="loading"><Notice tone="loading">正在读取任务清单…</Notice></div> :
      !data ? <div data-delivery-state="offline"><Notice tone="warning">暂时无法读取任务清单，请检查本地服务。
        <Button size="sm" variant="ghost" onClick={reload}>重试</Button>
      </Notice></div> : <DeliveryResults index={data} runId={runId} />}
  </>;
}

export function PublishedTasks({ runId }: { runId: string }) {
  const [params] = useSearchParams();
  return <div data-delivery-library="">
    {params.getAll('demo').includes('1') ? <Notice>示例回放不读取本机交付记录。</Notice>
      : <LocalDeliveries key={runId} runId={runId} />}
  </div>;
}
