import { useMemo, useState } from 'react';
import type { TokenUsageView } from '../../types/operations';
import type { WorkflowNode } from '../../types/workflow';
import { formatDateTime } from '../../lib/format';

const sourceNames = { opencode: 'OpenCode', codebuddy: 'CodeBuddy CLI', gemini: 'Gemini CLI', 'dsh-sdk': 'DeepSeek Harness (SDK)', http: '网页 API' };
const statuses = { pending: '尚未结算', completed: '完成', failed: '失败', interrupted: '已中断' };
export const formatTokens = (value?: number) => value === undefined ? '—' : value.toLocaleString('zh-CN');

export function TokenUsageDetails({ usage, nodes, onNode, reload, loading }: {
  usage?: TokenUsageView; nodes: WorkflowNode[]; onNode: (id: string) => void; reload?: () => void; loading?: boolean;
}) {
  const [agent, setAgent] = useState('');
  const [task, setTask] = useState('');
  const rows = usage?.rows;
  const agents = useMemo(() => [...new Map(rows?.map(row => [row.agentId,row.agentLabel ?? row.agentId])).entries()], [rows]);
  const nodeNames = useMemo(() => new Map(nodes.map(node => [node.id,node.title])), [nodes]);
  const tasks = useMemo(() => [...new Map(rows?.filter(row => row.nodeId).map(row => [row.nodeId!, nodeNames.get(row.nodeId!) ?? row.title])).entries()], [rows,nodeNames]);
  const shown = rows?.filter(row => (!agent || row.agentId === agent) && (!task || row.nodeId === task)) ?? [];
  return <details className="rounded-xl border border-line bg-surface p-3.5 text-xs" data-token-usage>
    <summary className="cursor-pointer font-semibold text-ink">Token 用量明细</summary>
    <div className="mt-3 space-y-2.5">
      {!usage ? <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-muted">{loading ? '正在读取用量记录…' : '暂无法读取用量记录。'}</p>
        {!loading && reload && <button type="button" className="text-accent underline" onClick={reload}>重新读取</button>}</div> : usage.tracked === 0 ?
        <p role="status" className="text-muted">暂无上报记录</p> : <>
        <p role="status" className="text-muted">
          已采集 {usage.reported}/{usage.tracked} 次 · 有总量 {usage.totalsReported}/{usage.tracked} 次
          {usage.total !== undefined && <> · 已上报总量小计 <strong className="text-ink tabular-nums">{formatTokens(usage.total)}</strong></>}
        </p>
        {usage.tracked > (rows?.length ?? 0) && <p className="text-muted">仅显示最近 {rows?.length} 次</p>}
        <div className="flex flex-wrap gap-2">
          <label className="flex items-center gap-2">Agent
            <select className="rounded-lg border border-line bg-surface px-2 py-1.5" value={agent} onChange={e => setAgent(e.target.value)}>
              <option value="">全部</option>{agents.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">节点
            <select className="max-w-64 rounded-lg border border-line bg-surface px-2 py-1.5" value={task} onChange={e => setTask(e.target.value)}>
              <option value="">全部</option>{tasks.map(([id,label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        </div>
        {shown.length === 0 ? <p className="text-muted">没有符合筛选条件的调用。</p> :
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
              </td>
              <td className="tabular-nums">{formatTokens(row.tokens?.input)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.output)}</td>
              <td className="whitespace-nowrap tabular-nums">{formatTokens(row.tokens?.cacheRead)} / {formatTokens(row.tokens?.cacheWrite)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.reasoning)}</td>
              <td className="tabular-nums">{formatTokens(row.tokens?.total)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </>}
    </div>
  </details>;
}
