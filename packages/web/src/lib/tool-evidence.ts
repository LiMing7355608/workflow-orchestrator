import { safeToolName, sanitizeToolEvidence } from '../../../core/src/tool-evidence';
import type { ToolEvidence, WorkflowEvent } from '../types/workflow';

export type ToolRecord = Pick<WorkflowEvent, 'at' | 'toolName' | 'toolPhase' |
  'toolEvidence' | 'toolStart' | 'toolElapsedMs'>;

export const toolSource = {
  host: 'HostBroker',
  codebuddy: 'CodeBuddy CLI', qoder: 'Qoder CLI', codex: 'Codex CLI', opencode: 'OpenCode', 'dsh-acp': 'ACP 工具回执',
};
export const toolOperation = {
  shell: '执行命令', read: '读取文件', write: '写入文件', search: '搜索', other: '其他工具操作',
};

// A legacy provider sometimes used the whole shell command as its tool name.
// Never derive a name, command or operation from the original tool message.
export function eventToolLabel(event: Pick<ToolRecord, 'toolName' | 'toolStart'>): string {
  return safeToolName(event.toolStart?.toolName) ?? safeToolName(event.toolName) ?? '未提供名称';
}

/** Start metadata comes only from the scoped event matcher. Recheck every
 * field, including independently rendered receipts without provider IDs. */
export function displayEvidence(event: ToolRecord): ToolEvidence | undefined {
  const own = sanitizeToolEvidence(event.toolName, event.toolPhase, event.toolEvidence);
  if (!event.toolStart || (event.toolPhase !== 'tool_completed' && event.toolPhase !== 'tool_failed')) return own;
  const start = sanitizeToolEvidence(event.toolStart.toolName, 'tool_started', event.toolStart.toolEvidence);
  if (!start || (own && own.source !== start.source)) return own;
  if (!own || own.operation === 'other') {
    return { ...own, source: start.source, operation: start.operation, command: start.command };
  }
  return own.operation === start.operation && !own.command ? { ...own, command: start.command } : own;
}
