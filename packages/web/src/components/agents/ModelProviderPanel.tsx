import { RoundedSelect } from '../ui/RoundedSelect';
import { providerPresets, settingsForPreset } from '../../lib/provider-presets';
import { KeyRound, Radio, Plus, Check } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { checkModelProvider, discoverModelProvider, fetchModelProviders, removeModelProvider, saveModelProvider } from '../../lib/api';
import { useApiResource } from '../../lib/use-api';
import type { ModelDirectory, ModelProvider, ModelProviderSettings } from '../../types/agent';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { ConfirmDialog, Notice, PanelHeading } from '../ui/Workspace';

const empty: ModelProviderSettings = { label: '', protocol: 'openai', baseUrl: '' };
const field = 'studio-control w-full text-xs';
const label = 'block min-w-0 space-y-1.5 text-xs font-medium text-muted';
const protocols = { openai: 'OpenAI Chat Completions', anthropic: 'Anthropic Messages' };
type Action = 'read' | 'check' | 'save' | 'delete';

export function ModelProviderPanel() {
  const { data: profiles, source, reload, loading } = useApiResource(fetchModelProviders, []);
  const [form, setForm] = useState<ModelProviderSettings>();
  const [directory, setDirectory] = useState<ModelDirectory>();
  const [actionType, setActionType] = useState<Action>();
  const pending = Boolean(actionType);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [checked, setChecked] = useState<Awaited<ReturnType<typeof checkModelProvider>>>();
  const [levels, setLevels] = useState('');
  const [deleting, setDeleting] = useState<string>();
  const keyHint = useId();
  const original = profiles.find((item) => item.id === form?.id);
  const hasSavedKey = original?.hasKey && original.baseUrl === form?.baseUrl && original.protocol === form?.protocol;

  function edit(profile?: ModelProvider) {
    if (profile) {
      const { hasKey: _hasKey, ...settings } = profile;
      setForm(settings);
    } else setForm({ ...empty });
    setSavedNotice('');
    setLevels(profile?.reasoning?.levels.join(', ') ?? '');
    setDeleting(undefined);
    setDirectory(undefined);
    setChecked(undefined);
    setError('');
  }

  async function action(kind: Action, id?: string) {
    if (pending || kind !== 'delete' && !form) return;
    setActionType(kind);
    setError('');
    try {
      const settings = form && { ...form, reasoning: form.reasoning ? { ...form.reasoning,
        levels: [...new Set(levels.split(/[\s,，]+/).filter(Boolean))] } : undefined };
      if (kind === 'delete' && id) {
        await removeModelProvider(id);
        if (form?.id === id) setForm(undefined);
        setDeleting(undefined);
      } else if (kind === 'save' && settings) {
        if (!settings.model?.trim()) throw new Error('请选择默认模型或填写模型 ID。');
        if (settings.reasoning && !settings.reasoning.levels.length) throw new Error('请填写服务商支持的思考档位。');
        await saveModelProvider(settings);
        setSavedNotice('已保存「' + settings.label + '」的接口设置。');
        setForm(undefined);
      } else if (settings && kind === 'read') {
        setDirectory(await discoverModelProvider(settings));
        return;
      } else if (settings && kind === 'check') {
        setChecked(undefined);
        setChecked(await checkModelProvider(settings));
        return;
      }
      reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setActionType(undefined);
    }
  }

  function patch(change: Partial<ModelProviderSettings>) {
    if (form) setForm({ ...form, ...change });
    setChecked(undefined);
    setError('');
    if ('baseUrl' in change || 'protocol' in change || 'apiKey' in change) setDirectory(undefined);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void action('save');
  }

  return <Card className="space-y-3 p-4 sm:p-5">
    <PanelHeading title="自定义模型接口" detail="用于规格访谈、会议、任务拆解和文本审查。"
      actions={!form && <Button type="button" variant="secondary" size="sm" onClick={() => edit()} disabled={source !== 'live'}>
        <Plus className="size-4" />添加接口
      </Button>} />
    {savedNotice && <div className="tooling-confirmation"><Notice tone="success">{savedNotice}</Notice></div>}
    {loading && !profiles.length && <Notice tone="loading">正在读取模型接口…</Notice>}
    {!loading && !form && !profiles.length && <EmptyState icon={Radio} title="还没有网页 API 接口"
      description="添加服务商的 API 地址、密钥和模型 ID 后，可以发起短回复检查。" className="py-8" />}
    {profiles.map((profile) => <div key={profile.id} className="tooling-live-row flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="break-words text-xs font-semibold text-ink">{profile.label}<span className="ml-2 font-normal text-muted">{protocols[profile.protocol]}</span></p>
        <p className="mt-0.5 truncate text-[11px] text-muted" title={profile.baseUrl}>{profile.model} · {profile.baseUrl}</p>
      </div>
      <Button variant="ghost" size="sm" disabled={pending} aria-label={`编辑 ${profile.label}`} onClick={() => edit(profile)}>编辑</Button>
      <Button variant="ghost" size="sm" disabled={pending} aria-label={`移除 ${profile.label}`} onClick={() => setDeleting(profile.id)}>移除</Button>
    </div>)}
    {form && <form onSubmit={save} aria-busy={pending} className="tooling-reveal space-y-3 rounded-xl border border-line bg-subtle/25 p-3 sm:p-4">
      <ol className="tooling-steps" aria-label="接口设置进度">
        <li><span>{form.label.trim() && form.baseUrl.trim() ? <Check aria-label="已填写" /> : '01'}</span><div><strong>连接信息</strong><small>协议、地址和密钥</small></div></li>
        <li><span>{form.model?.trim() ? <Check aria-label="已选模型" /> : '02'}</span><div><strong>默认模型</strong><small>{directory?.models.length ? '已读取模型目录' : '读取目录或填写 ID'}</small></div></li>
        <li><span>{checked ? <Check aria-label="已收到回复" /> : '03'}</span><div><strong>测试回复</strong><small>{checked ? '已收到模型回复' : '可选，不会自动发请求'}</small></div></li>
      </ol>
      {!form.id && <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted">官网 API 预设（可选）</p>
        <div className="flex flex-wrap gap-2">{providerPresets.map(preset =>
          <Button key={preset.label} type="button" variant="secondary" size="sm" disabled={pending}
            onClick={() => { setForm(settingsForPreset(preset)); setLevels(''); setDirectory(undefined); setChecked(undefined); setError(''); }}>
            {preset.label}
          </Button>)}</div>
        <p className="text-xs text-muted">选择仅填表并清空原密钥，不会发请求。请填写对应账户密钥；模型 ID 可改，主动测试可能计费。</p>
      </div>}
      {!form.id && providerPresets.filter(preset => preset.label === form.label).map(preset =>
        <p key={preset.label} className="text-xs text-muted">
          {!preset.baseUrl && '百炼：请从控制台复制本工作空间及地域的 OpenAI 兼容 Base URL，不要把密钥用于其他地域。'}
          {!preset.model && '聚合网关：请手动选择模型；所发内容可转给网关及其上游，请先确认费用和数据处理策略。'}
          <a href={preset.docs} target="_blank" rel="noopener noreferrer" className="ml-1 underline">服务商官方接口文档</a>
        </p>)}
      <fieldset disabled={pending} className="space-y-3">
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className={label}><span>显示名称</span><input className={field} value={form.label} required maxLength={60}
          placeholder="例如 公司模型网关" onChange={(event) => patch({ label: event.target.value })} /></label>
        <label className={label}><span>接口协议</span><RoundedSelect className={field} value={form.protocol} onChange={(event) =>
          patch({ protocol: event.target.value as ModelProviderSettings['protocol'], reasoning: undefined })}>
          <option value="openai">{protocols.openai}</option><option value="anthropic">{protocols.anthropic}</option>
        </RoundedSelect></label>
        <label className={label}><span>服务地址（Base URL）</span><input className={field} type="url" value={form.baseUrl} required
          placeholder="https://example.com/v1" onChange={(event) => patch({ baseUrl: event.target.value })} /></label>
        <label className={label}><span className="flex items-center gap-1"><KeyRound className="size-3" />API 密钥</span>
          <input className={field} autoComplete="off" value={form.apiKey ?? ''} type="password" aria-describedby={keyHint}
            placeholder={hasSavedKey ? '已保存，留空沿用' : '填写密钥，本机免鉴权服务可留空'}
            onChange={(event) => patch({ apiKey: event.target.value || undefined })} />
          <span id={keyHint} className="block font-normal">更换服务地址或协议时，请重新填写密钥。</span></label>
        <label className={label}><span>默认模型 ID</span><input className={field} value={form.model ?? ''}
          placeholder="使用接口返回的模型 ID" onChange={(event) => patch({ model: event.target.value || undefined })} /></label>
        {directory?.models.length ? <label className={label}><span>接口返回 {directory.models.length} 个模型</span>
          <RoundedSelect className={field} value={directory.models.some((entry) => entry.id === form.model) ? form.model : ''}
            onChange={(event) => patch({ model: event.target.value || undefined })}>
            <option value="">选择一个模型</option>
            {directory.models.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </RoundedSelect></label> : null}
      </div>
      <details className="studio-disclosure">
        <summary className="cursor-pointer font-medium">高级参数</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className={label}><span>单次时限（秒）</span><input className={field} type="number" min={30} max={900}
            value={form.timeoutSeconds ?? ''} placeholder="240" onChange={(event) =>
              patch({ timeoutSeconds: event.target.value ? event.target.valueAsNumber : undefined })} /></label>
          <label className={label}><span>输出 Token 上限</span><input className={field} type="number" min={64} max={32768}
            value={form.maxOutputTokens ?? ''} placeholder="沿用接口默认值" onChange={(event) =>
              patch({ maxOutputTokens: event.target.value ? event.target.valueAsNumber : undefined })} /></label>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" checked={form.streaming !== false} onChange={(event) => patch({ streaming: event.target.checked })} />
            流式输出
          </label>
          <label className={label}><span>默认模型的思考参数格式</span>
            <RoundedSelect className={field} value={form.reasoning?.format ?? ''} onChange={(event) => {
              const value = event.target.value as NonNullable<ModelProviderSettings['reasoning']>['format'] | '';
              patch({ reasoning: value ? { format: value, levels: [] } : undefined });
              setLevels(value === 'toggle' ? 'off, on' : value === 'deepseek' ? 'off, low, high, max' : value ? 'low, medium, high' : '');
            }}>
              <option value="">读取服务商目录</option>
              {form.protocol === 'openai' && <option value="openai">OpenAI reasoning_effort</option>}
              <option value="deepseek">DeepSeek thinking + effort</option>
              {form.protocol === 'anthropic' && <option value="anthropic">Anthropic output_config.effort</option>}
              {form.protocol === 'openai' && <option value="toggle">网关 enable_thinking 开关</option>}
            </RoundedSelect>
          </label>
          {form.reasoning && <label className={label}><span>服务商支持的档位 ID</span>
            <input className={field} value={levels} placeholder="例如 low, high, max" onChange={(event) => setLevels(event.target.value)} />
          </label>}
        </div>
        <p className="mt-1 text-xs text-muted">档位配置只应用于当前默认模型。请按服务商文档填写。单次时限用于接口异常保护。</p>
      </details>
      </fieldset>
      {checked && <div className="tooling-confirmation"><Notice tone="success">已收到 {checked.model} 的回复 · {(checked.timeMs / 1000).toFixed(1)} 秒
        {checked.requestId && <p className="[overflow-wrap:anywhere]">请求 ID {checked.requestId}</p>}</Notice></div>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" disabled={pending || !form.label.trim() || !form.baseUrl.trim()}
          onClick={() => void action('read')}>{actionType === 'read' ? '正在读取…' : '读取模型'}</Button>
        <Button type="button" size="sm" variant="secondary" disabled={pending || !form.model?.trim() || !form.label.trim() || !form.baseUrl.trim()}
          onClick={() => void action('check')}>{actionType === 'check' ? '等待接口回复…' : '发送短回复检查'}</Button>
        {directory && !directory.models.length && <span className="text-xs text-muted">接口未列出模型，可手动填写。</span>}
        <div className="ml-auto flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => { setForm(undefined); setError(''); }}>取消</Button>
          <Button type="submit" size="sm" disabled={pending}>{actionType === 'save' ? '正在保存…' : '保存接口'}</Button>
        </div>
      </div>
    </form>}
    {!form && error && <Notice tone="error">{error}</Notice>}
    <ConfirmDialog open={Boolean(deleting)} action="移除接口" busy={pending} title="移除模型接口"
      onCancel={() => setDeleting(undefined)} onConfirm={() => void action('delete', deleting)}>
      使用该接口的历史记录仍可读取。继续调用时需要选择可用的模型接口。
    </ConfirmDialog>
    {!form && profiles.length > 0 && <div className="text-xs text-muted">在 <Link to="/new" className="font-medium text-accent hover:underline">新建运行</Link> 或会议里选择已添加的接口。</div>}
  </Card>;
}
