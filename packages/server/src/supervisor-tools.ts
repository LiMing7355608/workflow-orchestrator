import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, stat, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative as relativePath, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {editProjectFile,protectedProjectPath} from './supervisor-edit.js';
import { z } from 'zod';
import {openSingleFile} from './single-file.js';

const execFileAsync = promisify(execFile);

/**
 * Host-owned, provider-neutral tools for supervisor turns.
 *
 * A provider emits only this data envelope. It never receives a process
 * handle, a shell string, a cwd, or a native provider tool list. The host
 * pins cwd and performs the allowlist checks before executing anything.
 */
const safeRelativePath = z.string().trim().min(1).max(512).refine(value =>
  !/[\u0000\r\n;]/.test(value) &&
  !/^(?:[A-Za-z]:|[\\]{2}|~(?:[\\/]|$))/.test(value) &&
  !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value),
  'path must stay workspace-relative');
const safePattern = z.string().trim().min(1).max(256).refine(value =>
  !/[\u0000\r\n;]/.test(value), 'pattern contains a control character');

export const shellOperation = z.enum(['list_files', 'read_file', 'search_text', 'path_exists', 'file_info']);
export const gitOperation = z.enum(['status', 'diff', 'log', 'show', 'ls-files', 'grep']);
/** Orphan cleanup is separate from project edits. */
export const cleanupOperation = z.enum(['delete_orphan']);

/** The only tool call shape accepted from any local provider. */
export const supervisorToolCallSchema = z.discriminatedUnion('tool', [
  z.object({ kind: z.literal('tool'), tool: z.literal('shell'), operation: shellOperation,
    path: safeRelativePath.optional(), pattern: safePattern.optional() }).strict(),
  z.object({ kind: z.literal('tool'), tool: z.literal('git'), operation: gitOperation,
    pattern: safePattern.optional() }).strict(),
  z.object({kind:z.literal('tool'),tool:z.literal('project'),operation:z.literal('edit_file'),
    path:safeRelativePath,before:z.string().max(10000).nullable(),after:z.string().max(10000)}).strict(),
  z.object({ kind: z.literal('tool'), tool: z.literal('cleanup'), operation: cleanupOperation,
    path: safeRelativePath }).strict(),
  z.object({ kind: z.literal('tool'), tool: z.literal('graph_edit'),
    /** Existing supervisor command validation remains authoritative. */
    command: z.record(z.unknown()), }).strict(),
]).or(z.object({kind:z.literal('tool'),tool:z.literal('project'),operation:z.literal('delete_file'),
  path:safeRelativePath,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/)}).strict())
  .or(z.object({kind:z.literal('tool'),tool:z.literal('receipt'),operation:z.literal('append_correction'),
    receiptId:z.string().regex(/^[a-f0-9]{64}$/),note:z.string().trim().min(1).max(400).refine(v=>!/[\u0000-\u0008\u000b-\u001f]/.test(v))}).strict());

export type SupervisorToolCall = z.infer<typeof supervisorToolCallSchema>;
/** Backwards-compatible name used by the turn broker. */
export type SupervisorToolRequest = SupervisorToolCall;
export type SupervisorToolReceipt = {
  ok: boolean;
  tool: SupervisorToolCall['tool'];
  operation: string;
  summary: string;
  exitCode?: number;
  /** Host-owned correlation fields; never accepted from the model payload. */
  runId?: string;
  turnId?: string;
  requestId?: string;
  toolCallId?: string;
  phase?: 'tool_completed' | 'tool_failed' | 'tool_rejected';
  durationMs?: number;
  /** Graph edits are validated and committed by supervisorCommands, not here. */
  command?: Record<string, unknown>;
};

/** Compact receipt shape consumed by the supervisor turn loop and UI trace. */
export type SupervisorToolResult = {
  ok: boolean;
  receipt: {
    name: SupervisorToolCall['tool'];
    phase: 'completed' | 'failed';
    exitCode?: number;
    durationMs: number;
  };
  output: string;
  error?: string;
  command?: Record<string, unknown>;
};

