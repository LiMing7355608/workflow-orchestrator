import { safeToolName, type AgentEvent } from '@orchestrator/core';

/** Runtime feedback is a statement of what the client reported, not a guess about a silent model.
 * No thoughts, commands, payloads, credentials or arbitrary raw console lines go in this label. */
export function publicTurnActivity(event: AgentEvent, http = false): string | undefined {
  switch (event.kind) {
    case 'session': return event.sessionId ? '已建立会话，等待输出' : undefined;
    case 'thinking': return '客户端报告正在处理，尚无新的公开回复。';
    case 'tool': {
      const name = safeToolName(event.toolName) ?? '工具';
      return event.toolPhase === 'tool_failed' ? name + ' 调用失败' : event.toolPhase === 'tool_completed'
        ? name + ' 已返回' : '客户端调用工具：' + name;
    }
    case 'text': return (event.publicText || http) && event.text?.trim() ? '已收到公开回复片段' : undefined;
    case 'result': return '已收到回复，正在校验输出';
    case 'usage': return '客户端已回传用量';
    case 'status': return ['turn_start', 'step_start', 'step_end'].includes(event.phase ?? '') ? '客户端已回传执行阶段' : undefined;
    default: return undefined;
  }
}
