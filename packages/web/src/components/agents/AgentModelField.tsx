import { ReasoningStrength } from './ReasoningBadge';
import { RoundedSelect } from '../ui/RoundedSelect';
import { Check, ChevronDown, CircleHelp, Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { fetchAgentModels } from '../../lib/api';
import { cn } from '../../lib/cn';
import type { AgentProfile, ModelDirectory } from '../../types/agent';

export function canSelectModel(agent?: AgentProfile): boolean {
  return Boolean(agent && (agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.transport === 'codex-app-server' ||
    agent.transport === 'claude-sdk' || agent.transport === 'http-model' ||
    (!agent.transport || agent.transport === 'cli') && agent.launch.modelArgs));
}

export function modelLabel(value: string) {
  if (!value.startsWith('[')) return value;
  try {
    const ids: unknown = JSON.parse(value);
    if (Array.isArray(ids) && typeof ids.at(-1) === 'string') return ids.at(-1) as string;
  } catch { /* The configured value may be a literal ID. */ }
  return value;
}

// A provider's display name may coincide with another model's identifier.
// Never silently send a manually entered ID to the first similarly named model.
export function typedModelId(raw: string, models: ModelDirectory['models'] = []) {
  const id = raw.trim();
  if (models.some(model => model.id === id)) return id;
  const byName = models.filter(model => model.name === id);
  return byName.length > 1 ? undefined : byName[0]?.id ?? id;
}

export function AgentModelField({ agent, value, onChange, disabled = false, label = '模型', workspaceRoot, reasoning,
  grantMode, onGrantReady, useClientDepth = false }: {
  useClientDepth?: boolean;
  /** Delegation never grants a moving default model or an unlisted effort level. */
  grantMode?: 'explicit' | 'directory';
  onGrantReady?: (ready: boolean) => void;
  agent?: AgentProfile;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
  workspaceRoot?: string;
  reasoning?: { value?: string; onChange: (value?: string) => void };
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const [open, setOpen] = useState(false);
  const expanded = open && !disabled && canSelectModel(agent);
  const [above, setAbove] = useState(false);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<{ directory: ModelDirectory; forModel: string; agentId: string; root?: string }>();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState('');
  const available = canSelectModel(agent);
  const discovers = Boolean(agent?.cliModelCatalog) ||
    agent?.transport === 'acp' || agent?.transport === 'pi-rpc' || agent?.transport === 'codex-app-server' || agent?.transport === 'claude-sdk' ||
    agent?.transport === 'http-model';
  const catalogRoot = agent?.cliModelCatalog === 'opencode' || agent?.id === 'dsh-acp' ? workspaceRoot?.trim() || undefined : undefined;
  const directory = catalog?.agentId === agent?.id && catalog?.root === catalogRoot ? catalog?.directory : undefined;
  const defaultModel = directory?.defaultModel ?? agent?.defaultModel;
  const defaultLabel = grantMode ? '选择明确的模型' : defaultModel ? '默认 · ' + modelLabel(defaultModel) : '客户端默认模型';
  const modelId = catalog?.forModel === value ? directory?.selectedModel ?? value : value;
  const selected = directory?.models.find((model) => model.id === modelId);
  const depths = ((grantMode && !value ? undefined : selected ?? directory?.models.find((model) => !value && model.id === defaultModel))?.reasoning?.levels ?? [])
    .filter(level => !grantMode || agent?.transport !== 'claude-sdk' || ['low', 'medium', 'high', 'xhigh', 'max'].includes(level.id));
  const selectedDepth = depths.find(({ id }) => id === reasoning?.value)?.id;
  const grantReady = Boolean(value && (!reasoning?.value || selectedDepth) &&
    (grantMode !== 'directory' || (!loading && !failure && catalog?.forModel === value &&
      directory?.models.some(entry => entry.id === value))));
  useEffect(() => { onGrantReady?.(grantReady); }, [onGrantReady, grantReady]);
  const filter = query.trim().toLocaleLowerCase();
  const typed = typedModelId(query, directory?.models);
  const matching = directory?.models.filter((model) =>
    [model.name, modelLabel(model.id), model.group].some((word) => word?.toLocaleLowerCase().includes(filter)),
  ) ?? [];

  useEffect(() => {
    generation.current += 1;
    setOpen(false);
    setCatalog(undefined);
    setFailure('');
    setLoading(false);
    return () => { generation.current += 1; };
  }, [agent?.id, catalogRoot]);

  // Query capabilities as soon as a stored or newly selected model becomes current.
  useEffect(() => {
    if (reasoning && agent && discovers) void refresh();
  }, [agent?.id, catalogRoot, value, Boolean(reasoning)]);

  useEffect(() => { if (disabled || !available) setOpen(false); }, [disabled, available]);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [expanded]);

  async function refresh(force = false) {
    if (!agent || !discovers) return;
    const request = ++generation.current;
    setLoading(true);
    setFailure('');
    try {
      const next = await fetchAgentModels(agent.id, force, catalogRoot,
        agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.cliModelCatalog === 'codebuddy' || agent.transport === 'claude-sdk' ? value : undefined);
      if (request === generation.current) setCatalog({ directory: next, forModel: value, agentId: agent.id, root: catalogRoot });
    } catch (error) {
      if (request === generation.current) setFailure((error as Error).message);
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  function choose(model: string) {
    if (!expanded || (grantMode === 'directory' && !directory?.models.some(entry => entry.id === model))) return;
    onChange(model);
    setOpen(false);
    trigger.current?.focus();
  }

  return <div ref={anchor} className="relative min-w-0 space-y-1.5" onBlur={(event) => {
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={(event) => {
    if (!expanded || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const search = event.currentTarget.querySelector('input');
    const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-model-option]'));
    const current = options.findIndex(option => option === event.target);
    if (!options.length || (event.target !== search && current < 0)) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? current + 1 : current < 0 ? options.length - 1 : current - 1;
    (options[next] ?? search)?.focus();
  }}>
    <span id={id + '-label'} className="block text-xs font-medium text-muted">{label}</span>
    <button ref={trigger} type="button" aria-labelledby={id + '-label ' + id + '-choice'} aria-expanded={expanded}
      aria-controls={expanded ? id + '-choices' : undefined} disabled={!available || disabled}
      className={cn('studio-control flex w-full min-w-0 items-center justify-between gap-2 text-left text-xs',
        expanded && 'border-accent/50 ring-2 ring-accent/10')}
      onClick={(event) => {
        setOpen(!open);
        if (open) return;
        const bounds = (anchor.current ?? event.currentTarget).getBoundingClientRect();
        setAbove(bounds.top > 230 && innerHeight - bounds.bottom < 300);
        setQuery('');
        void refresh();
      }}>
      <span id={id + '-choice'} className="truncate">{grantMode && !value ? defaultLabel : selected?.name ?? (value ? modelLabel(value) : defaultLabel)}</span>
      <ChevronDown className={cn('size-4 shrink-0 text-muted', expanded && 'rotate-180')} />
    </button>
    {(!available || !discovers) && <p className="text-[11px] text-muted">{available ? '可填写客户端支持的模型 ID。' : '模型由所选客户端配置。'}</p>}
    {expanded && <div id={id + '-choices'} className="studio-popover" role="group" aria-labelledby={id + '-label'} data-placement={above ? 'above' : 'below'}>
      <div className="flex gap-1.5">
        <input autoFocus aria-label={grantMode === 'directory' ? '搜索已列出的模型' : '搜索或填写模型 ID'}
          value={query} maxLength={512} placeholder={grantMode === 'directory' ? '搜索已列出的模型' : '搜索或填写模型 ID'}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (typed) choose(typed);
          }}
          className="studio-control studio-control-small w-full" />
        {discovers && <button type="button" aria-label="刷新模型列表" title="刷新模型列表" disabled={loading} onClick={() => void refresh(true)}
          className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-subtle hover:text-accent">
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin motion-reduce:animate-none')} />
        </button>}
      </div>
      {typed === undefined && <p role="status" className="px-2 pt-2 text-xs text-muted">有同名模型，请按 ID 选择。</p>}
      <div className="mt-1 max-h-48 overflow-auto overscroll-contain">
        {!filter && !grantMode && <button type="button" data-model-option onClick={() => choose('')} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs text-muted hover:bg-subtle">
          <CircleHelp className="size-3.5 shrink-0" /><span className="truncate">{defaultLabel}</span>{!value && <Check className="ml-auto size-3.5 text-accent" />}
        </button>}
        {matching.slice(0, 80).map((model) => <button key={model.id} type="button" data-model-option title={model.id} aria-pressed={model.id === value} onClick={() => choose(model.id)}
          className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-subtle', model.id === value && 'bg-accent-soft')}>
          <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-ink">{model.name}</span>
            {model.group && <span className="block truncate text-[10px] text-muted">{model.group}</span>}
            {model.name !== model.id && <span className="block text-[10px] text-muted [overflow-wrap:anywhere]">{model.id}</span>}
          </span>
          {model.reasoning?.levels.length ? <span className="shrink-0 text-[10px] text-muted">{model.reasoning.levels.length} 档</span> : null}
          {model.id === value && <Check className="size-3.5 shrink-0 text-accent" />}
        </button>)}
        {grantMode !== 'directory' && filter && typed === query.trim() && !matching.some((model) => model.id === query.trim()) && <button type="button" data-model-option onClick={() => choose(query.trim())}
          className="w-full rounded-md px-2 py-2 text-left text-xs text-accent [overflow-wrap:anywhere] hover:bg-accent-soft">使用 ID {query.trim()}</button>}
      </div>
      {(loading || directory || failure) && <p role="status" className="mt-1 flex items-center gap-1 border-t border-line px-2 pt-1.5 text-[10px] leading-4 text-muted">
        {loading ? <><Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />正在读取模型…</> :
          failure || directory?.message || (directory && directory.source + ' · ' + directory.models.length + ' 个 · ' +
            new Date(directory.checkedAt).toLocaleTimeString('zh-CN'))}
      </p>}
    </div>}
    {grantMode === 'directory' && !loading && !expanded && (failure || (value && !grantReady)) &&
      <p className="text-[11px] text-warning" role="status">{failure || '所选模型或档位不在当前目录，请重新选择。'}</p>}
    {reasoning && (depths.length > 0 ? <label className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-lg bg-subtle px-2.5 py-1.5">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted"><ReasoningStrength level={selectedDepth} />思考深度</span>
      <RoundedSelect aria-label={label + '思考深度'} className="studio-control studio-control-small max-w-full" disabled={disabled}
        value={selectedDepth ?? ''}
        onChange={(event) => reasoning.onChange(event.target.value || undefined)}>
        <option value="">{grantMode || useClientDepth ? '客户端默认' : '自动调度'}</option>
        {depths.map((option) => <option key={option.id} value={option.id}>{option.label} · {option.id}</option>)}
      </RoundedSelect>
    </label> : <p className="text-[11px] text-muted" role="status">
      {loading ? '正在读取模型档位…' : grantMode && !value ? '先选择模型，再选择客户端支持的档位。' : agent?.transport === 'http-model' ?
        '这个模型未发布档位。可在模型设置中填写服务商支持的参数。' : '当前客户端或模型未公布可选档位，沿用原配置。'}
    </p>)}
  </div>;
}
