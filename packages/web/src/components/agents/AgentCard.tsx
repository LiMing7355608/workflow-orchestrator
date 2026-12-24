import { isApple } from '../../lib/platform';
import { Check, ChevronRight, Copy, FlaskConical, Minus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatCommand } from '../../data/agents';
import {
  availabilityMeta,
  capabilityMeta,
  capabilityOrder,
  parserLabels,
  permissionMeta,
  permissionOrder,
  sessionDeriveMeta,
} from '../../lib/agent-meta';
import { cn } from '../../lib/cn';
import { formatDateTime } from '../../lib/format';
import type { AgentProfile } from '../../types/agent';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Toggle } from '../ui/Toggle';
import { AgentAvatar, agentTone } from './AgentIdentity';
import { AgentMood } from './AgentMood';
import { DeepSeekModelSync } from './DeepSeekModelSync';

interface AgentCardProps {
  profile: AgentProfile;
  onToggle: (id: string, enabled: boolean) => void;
  toggleDisabled?: boolean;
  onCheck?: (id: string) => Promise<void>;
}

function formatTimeout(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `超时 ${seconds} 秒`;
  return `超时 ${Math.floor(seconds / 60)} 分钟` + (seconds % 60 ? ` ${seconds % 60} 秒` : '');
}

export function AgentCard({ profile, onToggle, toggleDisabled, onCheck }: AgentCardProps) {
  const [copyState, setCopyState] = useState<'copied' | 'manual'>();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const availability = availabilityMeta[profile.availability];
  const session = sessionDeriveMeta[profile.session.derive];
  const command = formatCommand(profile);
  const canTest = onCheck && profile.availability !== 'missing' && profile.transport !== 'http-model';
  const protocol = profile.transport === 'acp' ? 'ACP' : profile.transport === 'pi-rpc' ? 'RPC' : profile.transport === 'codex-app-server' ? 'App Server'
    : profile.transport === 'dsh-sdk' || profile.transport === 'claude-sdk' ? 'SDK'
    : profile.id === 'gemini' && profile.launch.parser === 'claude-stream-json' ? 'Gemini 流式 JSON' : parserLabels[profile.launch.parser];
  const agyVersion = profile.id === 'antigravity-acp' && profile.version?.match(/^v?(\d+)\.(\d+)\./);
  const outdated = agyVersion && (Number(agyVersion[1]) === 0 || (Number(agyVersion[1]) === 1 && Number(agyVersion[2]) < 5));

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command);
      setCopyState('copied');
    } catch {
      setCopyState('manual');
    }
  }

  async function testConnection() {
    if (!onCheck) return;
    setChecking(true);
    setCheckError('');
    try { await onCheck(profile.id); }
    catch (error) { setCheckError((error as Error).message); }
    finally { setChecking(false); }
  }

  return (
    <Card
      className="agent-client-card flex flex-col"
      data-client={profile.id} data-enabled={profile.enabled} data-agent-tone={agentTone(profile.id)}
    >
      <div className="agent-client-head flex items-center gap-3 px-4 py-3">
        <AgentAvatar agentId={profile.id} src={profile.logo} label={profile.label} />

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h3 title={profile.label} className="truncate text-sm font-semibold text-ink">
              {profile.label}
            </h3>
            <Badge className="shrink-0" tone={profile.enabled ? availability.tone : 'neutral'} title={availability.description}>
              {profile.enabled ? profile.availability === 'ready' ? '已验证' : availability.label : '已停用'}
            </Badge>
          </div>
          <p className="mt-1 truncate text-[11px] text-muted" title={[profile.vendor, protocol, profile.version].filter(Boolean).join(' · ')}>
            {profile.vendor}
            <span aria-hidden="true"> · </span>
            {protocol}
            {profile.version ? ` · ${/^v/i.test(profile.version) ? profile.version : 'v' + profile.version}`
              : profile.availability !== 'missing' && profile.transport !== 'http-model' ? ' · 版本待识别' : ''}
          </p>
        </div>

        <Toggle
          className="agent-client-switch"
          checked={profile.enabled}
          disabled={toggleDisabled}
          onChange={(next) => onToggle(profile.id, next)}
          label={`${profile.enabled ? '停用' : '启用'} ${profile.label}`}
        />
      </div>

      {outdated && <p className="px-4 pb-2 text-xs text-muted">当前版本不支持 ACP，请将 agy 升级至 1.5.0 或更高版本。</p>}
      <details className="tooling-client-details">
        <summary aria-label={'命令、能力与权限 · ' + profile.label}>
          命令、能力与权限<ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </summary>
      <div className="px-4">
        <div className="relative rounded-lg border border-line bg-subtle/60 py-2 pl-2.5 pr-10">
          <code className="block overflow-x-auto whitespace-pre font-mono text-[11px] leading-5 text-muted">
            {command}
          </code>
          <button
            type="button"
            onClick={copyCommand}
            aria-label={'复制命令 · ' + profile.label}
            title="复制命令"
            className="absolute right-1 top-1 grid size-7 place-items-center rounded-md border border-transparent text-passive transition-colors hover:border-line hover:bg-surface hover:text-ink"
          >
            {copyState === 'copied' ? (
              <Check className="h-3.5 w-3.5 text-success" strokeWidth={2} />
            ) : (
              <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />
            )}
          </button>
        </div>
        {copyState && <p role="status" className="mt-1 text-[11px] text-muted">
          {copyState === 'copied' ? '命令已复制' : '复制失败，请选中上方命令手动复制。'}
        </p>}
      </div>

      <div className="flex flex-wrap gap-1.5 px-4 pt-3">
        {capabilityOrder.map((key) => {
          const supported = profile.capabilities[key];
          const meta = capabilityMeta[key];

          return (
            <Badge
              key={key}
              tone={supported ? 'blue' : 'neutral'}
              title={(supported ? '支持：' : '不支持：') + meta.description}
            >
              {supported ? <Check className="size-3" aria-hidden="true" /> : <Minus className="size-3" aria-hidden="true" />}
              {meta.label}<span className="sr-only">{supported ? '，支持' : '，不支持'}</span>
            </Badge>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4 pt-2.5">
        <span className="shrink-0 text-[10px] text-passive">权限</span>
        <div className="flex flex-wrap items-center gap-1">
          {permissionOrder.map((policy) => {
            const args = profile.permissionArgs[policy];
            const meta = permissionMeta[policy];
            const mapped = args.length > 0;

            return (
              <Badge
                key={policy}
                tone={mapped ? meta.tone : 'neutral'}
                title={
                  mapped
                    ? `${policy} → ${args.join(' ')}`
                    : `${meta.description}（该平台没有对应开关）`
                }
                className={cn(
                  'px-1.5 py-0 text-[10px] leading-4',
                  mapped ? undefined : 'border-dashed bg-transparent',
                )}
              >
                {meta.short}{!mapped && <><Minus className="size-3" aria-hidden="true" /><span className="sr-only">，无对应开关</span></>}
              </Badge>
            );
          })}
        </div>
        {profile.windowsShim === 'bypass' && !isApple ? (
          <span
            className="ml-auto shrink-0 text-[10px] text-passive"
            title="Windows 上 npm 装成 .cmd shim，命令行超长时会绕过 shim 直启 Node 入口"
          >
            .cmd 直启
          </span>
        ) : null}
      </div>

      {profile.configFiles?.length ? (
        <p className="px-4 pt-2 text-[10px] text-passive">
          侧信道配置
          <span aria-hidden="true"> · </span>
          <code className="font-mono">
            {profile.configFiles.map((file) => file.envVar).join(' / ')}
          </code>
        </p>
      ) : null}

      {profile.note ? (
        <p className="px-4 pt-2.5 text-[11px] leading-5 text-muted">
          {profile.note}
        </p>
      ) : null}

      {profile.source && <p className="px-4 pt-2 text-[11px] text-muted">来源：{profile.source}</p>}
      {profile.verifiedAt && <p className="px-4 pt-2 text-[11px] text-muted">
        最近验证 <time dateTime={profile.verifiedAt}>{formatDateTime(profile.verifiedAt)}</time>
      </p>}
      </details>

      <div className="agent-client-footer mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
        <span className="text-[11px] text-muted" title={session.description}>
          {session.label}<span aria-hidden="true"> · </span>{formatTimeout(profile.timeoutMs)}
        </span>
        {canTest ? (
          <Button type="button" size="sm" variant="secondary" disabled={checking || Boolean(outdated)}
            aria-label={(checking ? '测试中…' : '测试调用') + ' · ' + profile.label} onClick={() => void testConnection()}>
            {checking ? <AgentMood state="running" /> : <FlaskConical className="size-3.5" aria-hidden="true" />}
            {checking ? '测试中…' : '测试调用'}
          </Button>
        ) : profile.availability === 'missing' && !profile.enabled ? (
          <span className="text-[11px] text-muted">{availability.label}</span>
        ) : null}
        {checkError && <p role="alert" className="basis-full break-words text-[11px] text-danger">{checkError}</p>}
        {canTest && profile.id === 'dsh-acp' && <DeepSeekModelSync key={String(profile.version) + ':' + profile.enabled} enabled={profile.enabled} />}
      </div>
    </Card>
  );
}
