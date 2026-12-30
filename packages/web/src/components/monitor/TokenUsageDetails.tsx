import { useEffect, useMemo, useState } from 'react';
import { fetchRunTokenUsage } from '../../lib/api';
import type { TokenUsagePage, TokenUsageView } from '../../types/operations';
import type { WorkflowNode } from '../../types/workflow';
import { formatDateTime } from '../../lib/format';
import { TokenCallEvidence } from '../run/CallEvidence';

const sourceNames = { opencode: 'OpenCode', codebuddy: 'CodeBuddy CLI', gemini: 'Gemini CLI', 'dsh-sdk': 'DeepSeek Harness (SDK)', 'claude-sdk': 'Claude SDK（主循环）', http: '网页 API' };
const statuses = { pending: '尚未结算', completed: '完成', failed: '失败', interrupted: '已中断' };
export const formatTokens = (value?: number) => value === undefined ? '—' : value.toLocaleString('zh-CN');

export function TokenPageSummary({ page, filtered }: {
  page: Pick<TokenUsagePage, 'start' | 'end' | 'matched'>; filtered: boolean;
}) {
  if (!page.matched) return null;
  if (!page.start) return <p role="status" className="text-muted">本页记录已更新，仍有 {page.matched} 次调用，请返回上一页查看。</p>;
  return <p className="text-muted">显示 {page.start}–{page.end} / {page.matched} 次{filtered ? ' · 当前筛选' : ''}</p>;
}