export interface SupervisorToolContext { workspaceRoot: string; maxOutputChars?: number; canWrite?:(path:string)=>boolean; appendCorrection?:(receiptId:string,note:string)=>Promise<boolean>; }

export interface SupervisorToolHostContext extends SupervisorToolContext {
  runId: string;
  turnId: string;
  requestId: string;
}

export type SupervisorToolReceiptSink = (receipt: SupervisorToolReceipt) => Promise<void> | void;

/** Host wrapper shared by every provider adapter. The returned receipt keeps
 * the private inspection text for the next model turn; the durable sink gets
 * only a closed-vocabulary summary and correlation fields. */
export class SupervisorToolHostBroker {
  private readonly context: SupervisorToolHostContext;
  private readonly record: SupervisorToolReceiptSink;

  /** Accept both the original `(context, sink)` host API and the durable
   * context object form. Keeping one implementation prevents provider adapters
   * from accidentally diverging in redaction or correlation behaviour. */
  constructor(context: SupervisorToolHostContext & { record?: SupervisorToolReceiptSink }, record?: SupervisorToolReceiptSink) {
    this.context = context;
    this.record = record ?? context.record ?? (() => {});
  }

  async execute(call: SupervisorToolCall, signal: AbortSignal): Promise<SupervisorToolReceipt> {
    const started = Date.now();
    const result = signal.aborted
      ? failure(call, call.tool === 'graph_edit' ? 'graph_edit' : call.operation, 'cancelled')
      : await executeSupervisorTool(call, {...this.context,canWrite:path=>!signal.aborted && !!this.context.canWrite?.(path)});
    const receipt: SupervisorToolReceipt = {
      ...result,
      runId: this.context.runId,
      turnId: this.context.turnId,
      requestId: this.context.requestId,
      toolCallId: `${this.context.turnId}:${randomUUID()}`,
      phase: result.phase ?? (result.ok ? 'tool_completed' : 'tool_failed'),
      durationMs: Math.max(0, Date.now() - started),
    };
    // Persist only a closed-vocabulary receipt.  The returned receipt retains
    // the redacted inspection text for the next model round, but durable
    // events must not contain file contents, git output, or model-supplied
    // graph_edit payloads.
    const durable: SupervisorToolReceipt = {
      ok: receipt.ok,
      tool: receipt.tool,
      operation: receipt.operation,
      summary: receipt.phase === 'tool_rejected' ? 'tool_rejected' : receipt.ok ? 'tool_completed' : 'tool_failed',
      ...(receipt.exitCode === undefined ? {} : { exitCode: receipt.exitCode }),
      runId: receipt.runId,
      turnId: receipt.turnId,
      requestId: receipt.requestId,
      toolCallId: receipt.toolCallId,
      phase: receipt.phase,
      durationMs: receipt.durationMs,
    };
    await this.record(durable);
    return receipt;
  }
}

/** Prompt contract shared by every local CLI/provider. */
export const supervisorToolContractPrompt = [
  'Host tools are provider-neutral and controlled by the orchestrator.',
  'Use only host tools, never native CLI tools. Exact read envelope: {"message":"检查文件","tool":{"kind":"tool","tool":"shell","operation":"read_file","path":"src/a.ts"}}.',
  'To fix a project file directly: {"message":"修正配置","tool":{"kind":"tool","tool":"project","operation":"edit_file","path":"src/a.ts","before":"unique exact old text","after":"new text"}}. Use null before ONLY for creation. Read before editing. Keep edits minimal. Wait for ok. Never touch credentials, control data or unrelated changes.',
  'If a previous public receipt needs context or correction: receipt.append_correction(receiptId,note), using only a receipt from recentReceipts. It appends a labeled explanation; it cannot change original facts or approval.',
  'To remove a committed project file, first shell.file_info(path), then project.delete_file(path,expectedSha256). The host refuses private settings and any file not byte-for-byte recoverable from Git HEAD. Do not delete a directory or modify an original receipt.',
  'When a failure has a safe fix, repair it, then request rescue for that failed node. Ask only for irreversible choices, missing authority or conflicting requirements. Answer in Chinese.',
  'Shell operations are only list_files, read_file, search_text, path_exists, file_info; use workspace-relative path.',
  'Git operations are only status, diff, log, show, ls-files, grep; never emit a shell command or argv.',
  'Cleanup is only {"kind":"tool","tool":"cleanup","operation":"delete_orphan","path":"<workspace-relative file>"}: it removes exactly one Git-untracked, zero-byte, regular single-link file and refuses everything else, including tracked, ignored, non-empty, symlinked or multi-link files.',
  'For a graph change emit {"kind":"tool","tool":"graph_edit","command":<one supervisor command>}; this is a non-writing handoff. The host validates the command and the app then applies its normal preview/confirmation/receipt path.',
  'A redacted TOOL_RECEIPT is fed back before the next proposal; do not emit native provider tool JSON.',
].join(' ');

