import { ChevronDown, GitFork } from 'lucide-react';
import type { DispatchPreview } from '../../types/workflow';

interface QueueProps {
  preview: DispatchPreview;
  tasks: { id: string; title: string }[];
  draft?: boolean;
  onNode: (id: string) => void;
}

/** Only the ready frontier is shown. Dependency layers stay in TaskPlan. */
export function DispatchQueue({ preview, tasks, draft, onNode }: QueueProps) {
  const { eligible, occupied, waiting, limit } = preview;
  const names = new Map(tasks.map(task => [task.id, task.title]));
  const title = draft ? '首批派发预览' : '调度队列';
  if (!eligible.length && !occupied.length && !waiting.length) return null;

  function taskLink(id: string) {
    const name = names.get(id) ?? id;
    return <button key={id} type="button" title={name} aria-label={'查看任务 · ' + name}
      className="max-w-full truncate rounded-md border border-line bg-surface px-2 py-1 text-left font-medium text-accent hover:border-accent focus-visible:outline-accent"
      onClick={() => onNode(id)}>{name}</button>;
  }

  return <section aria-label={title} className="min-w-0 rounded-xl border border-line bg-surface text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
        <GitFork aria-hidden="true" className="size-4 text-accent" />{title}
      </h3>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted tabular-nums">
        <span>{draft ? '并行上限 ' + limit : '占用 ' + occupied.length + ' / ' + limit}</span>
        <span className="font-medium text-accent">可派发 {eligible.length}</span>
        <span>排队 {waiting.length}</span>
      </div>
    </div>
    <div className="space-y-2 border-t border-line px-3.5 py-2.5">
      {([['已占用', occupied], ['可派发', eligible]] as const).map(([label, ids]) => ids.length > 0 &&
        <div key={label} className="flex min-w-0 items-start gap-2">
          <span className="shrink-0 py-1 text-muted">{label}</span>
          <div className="flex min-w-0 flex-wrap gap-1.5">{ids.map(taskLink)}</div>
        </div>)}
      {waiting.length > 0 && <details className="group rounded-lg bg-subtle">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-2 font-medium">
          <ChevronDown aria-hidden="true" className="size-3.5 -rotate-90 text-muted group-open:rotate-0" />
          查看排队原因 · {waiting.length} 项
        </summary>
        <ul className="workspace-scroll max-h-56 divide-y divide-line overflow-y-auto px-2.5 pb-1.5">
          {waiting.map(item => <li key={item.id} data-dispatch-wait={item.reason}
            className="flex min-w-0 flex-wrap items-center gap-1.5 py-2">
            {taskLink(item.id)}
            {item.reason === 'write' ? <>
              <span className="text-muted [overflow-wrap:anywhere]">写入范围重叠 · {item.scope || '全项目'} · 需错开</span>
              {taskLink(item.blocker)}
            </> : <span className="text-muted">{item.reason === 'capacity'
              ? '并行名额已分配，等待空位' : '等待当前执行结束，再进入下一批'}</span>}
          </li>)}
        </ul>
      </details>}
      <p className="text-muted leading-5">{draft
        ? '按当前草案、并行上限和写入范围预估。通过检查并确认后才会启动。'
        : '仅显示占用名额或已满足依赖的任务。准备工作区也占用名额，等待人工审批不占用。'}</p>
    </div>
  </section>;
}
