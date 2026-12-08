import { Gauge } from 'lucide-react';
import type { ReasoningReceipt } from '../../types/operations';

export function ReasoningBadge({ value }: { value?: ReasoningReceipt }) {
  if (!value) return null;
  const label = value.previous ? `${value.previous} → ${value.label}` : value.label;
  const mode = { default: '由客户端配置', automatic: '自动调度', fixed: '固定档位', raised: '自主申请升档' }[value.mode];
  return <span className="reasoning-badge" data-raised={value.mode === 'raised'} title={value.reason ?? `${mode} · ${label}`}>
    <Gauge className="size-3 shrink-0" aria-hidden="true" />
    <span>{value.previous ? '自主升档 ' : '思考 '}{label}</span>
  </span>;
}