const redact = (value: string, max: number): string => value
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/g, '[private key omitted]')
  .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,})\b/g, '[credential omitted]')
  .replace(/\b(bearer|api[-_ ]?key|access[-_ ]?token|secret|password)(\s*[:=]\s*)[^\s,;]+/gi, '$1$2[redacted]')
  .slice(0, max);

async function targetPath(root: string, value = ''): Promise<string> {
  const pinnedRoot = await realpath(root);
  const target = resolve(pinnedRoot, value || '.');
  const rest = relativePath(pinnedRoot, target);
  if (rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest)) throw new Error('path escaped workspace');
  // A lexical allowlist is not enough on Windows: a symlink/junction inside
  // the worktree must not turn a read into an outside-workspace read.
  const resolvedTarget = await realpath(target).catch(() => target);
  const resolvedRest = relativePath(pinnedRoot, resolvedTarget);
  if (resolvedRest === '..' || resolvedRest.startsWith(`..${sep}`) || isAbsolute(resolvedRest)) {
    throw new Error('path escaped workspace');
  }
  if(protectedProjectPath(resolvedRest))throw new Error('protected project data');
  return resolvedTarget;
}

function failure(call: SupervisorToolCall, operation: string, summary: string): SupervisorToolReceipt {
  return { ok: false, tool: call.tool, operation, summary };
}

/** A refusal by policy, not a tool crash: the durable receipt records it as
 * `tool_rejected` so a blocked write is auditable and never looks like a bug. */
function rejected(call: SupervisorToolCall, operation: string, summary: string): SupervisorToolReceipt {
  return { ok: false, tool: call.tool, operation, summary, phase: 'tool_rejected' };
}

function fixedGitArgs(operation: Extract<SupervisorToolCall, { tool: 'git' }>['operation'], pattern?: string): string[] {
  switch (operation) {
    case 'status': return ['status', '--short'];
    case 'diff': return ['diff', '--stat', '--'];
    case 'log': return ['log', '-n', '20', '--oneline', '--'];
    case 'show': return ['show', '--stat', '--oneline', 'HEAD', '--'];
    case 'ls-files': return ['ls-files', '--'];
    case 'grep': return ['-c','core.fsmonitor=false','-c','core.pager=cat','grep','-l','--',pattern??'', '--',
      ':(top,exclude,icase,glob)**/.env*',':(top,exclude,icase,glob)**/.npmrc',':(top,exclude,icase,glob)**/*.pem',
      ':(top,exclude,icase,glob)**/*.key',':(top,exclude,icase,glob)**/.workflow-orchestrator*/**',':(top,exclude,icase,glob)**/workflow-output/**'];
  }
}

const ignoredDirectories = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage']);
async function searchFiles(root: string, directory: string, pattern: string, max: number): Promise<string[]> {
  const output: string[] = [];
  const queue = [directory];
  const needle = pattern.toLowerCase();
  while (queue.length && output.length < 128) {
    const current = queue.shift()!;
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (output.length >= 128) break;
      if (entry.isSymbolicLink() || protectedProjectPath(entry.name)) continue;
      const child = join(current, entry.name);
      if (entry.isDirectory()) {
        if (!ignoredDirectories.has(entry.name)) queue.push(child);
        continue;
      }
      try {
        const info = await stat(child);
        if (info.size > 512 * 1024 || info.nlink!==1 || !info.isFile()) continue;
        const fd=await openSingleFile(child,undefined,512*1024);
        const text=await fd.readFile('utf8').finally(()=>fd.close());
        if (text.toLowerCase().includes(needle)) {
          const rel = relativePath(root, child).replaceAll('\\', '/');
          output.push(rel);
        }
      } catch { /* transient/unreadable files are not a tool failure */ }
    }
  }
  return output.slice(0, Math.max(1, Math.min(max, 128)));
}

