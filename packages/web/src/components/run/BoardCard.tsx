import {
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { cn } from '../../lib/cn';
import type { BoardCard as BoardCardModel } from '../../lib/board';
import { formatDuration } from '../../lib/format';
import { displayNodeStatus, nodeStatusMeta } from '../../lib/workflow-meta';
import { AgentChip } from '../agents/AgentChip';
import { Badge } from '../ui/Badge';

interface BoardCardProps {
  card: BoardCardModel;
  selected: boolean;
  onSelect: (nodeId: string) => void;
}

export function BoardCard({ card, selected, onSelect }: BoardCardProps) {
  // 卡片上的「已停止」来自 displayNodeStatus，泳道归属仍按调度状态算
  const statusMeta = nodeStatusMeta[displayNodeStatus(card.focusNode)];

  const linked = card.focusNode.id === card.implement.id ? card.approval ?? card.review : card.focusNode;
  const waiting = card.checks.filter(check => check.status === 'waiting_approval').length;
  const isGate = linked?.type === 'approval' || linked?.status === 'waiting_approval';
  const DetailIcon = isGate ? UserCheck : ShieldCheck;

  return (
    <article className={cn('min-w-0 rounded-xl border bg-surface shadow-sm', selected ? 'border-accent' : 'border-line hover:border-line-strong')} data-board-group={card.id}>
    <button
      type="button"
      aria-haspopup="dialog"
      data-board-task={card.implement.id}
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(card.focusNode.id)}
      className={cn(
        'w-full rounded-xl p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent transition-colors duration-150 motion-reduce:transition-none',
        selected ? 'ring-2 ring-accent/30' : 'hover:bg-subtle/40',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-[13px] font-semibold leading-5 text-ink [overflow-wrap:anywhere]">
          {card.implement.title}
        </p>
        <Badge tone={statusMeta.tone} className="shrink-0 whitespace-nowrap">
          {card.focusNode.ownerReviewLabel??statusMeta.label}
        </Badge>
      </div>

      <AgentChip
        agentId={card.implement.agentId}
        label={card.implement.agent}
        className="mt-1 max-w-full text-[11px] text-muted"
        iconClassName="h-3 w-3"
      />

      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted">
        <span className="truncate font-mono" title={card.implement.files[0]}>
          {card.implement.files[0] ?? '无独占文件'}
        </span>
        <span className="shrink-0 tabular-nums">
          {card.implement.durationMs !== undefined && formatDuration(card.implement.durationMs)}
        </span>
      </div>

      {linked && (
        <span className={cn('mt-2 flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]',
          linked.status === 'waiting_approval' ? 'border-warning/15 bg-warning-soft/50 text-warning' : 'border-line bg-subtle/50 text-muted')}>
          <DetailIcon className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate" title={linked.title}>{linked.title}</span>
          {linked.id !== card.focusNode.id && <span className="ml-auto shrink-0">{nodeStatusMeta[displayNodeStatus(linked)].label}</span>}
        </span>
      )}
    </button>
    {card.checks.length > 1 && <details className="border-t border-line px-3 py-2 text-xs">
      <summary className="min-h-6 cursor-pointer rounded py-1 text-muted focus-visible:outline-accent">
        审查与审批 · {card.checks.length}{waiting ? '（' + waiting + ' 项待审批）' : ''}
      </summary>
      <ul className="mt-1.5 space-y-1">{card.checks.map(item => {
        const meta = nodeStatusMeta[displayNodeStatus(item)];
        return <li key={item.id}>
          <button type="button" data-board-check={item.id} aria-haspopup="dialog" onClick={() => onSelect(item.id)}
            className="flex w-full items-center justify-between gap-1.5 rounded-md px-1 py-1.5 text-left hover:bg-subtle focus-visible:outline-accent">
            <span className="min-w-0 [overflow-wrap:anywhere]">{item.title}</span>
            <span className={cn('shrink-0 text-[11px]', meta.text)}>{meta.label}</span>
          </button>
        </li>;
      })}</ul>
    </details>}
    </article>
  );
}
