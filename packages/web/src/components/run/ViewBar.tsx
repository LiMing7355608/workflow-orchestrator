import { Activity, GitFork, ListTree, MessageSquare, PanelRightOpen, PanelsTopLeft, ScrollText } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { nodeTypeMeta } from '../../lib/workflow-meta';
import { availableViews, nextView, runViews, type RunView } from './run-navigation';
export type { RunView } from './run-navigation';

const meta = {
  graph: { label: '编排图', Icon: GitFork },
  plan: { label: '任务拆解', Icon: ListTree },
  board: { label: '四泳道', Icon: PanelsTopLeft },
  events: { label: '事件流', Icon: ScrollText },
  monitor: { label: 'Agent 监控', Icon: Activity },
};

interface ViewBarProps {
  unread?: number;
  supervisorControl?: ReactNode;
  value: RunView;
  onChange: (value: RunView) => void;
  nodeCount: number;
  eventCount: number;
  planning?: boolean;
  draft?: boolean;
  onOpenDialogue: () => void;
  onOpenContext: () => void;
  contextOpen: boolean;
}

export function ViewBar({ unread=0, supervisorControl, value, onChange, nodeCount, eventCount, onOpenDialogue, onOpenContext, contextOpen, planning = false, draft = false }: ViewBarProps) {
  const buttons = useRef<Partial<Record<RunView, HTMLButtonElement | null>>>({});
  const [focused, setFocused] = useState<RunView | null>(null);
  const allowed = availableViews(planning, draft);
  return <div className="run-view-bar">
    <div className="run-view-tabs" role="tablist" aria-label="运行视图"
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}>
      {runViews.map(view => {
        const { Icon, label } = meta[view];
        return <button key={view} type="button" role="tab" id={'run-tab-' + view} aria-controls={'run-panel-' + view}
          aria-selected={view === value} disabled={!allowed.includes(view)} tabIndex={view === (focused && allowed.includes(focused) ? focused : value) ? 0 : -1}
          onFocus={() => setFocused(view)}
          ref={button => { buttons.current[view] = button; }} onClick={() => onChange(view)}
          onKeyDown={event => {
            const target = nextView(allowed, view, event.key);
            if (target) {
              event.preventDefault();
              const button = buttons.current[target];
              if (!button) return;
              // Scroll only the tab strip; leave the canvas and document at their current offsets.
              button.focus({ preventScroll: true });
              const strip = event.currentTarget.parentElement;
              if (!strip) return;
              const bounds = strip.getBoundingClientRect();
              const tab = button.getBoundingClientRect();
              if (tab.left < bounds.left) strip.scrollLeft += tab.left - bounds.left;
              else if (tab.right > bounds.right) strip.scrollLeft += tab.right - bounds.right;
            }
          }}>
          <Icon aria-hidden="true" size={15} strokeWidth={1.7} />{label}
        </button>;
      })}
    </div>
    <div className="run-view-meta">
      <span className="tabular-nums"><span className="sr-only">{nodeCount} 个节点 · </span>{eventCount} 条事件</span>
      {value === 'graph' && <div className="run-view-legend" aria-label="节点类型">
        {Object.entries(nodeTypeMeta).map(([key, item]) => <span key={key}>
          <i aria-hidden="true" className={cn('size-1.5 rounded-full', item.dot)} />{item.label}
        </span>)}
      </div>}
    </div>
    <div className="run-view-actions" role="group" aria-label="运行操作">
      {supervisorControl}
      <button type="button" className="run-view-dialogue" aria-label="PM 对话" title={unread>0?'PM 对话 · '+unread+' 条新回执':'PM 对话'} aria-describedby={unread>0?'pm-unread-receipts':undefined} aria-haspopup="dialog" onClick={onOpenDialogue}>
        <MessageSquare aria-hidden="true" size={15} strokeWidth={1.7} /><span>PM 对话</span>
        {unread>0 && <b className="pm-unread" id="pm-unread-receipts" role="status" aria-label={unread+' 条新回执'} title={unread+' 条新回执'}>{unread>99?'99+':unread}</b>}
      </button>
      <button type="button" className="run-view-context" aria-label="运行概览" title="运行概览"
        aria-haspopup="dialog" aria-expanded={contextOpen} aria-controls="run-context-panel" onClick={onOpenContext}>
        <PanelRightOpen aria-hidden="true" size={16} strokeWidth={1.7} /><span>运行概览</span>
      </button>
    </div>
  </div>;
}
