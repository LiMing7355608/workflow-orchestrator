import { Clock3, Download, FileCheck2, Files, GitBranch } from 'lucide-react';
import { ReadableReply } from '../ui/ReadableReply';
import { nodeFileHref } from '../../lib/api';
import { formatClock, formatDateTime, formatFileSize } from '../../lib/format';
import type { SavedTaskFiles, TaskDeliverable, WorkflowNode } from '../../types/workflow';

export function nodeTimes(node: WorkflowNode) {
  return [
    { label: node.type === 'approval' ? '发起' : '开始', at: node.startedAt },
    { label: node.status === 'failed' ? '失败' : node.type === 'approval' ? '处理' : '结束', at: node.finishedAt },
    { label: '延期批准（复演未执行）', at: node.conditionalDeferredApprovedAt },
    { label: '停止', at: node.interruptedAt },
  ].filter((item): item is { label: string; at: string } => Boolean(item.at));
}

export function NodeTimes({ node, compact = false }: { node: WorkflowNode; compact?: boolean }) {
  const stamps = nodeTimes(node);
  if (stamps.length === 0) return null;
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted">
    <Clock3 aria-hidden="true" className="size-3 shrink-0" />
    {(compact ? stamps.slice(-1) : stamps).map(({ label, at }) =>
      <time key={label} className="tabular-nums" dateTime={at} title={formatDateTime(at) + ' · ' + formatClock(at)}>
        {label} {formatClock(at)}
      </time>,
    )}
  </div>;
}

interface TaskPlanInfo {
  id: string;
  description: string;
  files: string[];
  dependsOn: string[];
  deliverables?: TaskDeliverable[];
  acceptance?: string[];
  delivery?: SavedTaskFiles;
  recovery?: SavedTaskFiles;
}

export function TaskBreakdown({
  task, runId, dependencies, description = true, onSelectNode, directories,
}: {
  task: TaskPlanInfo;
  directories?: { task?: string; recovery?: string };
  runId: string;
  dependencies: ReadonlyMap<string, string>;
  description?: boolean;
  onSelectNode?: (id: string) => void;
}) {
  const delivery = task.delivery;
  const saved = new Map(delivery?.files.map((file) => [file.path, file]));
  const declared = task.deliverables ?? [];
  const inputs = task.dependsOn.filter((id) => dependencies.has(id));
  const additional = delivery?.files.filter((file) => !declared.some((item) => item.path === file.path)) ?? [];
  function fileLink(path: string, bytes: number) {
    return <a href={nodeFileHref(runId, task.id, path, delivery?.revision ?? '')} title={'下载 ' + path} className="inline-flex min-w-0 items-baseline gap-1.5 rounded text-accent hover:underline">
      <Download aria-hidden="true" className="size-3 shrink-0 self-center" />
      <span className="break-all font-mono">{path}</span><span className="shrink-0 text-[10px] text-muted">{formatFileSize(bytes)}</span>
    </a>;
  }

  return <div className="space-y-3 text-xs leading-5">
    {description && task.description && <ReadableReply text={task.description} previewAt={Infinity} />}
    {(declared.length > 0 || additional.length > 0 || delivery) && <div>
      <p className="mb-1 flex items-center gap-1.5 font-semibold text-ink"><Files className="size-3.5 text-accent" />
        {delivery ? '交付文件核对' : '计划交付'}
        {delivery && <span className="font-normal text-muted">已落盘 {delivery.fileCount} 个</span>}
      </p>
      {directories?.task && <p className="select-all break-all text-muted">保存目录：<code>{directories.task}</code></p>}
      <ul className="space-y-1">
        {declared.map((item) => {
          const file = saved.get(item.path);
          return <li key={item.path} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {file ? fileLink(file.path, file.bytes) : <code className="break-all text-ink">{item.path}</code>}
            {delivery && !file && item.kind !== 'remove' && <span className="shrink-0 rounded bg-subtle px-1.5 text-[10px] text-muted">未列入当前落盘清单</span>}
            {item.kind === 'remove' && <span className="shrink-0 text-muted">{delivery?.removed.includes(item.path) ? '已删除' : '计划删除'}</span>}
            {item.description && <span className="text-muted">{item.description}</span>}
          </li>;
        })}
        {additional.map((file) => <li key={file.path}>{fileLink(file.path, file.bytes)}</li>)}
      </ul>
      {delivery && delivery.fileCount > delivery.files.length && <p className="text-[11px] text-muted">其余文件可在交付目录或 ZIP 中查看。</p>}
    </div>}
    {Boolean(task.acceptance?.length) && <div>
      <p className="mb-1 flex items-center gap-1.5 font-semibold text-ink"><FileCheck2 className="size-3.5 text-emerald-700" />验收条件</p>
      <ul className="list-disc space-y-0.5 pl-5 text-muted">{task.acceptance?.map((item, index) => <li key={index}><ReadableReply text={item} previewAt={Infinity} /></li>)}</ul>
    </div>}
    {task.recovery && <div className="rounded-lg border border-warning/20 bg-warning-soft px-2.5 py-2">
      <p className="font-semibold text-warning">已保留 {task.recovery.fileCount} 个待验收文件</p>
      <p className="text-muted">{directories?.recovery ? <>恢复目录：<code className="select-all break-all">{directories.recovery}</code></> : "可在任务拆解页查看本次恢复目录。"}</p>
      <ul className="break-all font-mono text-ink">
        {task.recovery.files.map(({ path, bytes }) => <li key={path}>{path} · {formatFileSize(bytes)}</li>)}
      </ul>
    </div>}
    {inputs.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-muted">
      <GitBranch className="size-3.5 shrink-0" />依赖
      {inputs.map((id) => onSelectNode
        ? <button key={id} type="button" onClick={() => onSelectNode(id)} className="max-w-full truncate rounded border border-line px-1.5 hover:bg-subtle">{dependencies.get(id)}</button>
        : <span key={id} className="max-w-full truncate rounded border border-line px-1.5">{dependencies.get(id)}</span>,
      )}
    </div>}
    {task.files.length > 0 && <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted">
      改动范围 {task.files.map((file) => <code key={file} className="break-all">{file}</code>)}
    </div>}
  </div>;
}
