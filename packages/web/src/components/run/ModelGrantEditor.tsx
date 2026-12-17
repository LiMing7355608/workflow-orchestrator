import { ArrowUpToLine, ChevronUp, CodeXml, Pencil, Plus, ScanEye, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { AgentProfile, ModelGrant, ModelGrants } from '../../types/agent';
import { grantAgents, grantIssue, grantKey, grantLabels, grantLimit, grantRoles, grantSlot, hasGrantDirectory,
  type GrantRole } from '../../lib/model-grants';
import { AgentAvatar } from '../agents/AgentIdentity';
import { AgentModelField } from '../agents/AgentModelField';
import { ReasoningStrength } from '../agents/ReasoningBadge';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';

type Picker = { role: GrantRole; edit?: string };

export function ModelGrantEditor({ agents, grants, onChange, workspaceRoot, replay, template = false }: {
  agents: AgentProfile[]; grants: ModelGrants; onChange: (next: ModelGrants) => void;
  workspaceRoot: string; replay: boolean; template?: boolean;
}) {
  const id = useId();
  const editor = useRef<HTMLElement>(null);
  const [picker, setPicker] = useState<Picker | null>(() => {
    const role = grantRoles.find(key => !grants[key].length);
    return role ? { role } : null;
  });
  const limit = template ? 1 : grantLimit;
  function focus(role: GrantRole, target: string) {
    requestAnimationFrame(() => {
      const section = editor.current?.querySelector('[data-grant-role="' + role + '"]');
      (section?.querySelector<HTMLElement>(target) ?? section?.querySelector('h4'))?.focus();
    });
  }
  function update(role: GrantRole, list: ModelGrant[]) {
    if (list.length > limit && list.length >= grants[role].length) return;
    const next = { ...grants, [role]: list };
    onChange(next);
    // Keep the other role untouched. Never turn an unconfirmed picker value into a grant.
    const missing = grantRoles.find(key => !next[key].length);
    setPicker(missing ? { role: missing } : null);
    focus(missing ?? role, missing ? 'select' : '[data-grant-add], [data-grant-edit]');
  }
  return <section ref={editor} className="min-w-0 text-xs [overflow-wrap:anywhere]" aria-label="授权模型库" data-model-grant-editor="">
    <p className="pb-2 leading-5 text-muted">{template ? '使用模板时，实现与审查各授权一组。'
      : '实现和审查各可授权 1–8 组。单组直接使用，多组由 PM 按任务选择。'}</p>
    {grantRoles.map(role => {
      const label = grantLabels[role];
      const Icon = role === 'implement' ? CodeXml : ScanEye;
      const list = grants[role];
      const choices = grantAgents(agents, role);
      const overLimit = list.length > limit;
      const edit = picker?.role === role ? picker.edit : undefined;
      const index = list.findIndex(item => grantKey(item) === edit);
      const adding = picker?.role === role && !edit && list.length < limit;
      const editing = index >= 0 && !overLimit;
      const panel = id + '-' + role;
      function cancel() {
        setPicker(null);
        focus(role, editing ? '[data-grant-slot="' + grantSlot(role, index) + '"] [data-grant-edit]' : '[data-grant-add]');
      }
      return <section key={role} aria-label={label + '许可范围'} data-grant-role={role} className="min-w-0 border-t border-line py-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <h4 tabIndex={-1} className="flex min-h-8 flex-wrap items-center gap-1.5 font-semibold text-ink">
            <Icon aria-hidden="true" className={role === 'implement' ? 'size-4 text-accent' : 'size-4 text-review'} />{label}
            <span aria-live="polite" className="text-[11px] font-normal text-muted">
              {!list.length ? '待选择' : list.length === 1 ? '仅此一组' : list.length + ' 组候选'}
            </span>
          </h4>
          {list.length < limit && <Button data-grant-add="" aria-label={(adding ? '收起添加' : '添加') + label + '模型'} aria-expanded={adding}
            aria-controls={adding ? panel : undefined} variant="ghost" size="sm" className="gap-1 px-2 text-accent"
            onClick={() => adding ? cancel() : setPicker({ role })}>
            {adding ? <ChevronUp aria-hidden="true" className="size-3.5" /> : <Plus aria-hidden="true" className="size-3.5" />}
            {adding ? '收起' : '添加'}
          </Button>}
        </div>
        {overLimit && <p className="mb-1.5 text-xs leading-5 text-warning" role="alert">
          {label}已授权 {list.length} 组，请移除多余的组合，仅保留 {limit} 组。
        </p>}
        {!list.length ? <span className="sr-only">尚未授权{label}模型</span> :
          <ol className="mt-1 space-y-1.5">{list.map((item, i) => {
            const agent = choices.find(entry => entry.id === item.agentId);
            const slot = grantSlot(role, i);
            const others = list.filter((_, j) => j !== i);
            const issue = grantIssue(agent, item, list.slice(0, i));
            return <li key={grantKey(item)} className="min-w-0 rounded-lg bg-subtle p-1" data-grant-slot={slot}>
              <div className="flex min-w-0 items-center">
                <button type="button" data-grant-edit="" disabled={overLimit} aria-label={'编辑' + label + ' ' + slot}
                  aria-describedby={panel + '-' + slot} aria-expanded={editing && index === i} aria-controls={editing && index === i ? panel : undefined}
                  className="group flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left enabled:hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent"
                  onClick={() => {
                    if (editing && index === i) return cancel();
                    setPicker({ role, edit: grantKey(item) }); focus(role, 'select');
                  }}>
                  <AgentAvatar agentId={item.agentId} label={agent?.label ?? item.agentId} src={agent?.logo} className="new-run-avatar" />
                  <span id={panel + '-' + slot} className="min-w-0 flex-1 space-y-0.5">
                    <span className="flex items-center gap-1.5 font-medium text-ink">
                      <span className="font-mono text-accent">{slot}</span>
                      <span className="min-w-0">{agent?.label ?? item.agentId}</span>
                      {!overLimit && <Pencil aria-hidden="true" className="size-3 shrink-0 text-muted group-hover:text-accent" />}
                    </span>
                    <span className="block text-[11px] text-muted">{item.model}</span>
                    <span className="flex items-center gap-1 text-[11px] text-muted">
                      <ReasoningStrength level={item.reasoning} />{item.reasoning ?? '客户端默认'}
                    </span>
                  </span>
                </button>
                {i > 0 && !overLimit && <Button variant="ghost" size="icon" className="shrink-0" aria-label={'设为' + label + '首选 ' + slot}
                  onClick={() => update(role, [item, ...others])}><ArrowUpToLine className="size-3.5" /></Button>}
                <Button variant="ghost" size="icon" className="shrink-0 hover:text-danger" aria-label={'移除' + label + ' ' + slot}
                  onClick={() => update(role, others)}><X className="size-3.5" /></Button>
              </div>
              {issue && <p className="px-1 pb-1 text-[11px] text-warning" role="status">{issue}</p>}
            </li>;
          })}</ol>}
        {(adding || editing) && <div id={panel} className="mt-1 min-w-0 space-y-2 rounded-xl border border-line bg-panel-highlight p-2.5"
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
              event.preventDefault(); event.stopPropagation(); cancel();
            }
          }}>
          <GrantPicker key={edit ?? 'new'} agents={choices} workspaceRoot={workspaceRoot}
            label={label} replay={replay} original={list[index]} existing={list.filter((_, i) => i !== index)}
            onCancel={cancel} onAdd={item => update(role, editing ? list.map((entry, i) => i === index ? item : entry) : [...list, item])} />
        </div>}
      </section>;
    })}
    {grantRoles.some(role => grants[role].length > 1) && !template &&
      <p className="pt-1 text-[11px] leading-5 text-muted">R1 负责首次草案核对。运行中仅与 PM 对话。</p>}
  </section>;
}

