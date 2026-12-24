import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { fetchAgentModels } from '../../lib/api';
import type { ModelDirectory } from '../../types/agent';
import { Button } from '../ui/Button';

// This action discovers the ACP session configuration only. It must never issue
// a prompt, persist "verified", or hide a failed refresh behind an old result.
export function DeepSeekModelSync({ enabled }: { enabled: boolean }) {
  const [pending, setPending] = useState(false);
  const [directory, setDirectory] = useState<ModelDirectory>();
  const [error, setError] = useState('');
  async function sync() {
    setPending(true); setError(''); setDirectory(undefined);
    try { setDirectory(await fetchAgentModels('dsh-acp', true)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法同步本机模型目录。'); }
    finally { setPending(false); }
  }
  const current = directory?.models.find(row => row.id === directory.defaultModel);
  const levels = current?.reasoning?.levels.map(level => level.label || level.id).join('、');
  return <div className="basis-full space-y-1.5 border-t border-line pt-2">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="ghost" type="button" disabled={pending || !enabled}
        aria-label="同步本机模型 · DeepSeek Harness" onClick={() => void sync()}>
        <RefreshCw className={'size-3.5' + (pending ? ' animate-spin motion-reduce:animate-none' : '')} aria-hidden="true"/>
        {pending ? '同步中…' : '同步本机模型'}</Button>
      <span className="text-[11px] text-muted">{enabled ? '只读模型和档位，不发送提示词' : '启用客户端后可同步目录'}</span>
    </div>
    {error && <p role="alert" className="break-words text-[11px] text-danger">{error}</p>}
    {directory && <div role="status" className="break-words text-[11px] text-muted">
      {directory.models.length ? <>
        <p>已同步 {directory.models.length} 个模型{current ? ' · 默认：' + current.name : ''}。</p>
        {current && <p>{levels ? '默认模型可用档位：' + levels : '客户端未公布默认模型的可选档位。'}</p>}
        <details><summary className="cursor-pointer">查看本机模型 ID</summary>
          <ul className="max-h-32 overflow-y-auto">{directory.models.map(row => <li key={row.id}><code className="break-all">{row.id}</code></li>)}</ul>
        </details>
      </> : <p>已连接客户端，但未返回可选模型。请检查本机 DSH 的模型配置后重试。</p>}
    </div>}
  </div>;
}
