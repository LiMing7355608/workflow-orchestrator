import { FolderOpen, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { pickDirectory } from '../../lib/api';
import type { AgentProfile } from '../../types/agent';
import type { MeetingActor, MeetingRole, MeetingSettings } from '../../types/operations';
import { AgentModelField } from '../agents/AgentModelField';
import { Button } from '../ui/Button';

export const inputStyle = 'studio-control w-full text-xs placeholder:text-passive';
const labelStyle = 'block space-y-1.5 text-xs font-medium text-muted';
const scheduleDefaults = { maxCalls: 42, maxMinutes: 12 };
const actorLabels = { host: ['主持客户端', '主持模型'], member: ['执行客户端', '成员模型'], shared: ['共享客户端', '共享模型'] };

function ActorFields({ agents, value, onChange, workspaceRoot, kind = 'member' }: {
  agents: AgentProfile[]; value: MeetingActor; onChange: (actor: MeetingActor) => void; workspaceRoot: string; kind?: keyof typeof actorLabels;
}) {
  const agentId = value.agentId;
  const [clientLabel, modelLabel] = actorLabels[kind];
  return <div className="grid gap-3 sm:grid-cols-2">
    <label className={labelStyle}>
      <span>{clientLabel}</span>
      <select className={inputStyle} value={agentId} onChange={(event) => onChange({ agentId: event.target.value })}>
        <option value="">{agents.length ? '选择客户端' : '暂无可用客户端'}</option>
        {agentId && !agents.some((agent) => agent.id === agentId) && <option value={agentId}>{agentId} · 不可用</option>}
        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.label}</option>)}
      </select>
    </label>
    {agentId ? <AgentModelField agent={agents.find((agent) => agent.id === agentId)} value={value.model ?? ''}
      onChange={(model) => onChange({ agentId, model: model.trim() || undefined, reasoning: undefined })} label={modelLabel} workspaceRoot={workspaceRoot}
      reasoning={{ value: value.reasoning, onChange: (reasoning) => onChange({ ...value, agentId, reasoning }) }} /> :
      <div className={labelStyle}><span>{modelLabel}</span>
        <p className="flex h-9 items-center rounded-lg border border-line bg-subtle px-2.5 text-xs font-normal">先选客户端</p>
      </div>}
  </div>;
}

