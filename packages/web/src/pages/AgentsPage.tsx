import { ArrowUpRight, Radio, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useLiveSnapshot } from '../lib/use-live-snapshot';
import { ModelPoolPanel } from '../components/agents/ModelPoolPanel';
import { AgentCard } from '../components/agents/AgentCard';
import { AgentLogo } from '../components/agents/AgentLogo';
import { modelLabel } from '../components/agents/AgentModelField';
import { ReasoningBadge } from '../components/agents/ReasoningBadge';
import { Badge } from '../components/ui/Badge';
import { Button, buttonStyles } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { EmptyState } from '../components/ui/EmptyState';
import { Notice, PageHeading, SearchControl, WorkspaceTabs } from '../components/ui/Workspace';
import { seedAgents } from '../data/agents';
import { checkAgent, fetchAgentActivity, fetchLocalClients, probeAgents, setAgentEnabled } from '../lib/api';
import { cn } from '../lib/cn';
import { useApiResource, useLiveRefresh } from '../lib/use-api';
import { usePageTitle } from '../lib/use-page-title';
import type { AgentInterval } from '../types/operations';
import type { AgentAvailability } from '../types/agent';
import './tooling-surfaces.css';
import '../components/agents/agent-directory.css';

const tabs = [{ id: 'activity', label: '实时活动' }, { id: 'catalogue', label: '客户端' }] as const;

function activityLink(entry: AgentInterval): string {
  const id = encodeURIComponent(entry.runId);
  if (entry.role === 'spec') return '/new?spec=' + id;
  if (entry.role === 'meeting') return '/meetings/' + id;
  return '/runs/' + id + '?view=monitor';
}

function WorkingAgents() {
  const { data, loading, connected, reload, refresh } = useLiveSnapshot(() => fetchAgentActivity(undefined, true));
  useLiveRefresh(connected, refresh, { refreshIntervalMs: 500, accepts: ({ raw }) => !raw?.type || raw.type === 'agent.activity' });
  const entries = data?.intervals ?? [];
  const agents = new Set(entries.map((entry) => entry.agentId)).size;
  return <section aria-label="任务状态">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><Radio className="size-4 text-accent" />任务概览</h2>
      {data && <Badge dot={entries.length > 0} tone={entries.length > 0 ? 'green' : 'neutral'}>
        {agents} 个 Agent · {entries.length} 项任务{data.mode === 'mock' && ' · 回放'}
      </Badge>}
    </div>
    {data?.pool && <ModelPoolPanel pool={data.pool} reload={reload}/>}
    {entries.length ? <ul className="divide-y divide-line">
      {entries.map((entry) => <li key={entry.id}>
        <Link to={activityLink(entry)} className="tooling-live-row flex min-w-0 items-center gap-2.5 px-4 py-2.5 sm:px-5">
          <AgentLogo src={entry.agentLogo} label={entry.agentLabel} className="size-7 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-ink" title={entry.title}>{entry.title}</p>
            <p className="mt-0.5 truncate text-[11px] text-muted" title={entry.runTitle}>{entry.runTitle}</p>
          </div>
          <div className="hidden min-w-0 max-w-[32%] shrink-0 text-right sm:block">
            <p className="truncate text-[11px] font-medium text-muted" title={entry.agentLabel}>{entry.agentLabel}</p>
            {entry.model && <p className="truncate text-[10px] text-muted">{modelLabel(entry.model)}</p>}
            <ReasoningBadge value={entry.reasoning} />
          </div>
          <ArrowUpRight className="tooling-arrow size-3.5 shrink-0 text-accent" aria-hidden="true" />
        </Link>
      </li>)}
    </ul> : loading && !data ? <div className="p-3"><Notice tone="loading">正在读取活动…</Notice></div> :
      <EmptyState icon={Radio} title={data?.pool?.queued ? '正在等待模型名额' : data ? '暂无运行任务' : '暂时无法读取运行状态'}
        description={data ? undefined : '请检查本地服务，重新读取活动。'}
        action={!data && <Button variant="secondary" size="sm" onClick={() => void reload()}>重新读取</Button>} className="py-10" />}
  </section>;
}