function GrantPicker({ agents, label, existing, workspaceRoot, replay, onAdd, onCancel, original }: {
  agents: AgentProfile[]; label: string; existing: ModelGrant[]; workspaceRoot: string;
  replay: boolean; onAdd: (candidate: ModelGrant) => void; onCancel: () => void; original?: ModelGrant;
}) {
  const [id, setId] = useState(original?.agentId ?? agents[0]?.id ?? '');
  const [model, setModel] = useState(original?.model ?? '');
  const [reasoning, setReasoning] = useState<string | undefined>(original?.reasoning);
  const [ready, setReady] = useState(false);
  const agent = id ? agents.find(entry => entry.id === id) : agents[0];
  const candidate = { agentId: agent?.id ?? '', model, reasoning };
  const issue = grantIssue(agent, candidate, existing);
  function choose(next: string) {
    // Pin the CLI as soon as the user chooses a model, even if clients loaded late.
    if (next && agent) setId(agent.id);
    setModel(next); setReasoning(undefined);
  }
  if (!agents.length) return <p className="leading-5 text-warning" role="status">
    暂无可选 CLI。请启用能指定模型的本地客户端{label === '实现' && '，且需支持文件工具'}。
  </p>;
  return <>
    <label className="block space-y-1.5 text-muted">
      <span>{label} CLI</span>
      <RoundedSelect aria-label={label + ' CLI'} className="studio-control w-full min-w-0" value={agent?.id ?? ''}
        onChange={event => { setId(event.target.value); choose(''); setReady(false); }}>
        {!agent && <option value="">请重新选择 CLI</option>}
        {agents.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </RoundedSelect>
    </label>
    {agent && <AgentModelField key={agent.id} agent={agent} label={label + '候选模型'}
      value={model} onChange={choose} workspaceRoot={workspaceRoot}
      grantMode={!replay && hasGrantDirectory(agent) ? 'directory' : 'explicit'}
      onGrantReady={setReady} reasoning={replay ? undefined : { value: reasoning, onChange: setReasoning }} />}
    {original && <p className="text-[11px] text-muted">保存前仍使用原组合。按 Esc 取消编辑。</p>}
    {model && <p className="select-text text-[11px] text-muted [overflow-wrap:anywhere]">{model}</p>}
    {model && issue && <p className="text-[11px] text-warning" role="status">{issue}</p>}
    <div className="flex gap-2">
      {original && <Button size="sm" variant="secondary" onClick={onCancel}>取消</Button>}
      <Button className="min-w-0 flex-1" size="sm" disabled={!ready || !!issue}
        onClick={() => { if (ready && !issue) onAdd(candidate); }}>
        {original ? '保存' + label + '模型' : <><Plus aria-hidden="true" className="size-3.5" />加入{label}库</>}
      </Button>
    </div>
  </>;
}
