export type ToolEventPhase = 'tool_started' | 'tool_completed' | 'tool_failed';

/** Public protocol facts only. No input/output blobs, file names, arbitrary argv, environment or free-form text. */
export interface ToolEvidence {
  /** `host` is the orchestrator-owned broker, not a provider claim. */
  source: 'codebuddy' | 'qoder' | 'codex' | 'opencode' | 'dsh-acp' | 'host';
  operation: 'shell' | 'read' | 'write' | 'search' | 'other';
  /** A fixed label for the leading command, never a replayable copy of the input. */
  command?: string;
  exitCode?: number;
  durationMs?: number;
  /** Closed-vocabulary, revalidated projection of actual ACP output; not raw stdout. */
  resultSummary?: string;
}

const toolGroups: Record<ToolEvidence['operation'], string[]> = {
  shell: ['powershell', 'pwsh', 'bash', 'sh', 'cmd', 'shell', 'git', 'status', 'diff', 'log', 'show', 'ls-files', 'execute', 'command_execution',
    'run_command', 'run_shell_command', 'execute_command', 'exec_command', 'terminal', '执行命令', '终端'],
  read: ['read', 'read_file', 'read_many_files', 'read_image', 'view_image', 'list', 'list_directory', 'ls', '读取文件'],
  write: ['write', 'edit', 'multiedit', 'apply_patch', 'write_file', 'edit_file', 'patch', 'file_change',
    'replace', 'notebookedit', 'cleanup', 'delete_orphan', '写入文件', '修改文件', '文件修改'],
  search: ['glob', 'grep', 'search', 'websearch', 'web_search', 'search_file_content', '查找文件', '搜索工程', '查找资料'],
  other: ['build', 'tool', 'graph_edit', 'path_exists', 'list_files', 'search_text', 'task', 'agent', 'skill', 'webfetch', 'web_fetch', 'todowrite', 'todoread', 'askuserquestion',
    'update_plan', 'mcp_tool_call', '加载技能', '文件操作', '工具操作', '工具', '工具调用'],
};
const operations = new Map(Object.entries(toolGroups).flatMap(([operation, names]) =>
  names.map(name => [name, operation as ToolEvidence['operation']] as const)));

export function safeToolName(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 48 && operations.has(value.toLowerCase()) ? value : undefined;
}

export function safeToolCallId(value: unknown): string | undefined {
  // An identifier, never a URL, absolute/relative path, authorization header, or invocation.
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) &&
    !/^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|secret|token|bearer|password|api[_-]?key)/i.test(value)
    ? value : undefined;
}

const commands = [
  'Get-ChildItem', 'Get-Content', 'Get-Location', 'Get-Item', 'Resolve-Path', 'Test-Path', 'Select-String',
  'Set-Content', 'Add-Content', 'New-Item', 'Copy-Item', 'Move-Item', 'Remove-Item', 'Set-Location', 'Write-Output',
  'git status', 'git diff', 'git log', 'git show', 'git ls-files', 'git grep', 'git',
  'npm test', 'npm run build', 'npm run test', 'npm run lint', 'npm', 'pnpm test', 'pnpm build', 'pnpm typecheck',
  'pnpm lint', 'pnpm run build', 'pnpm', 'yarn test', 'yarn build', 'yarn', 'node', 'npx', 'python', 'python3',
  'pytest', 'tsc', 'vitest', 'cargo test', 'cargo build', 'cargo check', 'cargo', 'go test', 'go build', 'go',
  'rg', 'grep', 'find', 'ls', 'pwd', 'cat', 'head', 'tail', 'sed', 'mkdir', 'cp', 'mv', 'rm', 'echo',
  'bash', 'sh', 'pwsh', 'powershell', 'cmd',
];
const commandLabels = new Map(commands.map(label => [label.toLowerCase(), label]));

/** Inspect only the start of a structured command field, never shell-parse arbitrary prose or output. */
export function leadingCommand(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 8192) return;
  const words = input.trimStart().split(/[ \t]+/, 3);
  while (words.length) {
    const label = commandLabels.get(words.join(' ').toLowerCase());
    if (label) return label;
    words.pop();
  }
}

// Only these switches can accompany a recognised executable in public ACP evidence;
// no arbitrary arguments, filenames, environment, string literals, or provider prose.
const publicFlags = new Set(['--short', '--porcelain', '--stat', '--name-only', '--oneline',
  '--version', '--help', '--noEmit', '--run', '--verbose', '-Force', '-File', '-Directory', '-Recurse', '-Name', '-Hidden', '-la']);
export function acpCommand(value: unknown): string | undefined {
  const label = leadingCommand(value);
  if (!label || typeof value !== 'string') return;
  const words = value.trim().split(/\s+/);
  const flags = words.slice(label.split(' ').length);
  return flags.length > 0 && flags.length <= 4 && flags.every(flag => publicFlags.has(flag))
    ? [label, ...flags].join(' ') : label;
}

