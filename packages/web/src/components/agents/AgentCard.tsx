import { isApple } from '../../lib/platform';
import { Check, ChevronDown, CircleCheck, CircleDashed, CircleMinus, Copy, FlaskConical, LoaderCircle, Minus } from 'lucide-react';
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
import { Toggle } from '../ui/Toggle';
import { AgentAvatar } from './AgentIdentity';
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
  const [checkSucceeded, setCheckSucceeded] = useState(false);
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
    setCheckError(''); setCheckSucceeded(false);
    try { await onCheck(profile.id); setCheckSucceeded(true); }
    catch (error) { setCheckError((error as Error).message); }
    finally { setChecking(false); }
  }

  const version = profile.version ? (/^v/i.test(profile.version) ? profile.version : 'v' + profile.version)
    : profile.availability !== 'missing' && profile.transport !== 'http-model' ? '版本待识别' : undefined;
  const statusLabel = profile.availability === 'ready' ? '已验证' : profile.availability === 'installed' ? '待验证' : '未安装';
  const StatusIcon = profile.availability === 'ready' ? CircleCheck : profile.availability === 'installed' ? CircleDashed : CircleMinus;
  return (
    <li className="directory-row" data-client={profile.id} data-enabled={profile.enabled}>
      <div className="directory-identity">
        <AgentAvatar agentId={profile.id} src={profile.logo} label={profile.label} />
        <div><h3>{profile.label}</h3>
          <p>{profile.vendor}{protocol && <span className="directory-inline-protocol"><span aria-hidden="true"> · </span>{protocol}</span>}
            {version && <><span aria-hidden="true"> · </span><span className="directory-version">{version}</span></>}</p></div>
      </div>
      <div className="directory-connection"><strong>{protocol}</strong><span title={session.description}>{session.label}</span></div>
      <span className="directory-verification" data-verification={profile.availability} title={availability.description}>
        <StatusIcon size={13} aria-hidden="true"/>{statusLabel}
      </span>
      {canTest && profile.id === 'dsh-acp' && <DeepSeekModelSync key={String(profile.version) + ':' + profile.enabled} enabled={profile.enabled}/>}
      <div className="agent-client-footer directory-test">
        {canTest && <Button type="button" size="sm" variant="ghost" disabled={checking || Boolean(outdated)}
          title={outdated ? '当前版本不支持 ACP' : '发送一条短请求验证模型回复，可能计费'}
          aria-label={(checking ? '测试中…' : '测试调用') + ' · ' + profile.label} onClick={() => void testConnection()}>
          {checking ? <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true"/> : <FlaskConical className="size-3.5" aria-hidden="true"/>}
          {checking ? '测试中…' : '测试调用'}
        </Button>}
      </div>
      <div className="directory-schedule"><span aria-hidden="true">调度</span>
        <Toggle checked={profile.enabled} disabled={toggleDisabled} onChange={next => onToggle(profile.id, next)}
          label={(profile.enabled ? '停用 ' : '启用 ') + profile.label}/>
      </div>
      <details className="directory-details">
        <summary aria-label={'命令、能力与权限 · ' + profile.label} title="命令、能力与权限">
          <span className="directory-details-label">详情</span><ChevronDown size={15} aria-hidden="true"/>
        </summary>
        <div className="directory-inspector">
          <div className="directory-inspector-title"><strong>客户端详情</strong>
            <span title={session.description}>{session.label}<span aria-hidden="true"> · </span>{formatTimeout(profile.timeoutMs)}</span></div>
          <p className="directory-group-label">启动命令</p>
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

          <p className="directory-group-label">能力</p>
          <div className="flex flex-wrap gap-1.5 px-4">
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
        </div>
      </details>
      {outdated && <p className="directory-feedback" role="note">当前版本不支持 ACP，请将 agy 升级至 1.5.0 或更高版本。</p>}
      {canTest && checkSucceeded && profile.availability === 'ready' && <p role="status" className="directory-feedback" data-receipt="verified">测试通过，客户端已返回模型回复。</p>}
      {checkError && <p role="alert" className="directory-feedback">{checkError}</p>}
    </li>
  );
}
