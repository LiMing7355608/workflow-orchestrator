import { ChevronDown, Waypoints } from 'lucide-react';
import { useState } from 'react';
import { findAgent } from '../../data/agents';
import { grantLabels, grantRoles, grantSlot, assignedGrant, type GrantTask } from '../../lib/model-grants';
import type { ModelGrants } from '../../types/agent';
import { AgentAvatar } from '../agents/AgentIdentity';
import { ReasoningStrength } from '../agents/ReasoningBadge';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';

export function ModelAssignmentPreview({ grants, tasks, draft, onNode }: {
  grants: ModelGrants; tasks: GrantTask[]; draft?: boolean; onNode: (id: string) => void;
}) {
  const unassigned = tasks.filter(task => (task.type === 'implement' || task.type === 'review') && !assignedGrant(grants, task));
  const assigned = new Map<string, GrantTask[]>();
  for (const task of tasks) {
    if (!task.modelSlot || !assignedGrant(grants, task)) continue;
    if (!assigned.has(task.modelSlot)) assigned.set(task.modelSlot, []);
    assigned.get(task.modelSlot)!.push(task);
  }
  const taskCount = Array.from(assigned.values()).reduce((sum, group) => sum + group.length, 0);
  return <section aria-label="模型分配预览" className="space-y-2 rounded-xl border border-line bg-surface p-3.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><Waypoints className="size-4 text-accent" />
        {draft ? '模型分配预览' : '编排器的模型分配'}</h3>
      <span className="text-xs text-muted">{assigned.size} 组已选 · {taskCount} 项任务</span>
    </div>
    <p className="text-xs leading-5 text-muted">
      {draft ? '展开查看各组负责的任务。若要更换分配，请在确认前要求 PM 重拆。' :
        '这里显示计划分配，实际调用以节点记录为准。'}未指定档位时沿用客户端配置。
    </p>
    {unassigned.length > 0 && <p className="text-xs text-danger [overflow-wrap:anywhere]" role="alert">
      以下任务无法匹配已授权的模型：{unassigned.map(task => task.title).join('、')}。请核对分配。
    </p>}
    <div className="grid items-start gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
      {grantRoles.map(role => <div className="min-w-0 space-y-1" key={role}>
        <p className="text-xs font-medium text-muted">{grantLabels[role]} · 已授权 {grants[role].length} 组</p>
        {grants[role].map((item, i) => {
          const slot = grantSlot(role, i);
          const matches = assigned.get(slot) ?? [];
          const name = findAgent(item.agentId)?.label ?? item.agentId;
          const row = <div className="flex min-w-0 flex-1 items-center gap-2">
            <AgentAvatar agentId={item.agentId} label={name} />
            <div className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">
              <p className="font-medium text-ink"><span className="mr-1.5 font-mono text-accent">{slot}</span>{name}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                <span>{item.model}</span>
                <span className="inline-flex items-center gap-1"><ReasoningStrength level={item.reasoning} />{item.reasoning ?? '客户端默认'}</span>
              </p>
            </div>
            <span className="shrink-0 text-[11px] text-muted">{matches.length ? matches.length + ' 项' : '未分配'}</span>
          </div>;
          return matches.length ? <details className="group rounded-lg bg-subtle" key={slot} data-assignment-slot={slot}>
            <summary className="flex cursor-pointer list-none items-center gap-1 rounded-lg p-2 hover:bg-accent-soft">
              {row}<ChevronDown aria-hidden="true" className="size-3.5 text-muted group-open:rotate-180" />
            </summary>
            <ul className="border-t border-line px-2 py-1">
              {matches.map(task => <li key={task.id}>
                <button type="button" className="w-full rounded-md px-2 py-1.5 text-left text-xs text-accent hover:bg-surface [overflow-wrap:anywhere]"
                  onClick={() => onNode(task.id)}>{task.title}</button>
              </li>)}
            </ul>
          </details> : <div key={slot} className="rounded-lg border border-line p-2">{row}</div>;
        })}
      </div>)}
    </div>
  </section>;
}

export function GrantedRetry({ grants, disabled, onRetry }: {
  grants: ModelGrants; disabled: boolean;
  onRetry: (agentId: string, model?: string, modelSlot?: string) => Promise<void>;
}) {
  const [choice, setChoice] = useState('R1');
  const selected = grants.review.find((_, i) => grantSlot('review', i) === choice);
  return <form className="space-y-2" onSubmit={event => {
    event.preventDefault();
    if (!disabled && selected) void onRetry(selected.agentId, selected.model, choice);
  }}>
    <p className="text-xs text-muted">只核对当前草案，不重新拆解。可选择本次授权的审查模型，核对后仍需确认派发。</p>
    <RoundedSelect aria-label="已授权的审查模型" className="studio-control w-full max-w-full"
      value={choice} disabled={disabled} onChange={event => setChoice(event.target.value)}>
      {grants.review.map((item, i) => {
        const slot = grantSlot('review', i);
        return <option key={slot} value={slot}>{slot} · {findAgent(item.agentId)?.label ?? item.agentId} · {item.model} · {item.reasoning ?? '客户端默认'}</option>;
      })}
    </RoundedSelect>
    <Button size="sm" type="submit" disabled={disabled || !selected}>开始核对</Button>
  </form>;
}