export function TokenUsageDetails({ runId, usage, nodes, onNode, reload, loading, standalone = false }: {
  runId?: string; usage?: TokenUsageView; nodes: WorkflowNode[]; onNode: (id: string) => void; reload?: () => void; loading?: boolean; standalone?: boolean;
}) {
  const [agent, setAgent] = useState('');
  const [task, setTask] = useState('');
  const [status, setStatus] = useState('');
  const [cursors, setCursors] = useState<string[]>(['']);
  const [expanded, setExpanded] = useState(standalone);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<{key:string; result:TokenUsagePage|null}>();
  const [after] = cursors.slice(-1);
  const key = JSON.stringify([runId,agent,task,status,after,revision,usage?.tracked,usage?.reported,usage?.total,
    usage?.calls?.completed,usage?.calls?.failed,usage?.calls?.interrupted,usage?.calls?.pending,usage?.fields]);
  useEffect(() => {
    if (!runId || !expanded) return;
    const abort = new AbortController();
    void fetchRunTokenUsage(runId,{agentId:agent,nodeId:task,status,after},abort.signal).then(result=>{
      if(!abort.signal.aborted)setPage({key,result});
    }).catch(()=>{if(!abort.signal.aborted)setPage({key,result:null});});
    return ()=>abort.abort();
  },[runId,expanded,key,agent,task,status,after]);
  const activePage = page?.key === key ? page.result : undefined;
  const view = runId ? activePage ?? undefined : usage;
  const rows = view?.rows;
  const facets = page?.result;
  const agents = facets?.agents.map(({id,label}) => [id,label] as const) ??
    [...new Map(usage?.rows.map(row => [row.agentId,row.agentLabel ?? row.agentId])).entries()];
  const nodeNames = useMemo(() => new Map(nodes.map(node => [node.id,node.title])), [nodes]);
  const tasks = facets?.nodes.map(({id,title})=>[id,nodeNames.get(id)??title] as const) ??
    [...new Map(usage?.rows.filter(row => row.nodeId).map(row => [row.nodeId!, nodeNames.get(row.nodeId!) ?? row.title])).entries()];
  const [selected, setSelected] = useState<string>();
  const shown = rows?.filter(row => !!runId || ((!agent || row.agentId === agent) && (!task || row.nodeId === task) &&
    (!status || row.status===status))) ?? [];
  const change=(set:(s:string)=>void,value:string)=>{set(value);setCursors(['']);};
  const refresh=()=>{setCursors(['']);setRevision(n=>n+1);reload?.();};
  const ledger = <div className="space-y-2.5">
      {!view && <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-muted">
        {runId ? activePage === null ? '暂无法读取用量记录。' : '正在读取用量记录…'
          : loading ? '正在读取用量记录…' : '暂无法读取用量记录。'}
      </p>{(activePage===null || (!runId && !loading && reload)) && <button type="button"
        className="text-accent underline" onClick={refresh}>返回第一页重读</button>}</div>}
      {view && view.tracked===0 && !agent && !task && !status ? <p role="status" className="text-muted">暂无上报记录</p> : <>
        {view && <p role="status" className="text-muted">
          已采集 {view.reported}/{view.tracked} 次 · 有总量 {view.totalsReported}/{view.tracked} 次
          {view.total !== undefined && <> · 已上报总量小计 <strong className="text-ink tabular-nums">{formatTokens(view.total)}</strong></>}
        </p>}
        {activePage && <TokenPageSummary page={activePage} filtered={!!(agent || task || status)} />}
        {!runId && view && view.tracked > (rows?.length ?? 0) && <p className="text-muted">仅显示最近 {rows?.length} 次</p>}
        {(!!view || !!facets) && <div className="flex flex-wrap gap-2">
          <label className="flex items-center gap-2">Agent
            <select className="rounded-lg border border-line bg-surface px-2 py-1.5" value={agent} onChange={e => change(setAgent,e.target.value)}>
              <option value="">全部</option>{agents.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">节点
            <select className="max-w-64 rounded-lg border border-line bg-surface px-2 py-1.5" value={task} onChange={e => change(setTask,e.target.value)}>
              <option value="">全部</option>{tasks.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">结果
            <select className="rounded-lg border border-line bg-surface px-2 py-1.5" value={status} onChange={e => change(setStatus,e.target.value)}>
              <option value="">全部</option>{Object.entries(statuses).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        </div>}
        {view && (shown.length === 0 ? (activePage?.matched ? null : <p className="text-muted">没有符合筛选条件的调用。</p>) :
        <div className="workspace-scroll max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="Token 调用记录">
          <table className="w-full min-w-[620px] text-left">
            <thead className="sticky top-0 bg-subtle text-muted"><tr className="[&>th]:p-2">
              <th scope="col">Agent / 调用</th><th scope="col">输入</th><th scope="col">输出</th>
              <th scope="col" title="缓存是明细，不另加到总量">缓存读 / 写</th><th scope="col" title="推理是明细，不另加到总量">推理</th><th scope="col">总量</th>
            </tr></thead>
            <tbody className="divide-y divide-line">{shown.map(row => <tr key={row.id} data-token-attempt={row.attempt} className="[&>td]:p-2">
              <td className="min-w-52 max-w-xs [overflow-wrap:anywhere]">
                <strong>{row.agentLabel ?? row.agentId}</strong>
                {row.reportedModel || row.requestedModel ? <span className="block text-muted">
                  {row.reportedModel ?? ('配置：' + row.requestedModel)}
                </span> : null}
                <div className="flex flex-wrap gap-x-1.5 text-muted">
                  {row.nodeId && nodeNames.has(row.nodeId) ? <button type="button" className="text-accent underline" onClick={() => onNode(row.nodeId!)}>{row.title}</button> : <span>{row.title}</span>}
                  {row.attempt && <span>· 第 {row.attempt} 轮</span>}
                  <span>· {statuses[row.status]}</span>
                </div>
                <div className="text-muted">
                  <time dateTime={row.startedAt}>{formatDateTime(row.startedAt)}</time>
                  {row.source ? ' · ' + sourceNames[row.source] : ''}
                  {row.tokens && row.status !== 'completed' ? ' · 可能仅部分用量' : !row.tokens && row.finishedAt ? ' · 未回报用量' : ''}
                </div>
                {runId && row.nodeId && (row.outputBinding === 'admission-v1'
                  ? <><button type="button" aria-expanded={selected === row.id} className="mt-1 rounded-lg border border-line px-2 py-1 text-accent hover:bg-subtle"
                      onClick={() => setSelected(selected === row.id ? undefined : row.id)}>{selected === row.id ? '收起本次调用' : '查看本次调用'}</button>
                    {selected === row.id && <TokenCallEvidence key={row.status} runId={runId} nodeId={row.nodeId} id={row.id} agentId={row.agentId} />}</>
                  : <span className="text-muted">输出未绑定</span>)}
              </td>
              <td className="tabular-nums">{formatTokens(row.tokens?.input)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.output)}</td>
              <td className="whitespace-nowrap tabular-nums">{formatTokens(row.tokens?.cacheRead)} / {formatTokens(row.tokens?.cacheWrite)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.reasoning)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.total)}</td>
            </tr>)}</tbody>
          </table>
        </div>)}
        {activePage && (cursors.length > 1 || activePage.next) && <div className="flex gap-3">
          <button type="button" className="text-accent underline disabled:text-muted" disabled={cursors.length<=1}
            onClick={()=>setCursors(old=>old.length>1?old.slice(0,-1):old)}>上一页</button>
          <button type="button" className="text-accent underline disabled:text-muted" disabled={!activePage.next}
            onClick={()=>{if(activePage.next)setCursors(old=>[...old,activePage.next!]);}}>下一页</button>
        </div>}
      </>}
  </div>;
  if (standalone) return <section className="text-xs" data-token-usage>{ledger}</section>;
  return <details className="rounded-xl border border-line bg-surface p-3.5 text-xs" data-token-usage
    onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold text-ink">Token 用量明细</summary>
    {ledger}
  </details>;
}