/**
 * Remove exactly one confirmed orphan left behind by a failed attempt.
 *
 * This is deliberately narrower than a general delete: the path must be a
 * Git-untracked, non-ignored, regular single-link file of zero bytes inside
 * the pinned workspace.  Tracked, ignored, non-empty, symlinked, multi-link
 * and directory targets are all refused, and the file is re-checked
 * immediately before unlink so a swap cannot slip through the first check.
 */
async function deleteOrphan(root: string, target: string, relative: string): Promise<void> {
  const info = await lstat(target);
  if (info.isSymbolicLink() || !info.isFile() || info.nlink !== 1) {
    throw new Error('not a regular single-link file');
  }
  if (info.size !== 0) throw new Error('file is not zero-byte');
  const status = await execFileAsync('git',
    ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z',
      '--no-renames', '--untracked-files=all', '--ignored=traditional', '--ignore-submodules=all', '--', relative],
    { cwd: root, timeout: 5_000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' });
  const code = String(status.stdout ?? '').split('\0').filter(Boolean)
    .map(record => (record.length >= 4 ? { code: record.slice(0, 2), path: record.slice(3) } : undefined))
    .find(record => record?.path === relative)?.code;
  if (code !== '??') throw new Error('file is not a Git-untracked file');
  const again = await lstat(target);
  if (again.isSymbolicLink() || !again.isFile() || again.nlink !== 1 || again.size !== 0) {
    throw new Error('file changed before removal');
  }
  await unlink(target);
}

/** Execute only the closed-vocabulary host tool set. */
export async function executeSupervisorTool(call: SupervisorToolCall, context: SupervisorToolContext): Promise<SupervisorToolReceipt> {
  const max = Math.max(256, Math.min(context.maxOutputChars ?? 4_000, 16_000));
  if (!context.workspaceRoot || !isAbsolute(context.workspaceRoot))
    return failure(call, call.tool, 'workspace is not pinned');
  if (call.tool === 'graph_edit')
    return { ok: true, tool: call.tool, operation: 'graph_edit', summary: 'graph edit queued for supervisor validation', phase: 'tool_completed', command: call.command };
  try {
    if (call.tool === 'receipt') {
      const ok=await context.appendCorrection?.(call.receiptId,redact(call.note,400));
      return ok?{ok:true,tool:call.tool,operation:call.operation,summary:'correction appended; original unchanged'}
        :rejected(call,call.operation,'original receipt is not available for this run');
    }
    if (call.tool === 'project') {
      if(!context.canWrite?.(call.path))return rejected(call,call.operation,'run changed or project unavailable');
      try {
        await editProjectFile(context.workspaceRoot,call,()=>!!context.canWrite?.(call.path));
        return {ok:true,tool:call.tool,operation:call.operation,summary:call.operation==='delete_file'?'committed project file removed':'project file updated'};
      } catch(error) {
        return rejected(call,call.operation,error instanceof Error && !('code' in error)?error.message:'file unavailable or already exists');
      }
    }
    if (call.tool === 'cleanup') {
      if(context.canWrite && !context.canWrite(call.path))return rejected(call,call.operation,'run changed or project unavailable');
      const pinnedRoot = await realpath(context.workspaceRoot);
      const target = await targetPath(context.workspaceRoot, call.path);
      const rest = relativePath(pinnedRoot, target).replaceAll('\\', '/');
      if (!rest || rest === '..' || rest.startsWith('../') || isAbsolute(rest)) {
        return rejected(call, call.operation, 'path escaped workspace');
      }
      try { await deleteOrphan(context.workspaceRoot, target, rest); }
      catch (error) {
        return rejected(call, call.operation, error instanceof Error ? error.message : 'cleanup refused');
      }
      return { ok: true, tool: call.tool, operation: call.operation, summary: 'removed one zero-byte untracked orphan' };
    }
    if (call.tool === 'shell') {
      if(call.path && protectedProjectPath(call.path))return rejected(call,call.operation,'protected project data');
      const target = await targetPath(context.workspaceRoot, call.path);
      if(call.operation==='file_info'){
        if(!call.path || relativePath(resolve(context.workspaceRoot,call.path),target))return rejected(call,call.operation,'not a direct project file');
        const fd=await openSingleFile(target,undefined,16*1024*1024);
        const body=await fd.readFile().finally(()=>fd.close());
        return {ok:true,tool:call.tool,operation:call.operation,summary:JSON.stringify({bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')})};
      }
      if (call.operation === 'path_exists') {
        try { await stat(target); return { ok: true, tool: call.tool, operation: call.operation, summary: 'true' }; }
        catch { return { ok: true, tool: call.tool, operation: call.operation, summary: 'false' }; }
      }
      if (call.operation === 'read_file') {
        if (!call.path) return failure(call, call.operation, 'path is required');
        const fd=await openSingleFile(target,undefined,16*1024*1024);
        const text=await fd.readFile('utf8').finally(()=>fd.close());
        return { ok: true, tool: call.tool, operation: call.operation, summary: redact(text, max) };
      }
      if (call.operation === 'list_files') {
        const entries = await readdir(target, { withFileTypes: true });
        return { ok: true, tool: call.tool, operation: call.operation,
          summary: entries.slice(0, 256).map(item => `${item.isDirectory() ? '[dir] ' : ''}${item.name}`).join('\n') || '(empty)' };
      }
      if (!call.pattern) return failure(call, call.operation, 'pattern is required');
      const matches = await searchFiles(context.workspaceRoot, target, call.pattern, max);
      return { ok: true, tool: call.tool, operation: call.operation, summary: matches.join('\n') || '(no matches)' };
    }
    const result = await execFileAsync('git', fixedGitArgs(call.operation, call.pattern), {
      cwd: context.workspaceRoot, windowsHide: true, shell: false, timeout: 15_000, maxBuffer: 512 * 1024,
    });
    const text = call.operation==='grep' ? String(result.stdout??'').split(/\r?\n/).filter(s=>s&&!protectedProjectPath(s)).join('\n') :
      [String(result.stdout ?? ''), String(result.stderr ?? '')].filter(Boolean).join('\n').trim();
    return { ok: true, tool: call.tool, operation: call.operation,
      summary: text ? redact(text, max) : 'command completed with no output', exitCode: 0 };
  } catch (error) {
    const failureResult = error && typeof error === 'object' ? error as { stdout?: unknown; stderr?: unknown; code?: unknown } : {};
    const text = [String(failureResult.stdout ?? ''), String(failureResult.stderr ?? '')].filter(Boolean).join('\n').trim();
    const exitCode = typeof failureResult.code === 'number' ? failureResult.code : undefined;
    return { ok: false, tool: call.tool, operation: call.operation,
      summary: text ? redact(text, max) : 'command failed', ...(exitCode === undefined ? {} : { exitCode }) };
  }
}

export function supervisorToolReceiptText(receipt: SupervisorToolReceipt): string {
  return JSON.stringify({ tool: receipt.tool, operation: receipt.operation, ok: receipt.ok,
    summary: receipt.summary, ...(receipt.exitCode === undefined ? {} : { exitCode: receipt.exitCode }) });
}

/** Adapt the host receipt to the turn loop's compact tool result. */
export function supervisorToolResult(call: SupervisorToolCall, receipt: SupervisorToolReceipt, durationMs: number): SupervisorToolResult {
  return {
    ok: receipt.ok,
    receipt: { name: call.tool, phase: receipt.ok ? 'completed' : 'failed',
      ...(receipt.exitCode === undefined ? {} : { exitCode: receipt.exitCode }), durationMs },
    output: supervisorToolReceiptText(receipt),
    ...(receipt.ok ? {} : { error: receipt.summary }),
    ...(receipt.command ? { command: receipt.command } : {}),
  };
}
