import type { SessionControlsView } from '../../types/operations';
import { Button } from '../ui/Button';

export function SessionControls({ surface, value, requesting, onStop, compact = false }: {
  surface: 'node' | 'role' | 'member';
  value?: SessionControlsView;
  requesting: boolean;
  compact?: boolean;
  onStop: () => void;
}) {
  if (!value) return null;
  return <div data-session-controls={surface} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-5 text-muted">
    {!compact && value.mode === 'dialogue' && <span title="独立问答，不会向正在执行的 Agent 注入消息。">独立问答 · 回复完成后显示</span>}
    {!compact && value.mode === 'notes-only' && <span>仅留言 · 不调用模型</span>}
    {!compact && value.mode === 'unavailable' && <span>当前没有可用的对话 Agent</span>}
    {!compact && value.progress === 'activity' && <span>可查看调用进度</span>}
    {!compact && value.executionStream && <span>节点执行支持流式事件</span>}
    {!compact && value.executionResume !== 'none' && <span title="这里的问答不复用原生会话。">
      {value.executionResume === 'handshake' ? '已记录原生会话 · 重跑时由客户端确认能否接续'
        : '已记录原生会话 · 节点重跑可尝试接续'}
    </span>}
    {value.stopping && <span role="status">已请求停止当前回复，正在收尾…</span>}
    {value.canStop && <Button type="button" size="sm" variant="danger" data-session-stop
      disabled={requesting} onClick={onStop}>{requesting ? '正在请求停止…' : '停止当前回复'}</Button>}
  </div>;
}
