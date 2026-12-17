import { ArrowUpToLine, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { AgentProfile, ModelGrant, ModelGrants } from '../../types/agent';
import { grantAgents, grantIssue, grantKey, grantLabels, grantLimit, grantRoles, grantSlot, hasGrantDirectory,
  type GrantRole } from '../../lib/model-grants';
import { AgentAvatar } from '../agents/AgentIdentity';
import { AgentModelField } from '../agents/AgentModelField';
import { ReasoningStrength } from '../agents/ReasoningBadge';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';
import { Segmented } from '../ui/Segmented';

export function ModelGrantEditor({ agents, grants, onChange, workspaceRoot, replay }: {
  agents: AgentProfile[]; grants: ModelGrants; onChange: (next: ModelGrants) => void;
  workspaceRoot: string; replay: boolean;
}) {
  const [role, setRole] = useState<GrantRole>('implement');
  const label = grantLabels[role];
  const replace = (key: GrantRole, list: ModelGrant[]) => onChange({ ...grants, [key]: list });
  return <section className="min-w-0 space-y-3 text-xs" aria-label="授权模型库" data-model-grant-editor="">
    <div className="space-y-1">
      <h3 className="font-semibold text-ink">本次授权模型库</h3>
      <p className="leading-5 text-muted">PM 只能按任务选用你加入的组合。两类各需一组，最多各 8 组；派发前可逐项核对。</p>
    </div>
    <div className="space-y-2 rounded-xl border border-line p-2.5">
      <Segmented ariaLabel="添加到哪个模型库" fill value={role} onChange={setRole}
        options={grantRoles.map(key => ({ value: key, label: grantLabels[key] + ' · ' + grants[key].length }))} />
      <GrantPicker key={role} agents={grantAgents(agents, role)} workspaceRoot={workspaceRoot}
        label={label} replay={replay} existing={grants[role]} onAdd={item => replace(role, [...grants[role], item])} />
    </div>
    <div className="space-y-2" aria-live="polite">
      {grantRoles.map(key => <section key={key} aria-label={grantLabels[key] + '许可范围'}>
        <h4 className="mb-1.5 flex items-center justify-between gap-2 font-semibold text-ink">
          <span>{grantLabels[key]}库</span><span className="text-xs font-normal text-muted">{grants[key].length} / {grantLimit}</span>
        </h4>
        {grants[key].length === 0 ? <p className="rounded-lg bg-subtle px-2.5 py-2 text-muted">尚未授权{grantLabels[key]}模型</p> :
          <ol className="space-y-1">{grants[key].map((item, i) => {
            const agent = agents.find(entry => entry.id === item.agentId);
            const slot = grantSlot(key, i);
            const others = grants[key].filter((_, j) => j !== i);
            return <li key={grantKey(item)} className="flex min-w-0 items-center gap-2 rounded-lg bg-subtle px-2 py-2" data-grant-slot={slot}>
              <AgentAvatar agentId={item.agentId} label={agent?.label ?? item.agentId} src={agent?.logo} />
              <div className="min-w-0 flex-1 space-y-0.5 [overflow-wrap:anywhere]">
                <div className="font-medium text-ink"><span className="mr-1 font-mono text-accent">{slot}</span>{agent?.label ?? item.agentId}</div>
                <div className="text-[11px] text-muted">{item.model}</div>
                <div className="flex items-center gap-1 text-[11px] text-muted">
                  <ReasoningStrength level={item.reasoning} />{item.reasoning ?? '客户端默认'}
                </div>
              </div>
              {i > 0 && <Button variant="ghost" size="icon" aria-label={'设为' + grantLabels[key] + '首选 ' + slot}
                onClick={() => replace(key, [item, ...others])}><ArrowUpToLine className="size-3.5" /></Button>}
              <Button variant="ghost" size="icon" aria-label={'移除' + grantLabels[key] + ' ' + slot}
                onClick={() => replace(key, others)}><X className="size-3.5" /></Button>
            </li>;
          })}</ol>}
      </section>)}
    </div>
    <p className="leading-5 text-muted">首项用于该角色的对话。R1 负责首次草案核对；未指定档位时沿用客户端配置。</p>
  </section>;
}

function GrantPicker({ agents, label, existing, workspaceRoot, replay, onAdd }: {
  agents: AgentProfile[]; label: string; existing: ModelGrant[]; workspaceRoot: string;
  replay: boolean; onAdd: (candidate: ModelGrant) => void;
}) {
  const [id, setId] = useState('');
  const [model, setModel] = useState('');
  const [reasoning, setReasoning] = useState<string>();
  const [ready, setReady] = useState(false);
  const agent = id ? agents.find(entry => entry.id === id) : agents[0];
  const candidate = { agentId: agent?.id ?? '', model, reasoning };
  const issue = grantIssue(agent, candidate, existing);
  function choose(next: string) { setModel(next); setReasoning(undefined); }
  if (!agents.length) return <p className="leading-5 text-warning" role="status">
    暂无可选 CLI。请启用能指定模型的本地客户端{label === '实现' && '，且需支持文件工具'}。
  </p>;
  return <>
    <label className="block space-y-1.5 text-muted">
      <span>{label} CLI</span>
      <RoundedSelect className="studio-control w-full min-w-0" value={agent?.id ?? ''}
        onChange={event => { setId(event.target.value); choose(''); setReady(false); }}>
        {!agent && <option value="">请重新选择 CLI</option>}
        {agents.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </RoundedSelect>
    </label>
    {agent && <AgentModelField key={agent.id} agent={agent} label={label + '候选模型'}
      value={model} onChange={choose} workspaceRoot={workspaceRoot}
      grantMode={!replay && hasGrantDirectory(agent) ? 'directory' : 'explicit'}
      onGrantReady={setReady} reasoning={replay ? undefined : { value: reasoning, onChange: setReasoning }} />}
    {replay && <p className="text-[11px] text-muted">回放只演示分配，不指定或验证真实 CLI 档位。</p>}
    {model && <p className="select-text text-[11px] text-muted [overflow-wrap:anywhere]">{model}</p>}
    {(model || existing.length >= grantLimit) && issue && <p className="text-[11px] text-muted" role="status">{issue}</p>}
    <Button className="w-full" size="sm" variant="secondary" disabled={!ready || !!issue}
      onClick={() => { if (ready && !issue) onAdd(candidate); }}>
      <Plus aria-hidden="true" className="size-3.5" />加入{label}库
    </Button>
  </>;
}
