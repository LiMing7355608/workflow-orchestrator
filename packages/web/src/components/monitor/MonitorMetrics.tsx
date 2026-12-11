import { Activity, Clock3, Gauge, ReceiptText } from 'lucide-react';
import { useMemo } from 'react';
import { summarizeOperations } from '../../lib/operation-metrics';
import { formatTokens } from './TokenUsageDetails';
import type { AgentInterval, TokenUsageView } from '../../types/operations';

export function MonitorMetrics({ calls, available, usage }: { calls: readonly AgentInterval[]; available: boolean; usage?: TokenUsageView }) {
  const counts = useMemo(() => summarizeOperations(calls), [calls]);
  const duration = counts.median === null ? '—' : counts.median < 60_000
    ? `${(counts.median / 1000).toFixed(1)} s` : `${(counts.median / 60_000).toFixed(1)} min`;
  const items = [
    { label: '执行中', value: available ? counts.active : '—', detail: '当前调用数', Icon: Activity },
    { label: '调用成功率', value: counts.settled ? `${Math.round(100 * counts.completed / counts.settled)}%` : '—',
      detail: counts.settled ? `${counts.completed} / ${counts.settled}，不含中断与跳过` : '暂无完成或失败的调用', Icon: Gauge },
    { label: '执行时长中位数', value: duration, detail: counts.timed ? `${counts.timed} 项有完整计时` : '暂无完整计时', Icon: Clock3 },
    { label: 'Token 已上报小计', value: formatTokens(usage?.total), detail: usage?.tracked ?
      '有总量 ' + usage.totalsReported + ' / ' + usage.tracked + ' 次' : '尚无可汇总记录', Icon: ReceiptText },
  ];
  return <dl className="monitor-metric-strip" aria-label="本次运行指标">
    {items.map(({ label, value, detail, Icon }) => <div key={label}>
      <dt><Icon aria-hidden="true" size={15} />{label}</dt>
      <dd title={detail}><strong>{value}</strong><span className="sr-only">，{detail}</span></dd>
    </div>)}
  </dl>;
}
