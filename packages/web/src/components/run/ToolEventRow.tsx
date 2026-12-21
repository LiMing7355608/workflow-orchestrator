import { ChevronRight, Copy } from 'lucide-react';
import { useState } from 'react';
import type { ToolRecord } from '../../lib/tool-evidence';
import { Button } from '../ui/Button';
import { publicToolRecord } from './event-display';

function CopyRecord({ text }: { text: string }) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle');
  async function copy() {
    setStatus('copying');
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('error');
    }
  }
  return <div className="flex flex-wrap items-center gap-1.5">
    <Button data-tool-copy variant="secondary" size="sm" className="h-7 px-2" disabled={status === 'copying'}
      title="仅复制已公开的工具记录" onClick={copy}>
      <Copy aria-hidden="true" className="size-3.5" />复制记录
    </Button>
    <span className="text-[11px] text-muted" role="status">
      {status === 'copied' ? '已复制' : status === 'error' ? '无法复制，请手动选择文本。' : ''}
    </span>
  </div>;
}

/** Shared by the event stream, node timeline, conversations and durable call receipts. */
export function ToolEventRow({ event, bordered = false, disclosure }: { event: ToolRecord; bordered?: boolean; disclosure?:{open:boolean;toggle:()=>void} }) {
  const { phase, label, evidence, fields, clock, stamp, iso, copy, hint } = publicToolRecord(event);
  return <details data-tool-event={phase} open={disclosure?.open}
    className={'group/tool min-w-0 rounded-lg text-xs text-ink [overflow-wrap:anywhere] ' +
      (bordered ? 'border border-line bg-subtle/25 open:bg-surface' : '')}>
    <summary onClick={disclosure ? e=>{e.preventDefault();disclosure.toggle();}:undefined} className={'flex cursor-pointer list-none items-center gap-1.5 rounded-lg py-1.5 hover:bg-subtle/60 ' +
        (bordered ? 'px-2.5' : 'px-1')}>
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted group-open/tool:rotate-90" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={phase === 'tool_failed' ? 'font-medium text-danger' : 'text-ink'}>{label}</span>
        {hint && (evidence?.command
          ? <code className="rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent">{hint}</code>
          : <span className="text-muted">{hint}</span>)}
        <time dateTime={iso} title={stamp} className="ml-auto text-[11px] tabular-nums text-muted">{clock}</time>
      </span>
    </summary>
    <div data-tool-detail className="space-y-2 border-t border-line px-2.5 py-2">
      <dl className="flex flex-wrap gap-x-5 gap-y-1.5 leading-relaxed tabular-nums">
        {fields.map(field => <div key={field.label} className="flex min-w-0 flex-wrap gap-x-2">
          <dt className="text-muted">{field.label}</dt>
          <dd className={field.label === '指令前缀' ? 'font-mono' : ''}>{field.value}</dd>
        </div>)}
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-muted">本地时间</dt>
          <dd><time dateTime={iso}>{stamp}</time></dd>
        </div>
      </dl>
      {!evidence && <p data-tool-missing>客户端未上报明细，或旧记录没有保留可公开的操作信息。</p>}
      {evidence?.operation === 'shell' && !evidence.command && <p>这次调用没有可公开的指令前缀。</p>}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="text-[11px] leading-relaxed text-muted">
          {evidence?.source === 'dsh-acp' ? '只展示可公开的指令、选项和输出摘要。' : evidence?.command ? '只显示指令前缀，不含参数或原始输出。' : '不展示原始参数或输出。'}
          模型的内部推理不可见。
        </p>
        {(copy || disclosure) && <CopyRecord key={copy??label} text={copy??[label,stamp].join(" · ")} />}
      </div>
    </div>
  </details>;
}