export function AgentsPage() {
  usePageTitle('Agent 工作台');
  const { data: profiles, source, reload, loading } = useApiResource(fetchLocalClients, seedAgents);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const [availability, setAvailability] = useState<AgentAvailability | ''>('');
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState('');
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'clients' ? 'catalogue' : 'activity';
  function setView(next: (typeof tabs)[number]['id']) {
    const search = new URLSearchParams(params);
    if (next === 'catalogue') search.set('view', 'clients');
    else search.delete('view');
    setParams(search, { replace: true });
  }
  const panel = useId();
  const keyword = query.trim().toLowerCase();
  const groups: Array<{id: AgentAvailability; title: string; detail: string}> = [
    { id: 'ready', title: '已验证', detail: '当前版本收到过模型回复' },
    { id: 'installed', title: '待验证', detail: '已安装，仍需测试调用' },
    { id: 'missing', title: '未安装', detail: '本机未找到客户端' },
  ];
  const filtered = profiles.filter((agent) => (!availability || agent.availability === availability) &&
    [agent.id, agent.label, agent.launch.bin, agent.vendor, agent.version].some((word) => word?.toLowerCase().includes(keyword)))
    .sort((a, b) => Number(a.availability === 'missing') - Number(b.availability === 'missing'));

  const probe = useCallback(async () => {
    setProbing(true);
    setProbeError('');
    try {
      if (!await probeAgents()) { setProbeError('未能完成探测，请重试。'); return; }
      reload();
    } finally { setProbing(false); }
  }, [reload]);

  const scanned = useRef(false);
  useEffect(() => {
    if (source !== 'live') { scanned.current = false; return; }
    if (view !== 'catalogue' || scanned.current) return;
    scanned.current = true;
    void probe();
  }, [source, probe, view]);

  async function toggleAgent(id: string, enabled: boolean) {
    setSaving(true);
    setProbeError('');
    try {
      await setAgentEnabled(id, enabled, 'local');
      await reload();
    } catch (error) { setProbeError((error as Error).message); }
    finally { setSaving(false); }
  }

  async function checkConnection(id: string) {
    try { await checkAgent(id); }
    finally { await reload(); }
  }

  return <div className="studio-page max-w-[1260px] space-y-4">
    <PageHeading title="Agent 工作台"
      actions={<Link to="/settings" className={buttonStyles({ variant: 'secondary' })}>网页 API<ArrowUpRight className="size-3.5" aria-hidden="true" /></Link>} />
    <Card className="overflow-hidden">
      <WorkspaceTabs items={tabs} active={view} onChange={setView} label="Agent 管理视图" panel={panel} />
      <div id={panel} role="tabpanel" aria-labelledby={`${panel}-${view}`} className={view === 'catalogue' ? 'agent-directory' : 'space-y-3 bg-subtle/30 p-3 sm:p-4'}>
      {view === 'activity' ? <WorkingAgents /> : <>
        {source !== 'live' && (loading ? <Notice tone="loading">正在读取客户端…</Notice> :
          <Notice tone="warning">本机状态暂不可读，以下仅为示例。 <Button size="sm" variant="ghost" onClick={reload}>重试</Button></Notice>)}
        <header className="directory-intro">
          <div><h2>本机客户端</h2><p>管理编排器可使用的本机工具。启用调度不等于通过连接验证。</p></div>
          <Button variant="secondary" size="sm" disabled={probing || source !== 'live'} onClick={() => void probe()} title="仅检查本机是否安装，不发送提示词">
            <RefreshCw className={cn('size-3.5', probing && 'animate-spin motion-reduce:animate-none')} />{probing ? '探测中' : '重新探测'}
          </Button>
        </header>
        <div className="directory-toolbar">
          <div className="directory-filters" role="group" aria-label="客户端验证状态">
            {[{ id: '' as const, title:'全部', detail:'显示所有本机客户端' }, ...groups].map(item =>
              <button key={item.id} type="button" title={item.detail} aria-pressed={availability === item.id}
                onClick={() => setAvailability(availability === item.id ? '' : item.id)}>
                {item.title}<span>{item.id ? profiles.filter(profile => profile.availability === item.id).length : profiles.length}</span>
              </button>)}
          </div>
          <SearchControl inputRef={searchRef} label="搜索客户端" value={query} onChange={setQuery} />
        </div>
        {probeError && <Notice tone="error">{probeError}</Notice>}
        <p role="status" className="sr-only">匹配 {filtered.length} 个客户端</p>
        {source === 'live' && <p className="directory-note">同步目录不调用模型；「测试调用」会发送短请求，可能计费。</p>}
        <div className="directory-columns" aria-hidden="true"><span>客户端 / 版本</span><span className="directory-connection-heading">协议 / 会话</span><span>验证状态</span><span>操作</span><span>调度</span></div>
        <ul className="directory-list" aria-label="本机客户端目录">
          {filtered.map((agent) => <AgentCard key={agent.id} profile={agent}
            toggleDisabled={source !== 'live' || saving} onToggle={(id, enabled) => void toggleAgent(id, enabled)}
            onCheck={source === 'live' ? checkConnection : undefined} />)}
        </ul>
        {!filtered.length && <EmptyState icon={Radio} title="没有匹配的客户端" description="试试调整搜索词或验证状态。"
          action={<Button size="sm" variant="secondary" onClick={() => {
            setQuery(''); setAvailability(''); searchRef.current?.focus();
          }}>清除筛选</Button>} />}
      </>}
      </div>
    </Card>
  </div>;
}
