import { Activity, CircleAlert, Database, LogIn, LogOut, PieChart, Terminal, Waves } from 'lucide-react';
import { useMemo } from 'react';
import { summarizeOperations } from '../../lib/operation-metrics';
import { formatTokens } from './TokenUsageDetails';
import type { AgentInterval, TokenUsageView } from '../../types/operations';
import type { WorkflowEvent } from '../../types/workflow';
import './monitor-insights.css';

const contextFields = [
  { key: 'input', label: '输入 Token', Icon: LogIn },
  { key: 'output', label: '输出 Token', Icon: LogOut },
  { key: 'cacheRead', label: '缓存读取', Icon: Database },
] as const;

function observedTools(events: readonly WorkflowEvent[]) {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.type !== 'agent' || event.kind !== 'tool' || !event.toolCallId || !event.toolPhase) continue;
    ids.add(JSON.stringify([event.agent, event.nodeId, event.callId, event.toolCallId]));
  }
  return ids.size || undefined;
}

function UsageBar({ usage }: { usage?: TokenUsageView }) {
  const input = usage?.fields?.input;
  const output = usage?.fields?.output;
  const sum = (input?.subtotal ?? 0) + (output?.subtotal ?? 0);
  if (usage?.tracked && input?.reported === usage.tracked && output?.reported === usage.tracked &&
    input.subtotal !== undefined && output.subtotal !== undefined && Number.isSafeInteger(sum) && sum > 0) {
    return <div className="monitor-insight-mix" role="img" title="按输入和输出 Token 分布，不重复计入缓存" aria-label={`输入 ${formatTokens(input.subtotal)}，输出 ${formatTokens(output.subtotal)}`}>
      <span style={{ width: 100 * input.subtotal / sum + '%' }} />
    </div>;
  }
  return usage?.tracked
    ? <meter title={`有用量明细的调用：${usage.reported} / ${usage.tracked}`} className="monitor-insight-meter" min={0} max={usage.tracked} value={usage.reported} aria-label="用量明细上报覆盖率" />
    : <div className="monitor-insight-track" aria-hidden="true" />;
}

export function MonitorMetrics({ calls, available, events = [], usage }: {
  calls: readonly AgentInterval[]; available: boolean; events?: readonly WorkflowEvent[]; usage?: TokenUsageView;
}) {
  const counts = useMemo(() => summarizeOperations(calls), [calls]);
  const ledger = usage?.tracked ? usage.calls : undefined;
  const legacyCallCount = useMemo(() => calls.filter(call => !call.skipped).length, [calls]);
  const tools = useMemo(() => observedTools(events), [events]);
  const completed = ledger?.completed ?? counts.completed;
  const failures = ledger?.failed ?? counts.settled - counts.completed;
  const settled = completed + failures;
  const callCount = ledger ? usage!.tracked : legacyCallCount;
  const success = !settled ? undefined : completed === settled ? 100 : Math.min(99.9, Math.round(1_000 * completed / settled) / 10);
  const items = [
    { label: '模型调用', value: available ? callCount : undefined, Icon: Waves },
    { label: '已观测工具调用', value: tools, Icon: Terminal },
    { label: '失败调用', value: available ? failures : undefined, Icon: CircleAlert, issue: failures > 0 },
  ];
  const coverage = usage?.tracked ? '有明细 ' + usage.reported + ' / ' + usage.tracked + ' 次' : undefined;
  const empty = !usage ? '用量记录未读取' : !usage.reported
    ? usage.tracked ? (usage.calls?.pending ?? usage.rows.some(row => row.status === 'pending')) ? '等待客户端上报 Token' : '客户端未上报 Token'
      : '本次运行没有用量采集记录'
    : usage.total === undefined ? '已上报用量明细，暂无总量' : undefined;
  return <section className="monitor-insight-grid" aria-label="本次运行洞察">
    <section className="monitor-insight-card monitor-insight-execution" aria-label="本次运行指标">
      <header><h3><Activity size={16} aria-hidden="true" />执行洞察</h3>
        {available && <span>{counts.active} 项进行中</span>}
      </header>
      <dl className="monitor-insight-stats">
        {items.map(({ label, value, Icon, issue }) => <div key={label}>
          <dt><Icon size={14} aria-hidden="true" />{label}</dt>
          <dd data-issue={issue || undefined}>{formatTokens(value)}</dd>
        </div>)}
      </dl>
      <footer>
        <div className="monitor-insight-track" data-settled={success !== undefined} aria-hidden="true">
          {success !== undefined && <span style={{ width: success + '%' }} />}
        </div>
        <span>{!available ? '调用记录未读取' : success === undefined ? '暂无已结算调用' : `成功 ${completed} / ${settled} 次 · ${success}%${ledger ? "" : "（时间轴记录）"}`}</span>
      </footer>
    </section>
    <section className="monitor-insight-card monitor-insight-usage" aria-label="Token 用量概览">
      <header><h3><PieChart size={16} aria-hidden="true" />上下文洞察</h3>
        {coverage && <span title={'有总量 ' + usage!.totalsReported + ' / ' + usage!.tracked + ' 次'}>{coverage}</span>}
      </header>
      <dl className="monitor-insight-stats">
        {contextFields.map(({ key, label, Icon }) => {
          const stat = usage?.fields?.[key];
          return <div key={key}>
            <dt data-field={key}><Icon size={14} aria-hidden="true" />{label}</dt>
            <dd title={stat && usage && stat.reported < usage.tracked ? `来自 ${stat.reported} / ${usage.tracked} 次调用` : undefined}
              >{formatTokens(stat?.subtotal)}</dd>
          </div>;
        })}
      </dl>
      <footer>
        <UsageBar usage={usage} />
        <span>{empty ?? ('Token · 已上报小计 ' + formatTokens(usage?.total))}</span>
      </footer>
    </section>
  </section>;
}
