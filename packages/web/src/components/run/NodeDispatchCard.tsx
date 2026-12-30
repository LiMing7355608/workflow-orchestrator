import { Route, ShieldCheck } from 'lucide-react';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { modelLabel } from '../agents/AgentModelField';
import { formatDateTime } from '../../lib/format';
import type { WorkflowNode } from '../../types/workflow';

const triggers = { automatic: '按依赖自动派发', manual: '手动运行此节点', direct: '单节点调用' };
const modelSources = { role: '本次运行的角色配置', profile: '客户端默认配置', unspecified: '由客户端自行选择，未明确指定' };
const reviewLabels = { approved: '审查 Agent 建议通过', changes_requested: '审查 Agent 要求返工', blocked: '审查 Agent 报告受阻' };

export function NodeDispatchCard({ node }: { node: WorkflowNode }) {
  if (node.type !== 'implement' && node.type !== 'review') return null;
  const dispatch = node.dispatch;
  const past = Boolean(node.startedAt || node.finishedAt || node.interruptedAt || node.attempts);
  const takeover = node.externalReview;
  const verdict = node.reviewVerdict;
  const review = verdict && Object.hasOwn(reviewLabels, verdict) ? reviewLabels[verdict as keyof typeof reviewLabels] : undefined;
  return <section aria-label="分派依据" className="overflow-hidden rounded-xl border border-line bg-surface text-xs leading-5"
    data-dispatch={dispatch ? 'recorded' : past ? 'unrecorded' : 'planned'}>
    <header className="agent-brand-surface flex items-center gap-2 px-3.5 py-2" data-agent-tone={agentTone(dispatch?.agentId ?? (past ? undefined : node.agentId))}>
      <Route aria-hidden="true" className="size-4 text-accent" /><h3 className="font-semibold text-ink">分派依据</h3>
      {dispatch && <span className="ml-auto text-muted">{triggers[dispatch.trigger]}</span>}
    </header>
    <div className="space-y-2 px-3.5 py-2.5">
      {dispatch ? <>
        <div className="flex min-w-0 items-center gap-2">
          <AgentAvatar agentId={dispatch.agentId} label={dispatch.agentLabel} />
          <div className="min-w-0">
            <p className="break-words font-semibold text-ink">{dispatch.agentLabel} <span className="font-normal text-muted">· 任务图已绑定</span></p>
            <p className="text-muted [overflow-wrap:anywhere]">{dispatch.requestedModel ? <>请求模型：{modelLabel(dispatch.requestedModel)} · </> : null}{modelSources[dispatch.modelSource]}</p>
          </div>
        </div>
        <details className="border-t border-line pt-1.5">
          <summary className="cursor-pointer font-medium text-accent">查看本轮调度记录</summary>
          <p className="mt-1 text-muted">{formatDateTime(dispatch.at)} · {dispatch.resumed ? '请求沿用原会话' : '本次未请求续接会话'}</p>
          {dispatch.trigger === 'automatic' && <p className="text-muted">上游依赖满足后进入调度，按并发额度和声明的写入范围排队。</p>}
          <p className="text-muted">{dispatch.policy === 'default' ? '审查节点使用保守权限配置。' : '实现节点使用允许编辑的权限配置。'}</p>
        </details>
      </> : <p className="text-muted">{past ? '没有这一次的分派记录，不能由当前配置反推当时的执行者。' :
        node.agentId ? '当前任务图绑定：' + node.agent + '。节点启动后会记录本轮调度和模型配置。' : '当前任务图未绑定执行者。'}</p>}
      {takeover && <div aria-label="外部接管回执" className="space-y-1.5 border-t border-line pt-2">
        <p className="font-semibold text-ink">外部接管 · {takeover.verdict === 'approved' ? '复核通过' : '要求修改'}</p>
        <p className="text-muted [overflow-wrap:anywhere]">实际复核：{takeover.executor}
          {takeover.assignedModel && <> · 原指派模型：{modelLabel(takeover.assignedModel)}</>}</p>
        <details><summary className="cursor-pointer font-medium text-accent">查看复核凭据</summary>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-muted [overflow-wrap:anywhere]">
            <dt>回执</dt><dd>{takeover.receiptId}</dd><dt>复核版本</dt><dd>{takeover.reviewHead}</dd>
            <dt>报告 SHA-256</dt><dd>{takeover.reportSha256}</dd><dt>登记时间</dt><dd>{formatDateTime(takeover.at)}</dd>
          </dl>
        </details>
      </div>}
      {node.type === 'review' && !takeover && <p className="flex items-start gap-1.5 border-t border-line pt-1.5 text-muted">
        <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>{review ?? '未记录可展示的审查结论'}。审查意见和独立规则检查分别记录。</span>
      </p>}
    </div>
  </section>;
}
