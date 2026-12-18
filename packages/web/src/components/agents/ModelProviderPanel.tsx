import { RoundedSelect } from '../ui/RoundedSelect';
import { providerPresets, settingsForPreset } from '../../lib/provider-presets';
import { ChevronRight, KeyRound, Radio, Plus, ExternalLink } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import './model-provider-settings.css';
import { checkModelProvider, discoverModelProvider, fetchModelProviders, removeModelProvider, saveModelProvider, setAgentEnabled } from '../../lib/api';
import { useApiResource } from '../../lib/use-api';
import type { ModelDirectory, ModelProvider, ModelProviderSettings } from '../../types/agent';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Toggle } from '../ui/Toggle';
import { EmptyState } from '../ui/EmptyState';
import { ConfirmDialog, Notice, PanelHeading } from '../ui/Workspace';

const empty: ModelProviderSettings = { label: '', protocol: 'openai', baseUrl: '' };
const field = 'studio-control w-full text-xs';
const label = 'block min-w-0 space-y-1.5 text-xs font-medium text-muted';
const protocols = { openai: 'OpenAI Chat Completions', anthropic: 'Anthropic Messages' };
type Action = 'read' | 'check' | 'save' | 'delete' | 'toggle';

export function providerHost(value: string) {
  try { return new URL(value).host; } catch { return '地址不可读'; }
}