export function safeAcpResult(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 96) return;
  if (['working tree clean', 'true', 'false', '收到文本输出（正文未公开）', '收到文件变更（正文未公开）',
    '客户端提供了终端引用', 'Compiled successfully.', 'Already up to date.', 'found 0 vulnerabilities'].includes(value)) return value;
  if (/^已识别：\d{1,5} 个目录，\d{1,5} 个文件$/.test(value)) return value;
  if (/^\d{1,6} files? changed(?:, \d{1,6} insertions?\(\+\))?(?:, \d{1,6} deletions?\(-\))?$/.test(value)) return value;
  if (/^(?:Tests|Test Files): \d{1,6} (?:passed|failed|skipped)(?:, \d{1,6} (?:passed|failed|skipped)){0,2}$/.test(value)) return value;
}

/**
 * The supervisor broker may receive arbitrary workspace text.  Durable tool
 * evidence must never copy that text into the journal, so only the same small
 * closed vocabulary used by ACP diagnostics is accepted for host results.
 */
export function safeHostResult(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 96 || /[\r\n]/.test(value)) return;
  if (value === 'true' || value === 'false' || value === 'working tree clean' ||
      value === 'command completed with no output' || value === 'command failed' ||
      value === 'tool_completed' || value === 'tool_failed' || value === 'tool_rejected') return value;
  if (/^\d{1,6} files? changed(?:, \d{1,6} insertions?\(\+\))?(?:, \d{1,6} deletions?\(-\))?$/.test(value)) return value;
  if (/^(?:Tests|Test Files): \d{1,6} (?:passed|failed|skipped)(?:, \d{1,6} (?:passed|failed|skipped)){0,2}$/i.test(value)) return value;
}

const bounded = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;

/** The shared UI boundary also handles call receipts that intentionally omit provider IDs. */
export function sanitizeToolEvidence(name: unknown, phase: unknown, value: unknown): ToolEvidence | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const facts = value as Record<string, unknown>;
  const source = facts.source;
  if (source !== 'codebuddy' && source !== 'qoder' && source !== 'codex' && source !== 'opencode' && source !== 'dsh-acp' && source !== 'host') return;
  const tool = safeToolName(name);
  if (!tool || (phase !== 'tool_started' && phase !== 'tool_completed' && phase !== 'tool_failed')) return;
  const operation = operations.get(tool.toLowerCase())!;
  if (facts.operation !== operation) return;
  const result: ToolEvidence = { source, operation };
  if (operation === 'shell' && typeof facts.command === 'string' && commands.includes(facts.command)) {
    result.command = facts.command;
  }
  if (source === 'dsh-acp' && operation === 'shell' && typeof facts.command === 'string' &&
      facts.command === acpCommand(facts.command)) result.command = facts.command;
  if ((source === 'dsh-acp' || source === 'host') && phase !== 'tool_started') {
    const summary = source === 'host' ? safeHostResult(facts.resultSummary) : safeAcpResult(facts.resultSummary);
    if (summary) result.resultSummary = summary;
  }
  if (phase !== 'tool_started' && (source === 'codex' || source === 'opencode' || source === 'dsh-acp' || source === 'host')) {
    const exit = bounded(facts.exitCode, -2147483648, 2147483647);
    const duration = bounded(facts.durationMs, 0, 86_400_000);
    if ((operation === 'shell' || source === 'host') && exit !== undefined) result.exitCode = exit;
    if (duration !== undefined) result.durationMs = duration;
  }
  return result;
}

/** Only runners with a concrete provider call can create evidence. */
export function toolEvidence(source: ToolEvidence['source'], name: unknown, id: unknown, phase: unknown,
  facts: {command?: unknown; exitCode?: unknown; durationMs?: unknown; resultSummary?: unknown}): ToolEvidence | undefined {
  const tool = safeToolName(name);
  if (!tool || !safeToolCallId(id)) return;
  return sanitizeToolEvidence(tool, phase, { source, operation: operations.get(tool.toLowerCase()),
    command: facts.command, exitCode: facts.exitCode, durationMs: facts.durationMs, resultSummary: facts.resultSummary });
}

type Fields = { toolName?: string; toolPhase?: ToolEventPhase; toolCallId?: string; toolEvidence?: ToolEvidence };

export function publicToolFields(event: Fields, agentId: string, callId?: string): Fields {
  const toolName = safeToolName(event.toolName);
  const toolCallId = safeToolCallId(event.toolCallId);
  const phase = event.toolPhase;
  const fields: Fields = { toolName, toolCallId };
  if (phase !== 'tool_started' && phase !== 'tool_completed' && phase !== 'tool_failed') return fields;
  fields.toolPhase = phase;
  const facts = event.toolEvidence;
  // Source follows the *host* runner identity, never the CLI's claimed provider.
  const source = facts?.source === 'host' ? 'host' : agentId === 'workbuddy' ? 'codebuddy' :
    agentId === 'qoder' || agentId === 'opencode' || agentId === 'codex' || agentId === 'dsh-acp' ? agentId : undefined;
  // HostBroker receipts have their own durable request/tool IDs and may run
  // through an HTTP planner with no provider admission call ID.
  if ((!callId && source !== 'host') || !toolCallId || !source || !facts || facts.source !== source) return fields;
  const evidence = sanitizeToolEvidence(toolName, phase, facts);
  if (evidence) fields.toolEvidence = evidence;
  return fields;
}