export function MeetingEditor({ agents, initial, prefill, directory, fixedDirectory, canBrowse, busy, onSave, onCancel, rosterOnly = false }: {
  agents: AgentProfile[];
  initial?: MeetingSettings;
  prefill?: MeetingSettings;
  fixedDirectory?: boolean;
  directory?: string;
  canBrowse: boolean;
  busy: boolean;
  onSave: (settings: MeetingSettings, root: string) => void;
  onCancel?: () => void;
  rosterOnly?: boolean;
}) {
  const [settings, setSettings] = useState<MeetingSettings>(initial ?? prefill ?? {
    title: '', agenda: '', mode: 'manual', host: { agentId: '' }, roles: [], rounds: 2, roundControl: 'host',
  });
  const [folder, setFolder] = useState(directory ?? '');
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState('');
  const firstAgent = agents[0]?.id || '';
  const [keys, setKeys] = useState(() => settings.roles.map(() => crypto.randomUUID()));
  const [sharedActor, setSharedActor] = useState<MeetingActor | null>(null);
  const host = { ...settings.host, agentId: settings.host.agentId || firstAgent };
  const shared = sharedActor ?? host;
  const budget = settings.budget ?? scheduleDefaults;
  const automatic = settings.roundControl === 'host';
  const assigned = settings.roles.filter((role) => role.agentId).length;
  const change = (patch: Partial<MeetingSettings>) => setSettings((current) => ({ ...current, ...patch }));

  const updateRole = (index: number, patch: Partial<MeetingRole>) => {
    setSettings((current) => ({ ...current, roles: current.roles.map((role, at) => at === index ? { ...role, ...patch } : role) }));
  };

  async function browse() {
    setBrowsing(true);
    const selected = await pickDirectory();
    setBrowsing(false);
    if (selected?.path) setFolder(selected.path);
    else if (selected?.message) setError(selected.message);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (!host.agentId || !folder.trim()) { setError('请选择主持 Agent 和会议目录。'); return; }
    if (assigned !== settings.roles.length) { setError('请为每个角色选择客户端。'); return; }
    onSave({ ...settings, host, roles: settings.roles.map((role) => ({ ...role, positioning: role.positioning?.trim() || undefined })) }, folder.trim());
  }

  return <form onSubmit={save} className="space-y-4">
    {!rosterOnly && <>
    <div className={automatic ? 'grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,170px)]' : 'grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,170px)_105px]'}>
      <label className={labelStyle}><span>会议名称</span>
        <input className={inputStyle} value={settings.title} onChange={(event) => change({ title: event.target.value })} required maxLength={100} placeholder="例如 校园活动报名方案评审" />
      </label>
      <label className={labelStyle}><span>讨论方式</span>
        <select value={settings.roundControl ?? 'manual'} className={inputStyle}
          onChange={(event) => change({ roundControl: event.target.value as 'manual' | 'host' })}>
          <option value="host">主持模型自主收敛</option><option value="manual">固定轮次</option>
        </select>
      </label>
      {!automatic && <label className={labelStyle}><span>每次轮数</span>
        <select value={settings.rounds} className={inputStyle} onChange={(event) => change({ rounds: Number(event.target.value) })}>
          {[1, 2, 3, 4].map((rounds) => <option key={rounds} value={rounds}>{rounds} 轮</option>)}
        </select>
      </label>}
    </div>
    {automatic && <details className="rounded-xl border border-line px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-ink">本次讨论预算 <span className="ml-2 font-normal text-muted">{budget.maxCalls} 次调用 · {budget.maxMinutes} 分钟</span></summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <label className={labelStyle}><span>调用次数上限</span>
          <input className={inputStyle} type="number" min={19} max={120} value={budget.maxCalls}
            onChange={(event) => change({ budget: { ...budget, maxCalls: Number(event.target.value) } })} />
        </label>
        <label className={labelStyle}><span>时间上限（分钟）</span>
          <input className={inputStyle} type="number" min={1} max={60} value={budget.maxMinutes}
            onChange={(event) => change({ budget: { ...budget, maxMinutes: Number(event.target.value) } })} />
        </label>
      </div>
      <p className="mt-2 text-xs text-muted">预算覆盖本次讨论、复核、主持判断和自动汇总。手动继续时开启新预算。</p>
    </details>}
    <label className={labelStyle}><span>议题与预期结果</span>
      <textarea className={inputStyle} value={settings.agenda} onChange={(event) => change({ agenda: event.target.value })} required rows={4} maxLength={8000}
        placeholder="需要讨论什么？希望最后得到哪些决策或方案？" />
    </label>
    <label className={labelStyle}><span>产物目录</span>
      <div className="flex gap-2">
        <input className={inputStyle} value={folder} onChange={(event) => setFolder(event.target.value)} required readOnly={Boolean(initial || fixedDirectory)} placeholder="选择已有目录或粘贴其绝对路径" />
        {!initial && !fixedDirectory && canBrowse && <Button variant="secondary" type="button" disabled={browsing} onClick={() => void browse()}><FolderOpen className="size-4" />浏览</Button>}
      </div>
    </label>
    <fieldset className="space-y-2 rounded-xl border border-line p-3">
      <legend className="px-1 text-xs font-semibold text-ink">组织方式</legend>
      <div className="flex flex-wrap gap-2">
        {(['manual', 'auto'] as const).map((mode) => <label key={mode} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs ${settings.mode === mode ? 'border-accent/35 bg-accent-soft' : 'border-line'}`}>
          <input type="radio" name="meeting-mode" checked={settings.mode === mode} onChange={() => change({ mode })} className="accent-accent" />
          {mode === 'manual' ? '手动安排成员' : '主持模型托管分配'}
        </label>)}
      </div>
      <ActorFields agents={agents} value={host} onChange={(actor) => change({ host: actor.agentId ? actor : { agentId: firstAgent } })} workspaceRoot={folder} kind="host" />
    </fieldset>
    </>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      {rosterOnly ? <p className="text-xs tabular-nums text-muted">已分配客户端 {assigned} / {settings.roles.length}</p> :
        <h3 className="text-sm font-semibold text-ink">成员角色</h3>}
      <Button variant="secondary" size="sm" type="button" disabled={settings.roles.length >= 8 || !firstAgent} onClick={() => {
        setKeys([...keys, crypto.randomUUID()]);
        change({ roles: [...settings.roles, { name: '', responsibility: '', prompt: '', agentId: '' }] });
      }}><Plus className="size-3.5" />添加角色</Button>
    </div>
    {settings.roles.length === 0 && <p className="text-xs text-muted">{settings.mode === 'auto' ? '主持模型先拟定角色和职责，随后可为每个角色选择客户端和模型。' : '添加角色，设置该成员的职责、提示词与模型。'}</p>}
    {settings.roles.length > 1 && <details className="rounded-xl border border-line bg-subtle/40 px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-semibold text-ink">多个角色共用模型</summary>
      <div className="mt-3 space-y-2">
        <ActorFields agents={agents} value={shared} onChange={setSharedActor} workspaceRoot={folder} kind="shared" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted">每个角色保留独立提示词、发言和复核。</p>
          <Button type="button" size="sm" variant="secondary" disabled={!shared.agentId}
            onClick={() => change({ roles: settings.roles.map((role) => ({ ...role, agentId: shared.agentId, model: shared.model, reasoning: shared.reasoning })) })}>应用到全部角色</Button>
        </div>
      </div>
    </details>}
    {settings.roles.length > 0 && <div className="grid items-start gap-3 xl:grid-cols-2">
    {settings.roles.map((role, index) => <fieldset key={keys[index]} aria-label={role.name || '新增角色'} className="min-w-0 space-y-3 rounded-xl border border-line bg-subtle/25 p-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_auto]">
        <label className={labelStyle}><span>角色名称</span><input className={inputStyle} value={role.name} required maxLength={60}
          onChange={(event) => updateRole(index, { name: event.target.value })} placeholder="例如 产品经理" /></label>
        <label className={labelStyle}><span>负责事项</span><input className={inputStyle} value={role.responsibility} required maxLength={240}
          onChange={(event) => updateRole(index, { responsibility: event.target.value })} placeholder="例如 核对用户场景与验收" /></label>
        <Button variant="ghost" size="sm" type="button" className="self-end text-danger" onClick={() => {
          setKeys(keys.filter((_, at) => at !== index));
          change({ roles: settings.roles.filter((_, at) => at !== index) });
        }}><Trash2 className="size-3.5" />移除角色</Button>
      </div>
      <label className={labelStyle}><span>角色定位</span><input className={inputStyle} value={role.positioning ?? ''} maxLength={180}
        onChange={(event) => updateRole(index, { positioning: event.target.value })} placeholder="例如 代表首期用户核对产品价值" /></label>
      <label className={labelStyle}><span>人格提示词（可选）</span>
        <textarea className={inputStyle} value={role.prompt} rows={2} maxLength={4000} onChange={(event) => updateRole(index, { prompt: event.target.value })}
          placeholder="说明如何分析、发现风险和向其他成员提问。" />
      </label>
      <ActorFields agents={agents} value={role} workspaceRoot={folder} onChange={(actor) => updateRole(index, { ...actor, model: actor.model, reasoning: actor.reasoning })} />
    </fieldset>)}
    </div>}
    {error && <p className="text-xs text-danger" role="alert">{error}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {onCancel && <Button variant="secondary" type="button" onClick={onCancel}>取消</Button>}
      <Button type="submit" disabled={busy || !firstAgent || assigned !== settings.roles.length || rosterOnly && settings.roles.length === 0}>
        {busy ? '正在保存…' : rosterOnly ? '确认成员配置' : initial ? '保存会议设置' : settings.mode === 'auto' ? '创建并分配角色' : '创建会议'}
      </Button>
    </div>
  </form>;
}
