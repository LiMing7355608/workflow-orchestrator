import type { WorkflowNode, WorkflowEvent } from '../../types/workflow';

type Boundary = 'start' | 'end' | 'artifact' | 'reset';

// 新版只读结构化边界；旧服务仍有折叠后的中文系统事件。正文绝不能伪造状态。
export function boundaryOf(node: WorkflowNode, event: WorkflowEvent): Boundary | undefined {
  if (event.kind) return;
  switch (event.lifecycle) {
    case 'node.started': return 'start';
    case 'node.reset': return 'reset';
    case 'node.artifact': return 'artifact';
    case 'node.completed':
    case 'node.failed':
    case 'node.interrupted': return 'end';
  }
  const title = node.title;
  if (event.message === title + ' 开始执行' || event.message === title + ' 从已发布提交恢复交付，跳过模型调用') return 'start';
  if (event.message.startsWith(title + ' 被退回重做：')) return 'reset';
  if (event.message === title + ' 完成' || event.message.startsWith(title + ' 失败：') ||
      event.message.startsWith('被停止：' + title + '（')) return 'end';
  if (event.message.startsWith(title + ' 产出 ')) return 'artifact';
}

type Activity = 'inactive' | 'active' | 'quiet' | 'waiting' | 'awaiting-receipt' | 'settling';

// Observations about a running node, never workflow state transitions.
// A line of agent prose (even "VERDICT: …") is not a result.
export function observedActivity(node: WorkflowNode, events: WorkflowEvent[]): Activity {
  if (node.status !== 'running') return 'inactive';
  let seenText = false;
  let mode: Activity = 'active';
  const rows = events.filter(e => e.nodeId === node.id && e.at >= (node.startedAt ?? ''))
    .sort((a, b) => a.at.localeCompare(b.at)); // journal order breaks same-millisecond ties
  for (const e of rows) {
    const boundary = boundaryOf(node, e);
    if (boundary === 'start' || boundary === 'reset' || boundary === 'end') {
      seenText = false;
      mode = 'active';
      continue;
    }
    if (e.kind === 'result') { mode = 'settling'; continue; }
    if (e.kind === 'text' && e.message.trim()) seenText = true;
    if (e.kind === 'status') {
      if (e.processPhase === 'cli_quiet' || (!e.processPhase && e.message.startsWith('CLI 进程仍在运行'))) {
        if (mode !== 'settling') mode = seenText ? 'awaiting-receipt' : 'quiet';
      } else if (e.processPhase === 'cli_waiting_result' || (!e.processPhase && e.message.startsWith('CLI 已有输出'))) {
        mode = 'waiting';
      } else if (e.processPhase === 'cli_active' || e.processPhase === 'cli_started' ||
          (!e.processPhase && /^CLI (?:已恢复输出|子进程已启动)/.test(e.message))) {
        mode = 'active';
      }
    } else if (['text','tool','summary','session'].includes(e.kind ?? '')) mode = 'active';
  }
  return mode;
}

export function runtimeHint(activity: Activity) {
  switch (activity) {
    case 'awaiting-receipt': return { badge: '等待结束回执', timeline: '已收到正文，客户端尚未确认本轮结束。' };
    case 'settling': return { badge: '等待节点结算', timeline: '已收到客户端结果，正在等待节点结算。' };
    case 'quiet': return { badge: '暂无新输出', timeline: '进程在线 · 暂无新输出' };
    case 'waiting': return { badge: '等待客户端结果', timeline: '等待 CLI 返回结果' };
  }
}
