import { CircleDashed, CircleMinus, CirclePower } from 'lucide-react';
import type { ReasoningReceipt } from '../../types/operations';

// These are request-depth settings, not scores of the model/provider.
// Never infer an ordinal from the translated label or an unknown vendor ID.
const orderedLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function ReasoningStrength({ level }: { level?: string }) {
  const icon = { 'aria-hidden': true, focusable: false, className: 'reasoning-strength shrink-0' } as const;
  const strength = orderedLevels.indexOf(level ?? '') + 1;
  if (!strength) {
    const Icon = level === 'none' || level === 'off' ? CircleMinus : level === 'on' ? CirclePower : CircleDashed;
    return <Icon {...icon} size={14} strokeWidth={1.8} />;
  }
  return <svg {...icon} data-strength={strength} width="20" height="14" viewBox="0 0 24 16" fill="currentColor">
    {orderedLevels.map((id, i) => <rect key={id} x={i * 4 + .5} y={12 - i * 2} width="3" height={3 + i * 2}
      rx="1.25" opacity={i < strength ? 1 : .2} />)}
  </svg>;
}

export function ReasoningBadge({ value }: { value?: ReasoningReceipt }) {
  if (!value) return null;
  const label = value.previous ? `${value.previous} → ${value.label}` : value.label;
  const mode = { default: '由客户端配置', automatic: '自动调度', fixed: '固定档位', raised: '自主申请升档' }[value.mode];
  return <span className="reasoning-badge" data-raised={value.mode === 'raised'} title={[`思考深度 · ${mode} · ${label}`, value.reason].filter(Boolean).join(' · ')}>
    <ReasoningStrength level={value.mode === 'default' ? undefined : value.level} />
    <span>{value.previous ? '自主升档 ' : '思考 '}{label}</span>
  </span>;
}