// Typed secrets belong to this draft endpoint, just as saved keys are scoped on the server.
export function updateProviderDraft(form: ModelProviderSettings, change: Partial<ModelProviderSettings>) {
  const next = { ...form, ...change };
  if (form.baseUrl !== next.baseUrl || form.protocol !== next.protocol) delete next.apiKey;
  return next;
}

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
  const [deleting, setDeleting] = useState<ModelProvider>();
  const [keyCleared, setKeyCleared] = useState(false);
  const [presetLabel,setPresetLabel] = useState('');
  const selectedPreset = providerPresets.find(item => item.label === presetLabel);
  const testHint = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const originRef = useRef<HTMLButtonElement>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const [returnTarget, setReturnTarget] = useState<{ id?: string }>();
  const editorOpen = Boolean(form);
  useEffect(() => { if (editorOpen) nameRef.current?.focus(); },[editorOpen]);
  // Form and list never coexist. Wait for the new row to mount and become
  // enabled, without stealing focus if the user has moved on during a save.
  useEffect(() => {
    if (!returnTarget || editorOpen || loading || pending) return;
    if (document.activeElement === document.body) {
      (rowRef.current ?? retryRef.current ?? originRef.current)?.focus();
    }
    setReturnTarget(undefined);
  }, [returnTarget, editorOpen, loading, pending]);
  const original = profiles.find((item) => item.id === form?.id);
  const sameService = original?.baseUrl === form?.baseUrl && original?.protocol === form?.protocol;
  const hasSavedKey = original?.hasKey && sameService && !original.keyUnavailable;

  function edit(profile?: ModelProvider) {
    setPresetLabel('');
    setKeyCleared(false);
    if (profile) {
      const { enabled: _enabled, hasKey: _hasKey, keyUnavailable: _keyUnavailable, ...settings } = profile;
      setForm(settings);
    } else setForm({ ...empty });
    setSavedNotice('');
    setLevels(profile?.reasoning?.levels.join(', ') ?? '');
    setDeleting(undefined);
    setDirectory(undefined);
    setChecked(undefined);
    setError('');
  }

  function closeEditor() {
    setReturnTarget({ id: form?.id });
    setForm(undefined);
    setError('');
  }

  async function toggleProvider(id: string, enabled: boolean) {
    if (pending || loading || source !== 'live') return;
    setActionType('toggle');
    setError('');
    setSavedNotice('');
    try {
      await setAgentEnabled(id, enabled, 'api');
      await reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setActionType(undefined);
    }
  }

  async function action(kind: Exclude<Action, 'toggle'>, id?: string) {
    if (pending || kind !== 'delete' && !form) return;
    setActionType(kind);
    setError('');
    try {
      const settings = form && { ...form, reasoning: form.reasoning ? { ...form.reasoning,
        levels: [...new Set(levels.split(/[\s,，]+/).filter(Boolean))] } : undefined };
      if (kind === 'delete' && id) {
        await removeModelProvider(id);
        if (form?.id === id) setForm(undefined);
        setSavedNotice('已移除「' + deleting?.label + '」的接口设置。');
        setDeleting(undefined);
      } else if (kind === 'save' && settings) {
        if (!settings.model?.trim()) throw new Error('请选择默认模型或填写模型 ID。');
        if (settings.reasoning && !settings.reasoning.levels.length) throw new Error('请填写服务商支持的思考档位。');
        await saveModelProvider(settings);
        setSavedNotice('已保存「' + settings.label + '」的接口设置。');
        closeEditor();
      } else if (settings && kind === 'read') {
        setDirectory(await discoverModelProvider(settings));
        return;
      } else if (settings && kind === 'check') {
        setChecked(undefined);
        setChecked(await checkModelProvider(settings));
        return;
      }
      await reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setActionType(undefined);
    }
  }

  function patch(change: Partial<ModelProviderSettings>) {
    if (!form) return;
    const next = updateProviderDraft(form, change);
    if ('apiKey' in change) setKeyCleared(false);
    else if (form.apiKey && !next.apiKey) setKeyCleared(true);
    setForm(next);
    setChecked(undefined);
    setError('');
    if ('baseUrl' in change || 'protocol' in change || 'apiKey' in change) setDirectory(undefined);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void action('save');
  }

  return <Card className="provider-panel" data-provider-panel>
    <PanelHeading title={form ? (form.id ? '编辑接口' : '添加模型接口') : '模型接口'}
      detail={!form && source === 'live' ? profiles.length + ' 个已配置接口' : undefined}
      actions={!form && <Button type="button" onClick={() => edit()} disabled={source !== 'live' || pending || loading} ref={originRef}>
        <Plus className="size-4" aria-hidden="true" />添加接口
      </Button>} />
    {savedNotice && <div className="tooling-confirmation"><Notice tone="success">{savedNotice}</Notice></div>}
    {!form && (loading && !profiles.length ? <Notice tone="loading">正在读取接口…</Notice>
      : source !== 'live' ? <Notice tone="error">接口列表暂不可读。 <Button ref={retryRef} size="sm" variant="ghost" onClick={reload}>重试</Button></Notice>
      : !profiles.length ? <EmptyState icon={Radio} title="还没有模型接口"
        description="添加接口后，即可选择默认模型。" className="py-8" />
      : <ul className="provider-list" aria-label="已保存的模型接口">{profiles.map(profile =>
        <li key={profile.id} className="provider-row">
          <span className="provider-glyph" aria-hidden="true"><Radio className="size-4" /></span>
          <div className="min-w-0">
            <p className="[overflow-wrap:anywhere] text-sm font-semibold">{profile.label}</p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted">
              <span className="[overflow-wrap:anywhere]">{profile.model || '未选默认模型'}</span>
              <span className="min-w-0 truncate" title={profile.baseUrl}>{providerHost(profile.baseUrl)}</span>
            </p>
          </div>
          <div className="provider-badges">
            <span>{profile.protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic'}</span>
            {profile.hasKey && <span title={profile.keyUnavailable ? "请通过原桌面账户打开，或恢复系统密钥保护" : "密钥已保存，不代表连接已验证"}><KeyRound className="size-3" aria-hidden="true" />{profile.keyUnavailable ? "密钥不可用" : "已存密钥"}</span>}
          </div>
          <div className="provider-row-actions">
            {typeof profile.enabled === 'boolean'
              ? <Toggle checked={profile.enabled} disabled={pending || loading} className="mr-2"
                  label={(profile.enabled ? '停用接口 ' : '启用接口 ') + profile.label}
                  onChange={next => void toggleProvider(profile.id, next)} />
              : <span className="text-xs text-muted">启用状态未知</span>}
            <Button ref={returnTarget?.id === profile.id ? rowRef : undefined} type="button" variant="secondary" size="sm"
              disabled={pending} aria-label={`编辑 ${profile.label}`} onClick={() => edit(profile)}>编辑</Button>
            <Button type="button" variant="ghost" size="sm" disabled={pending} aria-label={`移除 ${profile.label}`} onClick={() => { setError(''); setSavedNotice(''); setDeleting(profile); }}>移除</Button>
          </div>
        </li>)}</ul>)}
    {form && <form onSubmit={save} aria-label={form.id ? '编辑模型接口' : '添加模型接口'} aria-busy={pending} className="provider-editor">
      {!form.id && <div className="provider-preset-row">
        <label className={label}><span>服务商预设</span>
          <RoundedSelect className={field} value={presetLabel} disabled={pending} onChange={event => {
            const next = event.target.value;
            setPresetLabel(next);
            const preset = providerPresets.find(item => item.label === next);
            if (!preset) return;
            setKeyCleared(Boolean(form.apiKey));
            setForm(settingsForPreset(preset));
            setLevels(''); setDirectory(undefined); setChecked(undefined); setError('');
          }}>
            <option value="">手动配置</option>
            {providerPresets.map(preset => <option key={preset.label} value={preset.label}>{preset.label}</option>)}
          </RoundedSelect>
        </label>
        {selectedPreset && <a href={selectedPreset.docs} target="_blank" rel="noopener noreferrer" className="provider-docs">
          官方文档 <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>}
      </div>}
      <fieldset disabled={pending} className="provider-form-section">
        <legend>连接信息</legend>
        <label className={label}><span>显示名称</span><input ref={nameRef} className={field} value={form.label} required maxLength={60}
          placeholder="自定义名称" onChange={(event) => patch({ label: event.target.value })} /></label>
        <label className={label}><span>接口协议</span><RoundedSelect className={field} value={form.protocol} onChange={(event) =>
          patch({ protocol: event.target.value as ModelProviderSettings['protocol'], reasoning: undefined })}>
          <option value="openai">{protocols.openai}</option><option value="anthropic">{protocols.anthropic}</option>
        </RoundedSelect></label>
        <label className={label}><span>服务地址（Base URL）</span><input className={field} type="url" value={form.baseUrl} required
          placeholder="填写服务商控制台提供的 Base URL" onChange={(event) => patch({ baseUrl: event.target.value })} /></label>
        <label className={label}><span>API 密钥</span>
          <input className={field} autoComplete="off" spellCheck={false} value={form.apiKey ?? ''} type="password"
            placeholder={hasSavedKey ? '已保存，留空沿用' : '填写服务商密钥'}
            onChange={(event) => patch({ apiKey: event.target.value || undefined })} /></label>
      </fieldset>
      {keyCleared ? <p role="status" className="provider-hint">接口已更改，已清空刚才输入的密钥。请核对地址后再填写。</p>
        : original?.hasKey && !sameService && !form.apiKey && <p className="provider-hint">服务地址或协议已更改，请为新接口填写密钥。</p>}
      {original?.keyUnavailable && sameService && <p className="provider-hint">密钥暂不可用。请通过原桌面账户打开，或恢复系统密钥保护后重新录入。</p>}
      {selectedPreset && !selectedPreset.baseUrl && <p className="provider-hint">请从服务商控制台复制当前工作空间和地域的地址。</p>}
      <fieldset disabled={pending} className="provider-form-section provider-model-section">
        <legend>默认模型</legend>
        <div className="provider-model-row">
          <label className={label}><span>模型 ID</span><input className={field} value={form.model ?? ''} required
            placeholder="填入模型 ID，或读取模型目录" onChange={(event) => patch({ model: event.target.value || undefined })} /></label>
          <Button type="button" variant="secondary" disabled={pending || !form.label.trim() || !form.baseUrl.trim()}
            onClick={() => void action('read')}>{actionType === 'read' ? '正在读取…' : '读取模型'}</Button>
        </div>
        {directory?.models.length ? <label className={label}><span>发现 {directory.models.length} 个模型</span>
          <RoundedSelect className={field} value={directory.models.some((entry) => entry.id === form.model) ? form.model : ''}
            onChange={(event) => patch({ model: event.target.value || undefined })}>
            <option value="">从模型目录选择</option>
            {directory.models.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </RoundedSelect></label> : directory ? <p className="provider-hint">接口未列出模型，可直接填写 ID。</p> : null}
      </fieldset>
      <details className="provider-advanced">
        <summary className="cursor-pointer font-medium">高级参数<ChevronRight aria-hidden="true" className="size-4" /></summary>
        <fieldset disabled={pending} className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className={label}><span>单次时限（秒）</span><input className={field} type="number" min={30} max={900}
            value={form.timeoutSeconds ?? ''} placeholder="按任务类型自动" onChange={(event) =>
              patch({ timeoutSeconds: event.target.value ? event.target.valueAsNumber : undefined })} />
            <span className="provider-hint">留空：普通调用 240 秒，会议讨论和 PM 拆解 900 秒。填写后按所设时限；服务商网关可能更早断开。</span>
          </label>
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
            <input className={field} value={levels} placeholder="例如 low, high, max" onChange={(event) => { setLevels(event.target.value); setChecked(undefined); setError(''); }} />
          </label>}
        </fieldset>
      </details>
      {checked && <div className="tooling-confirmation"><Notice tone="success">已收到 {checked.model} 的回复 · {(checked.timeMs / 1000).toFixed(1)} 秒
        {checked.requestId && <p className="[overflow-wrap:anywhere]">请求 ID {checked.requestId}</p>}</Notice></div>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="provider-footer">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <Button type="button" variant="secondary" disabled={pending || !form.model?.trim() || !form.label.trim() || !form.baseUrl.trim()}
            aria-describedby={testHint} onClick={() => void action('check')}>{actionType === 'check' ? '等待接口回复…' : '测试连接'}</Button>
          <span id={testHint} className="text-[11px] text-muted">发送短请求，可能计费</span>
        </div>
        <div className="provider-footer-actions">
          <Button type="button" variant="ghost" disabled={pending} onClick={closeEditor}>取消</Button>
          <Button type="submit" disabled={pending}>{actionType === 'save' ? '正在保存…' : '保存接口'}</Button>
        </div>
      </div>
    </form>}
    {!form && !deleting && error && <Notice tone="error">{error}</Notice>}
    <ConfirmDialog open={Boolean(deleting)} action="移除接口" busy={pending} title="移除模型接口"
      onCancel={() => { setDeleting(undefined); setError(''); }} onConfirm={() => void action('delete', deleting?.id)}>
      {deleting && <>确认移除 <strong>{deleting.label}</strong>（{providerHost(deleting.baseUrl)}）吗？</>}
      历史记录仍可读取，后续调用需改用其他接口。
      {deleting && error && <span role="alert" className="mt-2 block text-danger">{error}</span>}
    </ConfirmDialog>
  </Card>;
}
