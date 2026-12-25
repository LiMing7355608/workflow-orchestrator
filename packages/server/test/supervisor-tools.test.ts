import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  executeSupervisorTool, SupervisorToolHostBroker, supervisorToolCallSchema, supervisorToolReceiptText,
} from '../src/supervisor-tools.js';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map(path => rm(path, {recursive: true, force: true})));
});

const git = (root: string, ...args: string[]) => execFileAsync('git', args, { cwd: root, windowsHide: true });
async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-git-'));
  temporary.push(root);
  await git(root, 'init');
  return root;
}
async function commitAll(root: string): Promise<void> {
  await git(root, 'add', '-A');
  await git(root, '-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', 'commit', '-m', 'fixture');
}
const cleanup = (root: string, path: string) =>
  executeSupervisorTool({kind:'tool',tool:'cleanup',operation:'delete_orphan',path}, {workspaceRoot: root});

describe('provider-neutral supervisor tool contract', () => {
  it('accepts only the closed shell/git/graph-edit vocabulary', () => {
    expect(supervisorToolCallSchema.safeParse({kind:'tool',tool:'shell',operation:'list_files'}).success).toBe(true);
    expect(supervisorToolCallSchema.safeParse({kind:'tool',tool:'git',operation:'status'}).success).toBe(true);
    expect(supervisorToolCallSchema.safeParse({kind:'tool',tool:'graph_edit',command:{kind:'hold',nodeIds:['n'],reason:'r'}}).success).toBe(true);
    expect(supervisorToolCallSchema.safeParse({kind:'tool',tool:'cleanup',operation:'delete_orphan',path:'server/{'}).success).toBe(true);
    for (const unsafe of [
      {kind:'tool',tool:'shell',operation:'read_file',path:'C:\\secrets.txt'},
      {kind:'tool',tool:'shell',operation:'read_file',path:'C:secrets.txt'},
      {kind:'tool',tool:'shell',operation:'read_file',path:'nested/../../secrets.txt'},
      {kind:'tool',tool:'shell',operation:'shell',executable:'powershell',argv:['-Command','whoami']},
      {kind:'tool',tool:'git',operation:'status',argv:['--exec']},
      {kind:'tool',tool:'cleanup',operation:'delete_orphan'},
      {kind:'tool',tool:'cleanup',operation:'delete_orphan',path:'../outside'},
      {kind:'tool',tool:'cleanup',operation:'delete_tree',path:'server'},
    ]) expect(supervisorToolCallSchema.safeParse(unsafe).success).toBe(false);
  });

  it('pins file inspection to the workspace and redacts credentials', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-'));
    temporary.push(root);
    await writeFile(join(root, 'note.txt'), 'api_key=secret-value\nplain fact\n', 'utf8');
    const read = await executeSupervisorTool({kind:'tool',tool:'shell',operation:'read_file',path:'note.txt'}, {workspaceRoot:root});
    expect(read.ok).toBe(true);
    expect(read.summary).toContain('[redacted]');
    expect(read.summary).not.toContain('secret-value');
    const search = await executeSupervisorTool({kind:'tool',tool:'shell',operation:'search_text',path:'.',pattern:'plain fact'}, {workspaceRoot:root});
    expect(search.summary).toContain('note.txt');
    const exists = await executeSupervisorTool({kind:'tool',tool:'shell',operation:'path_exists',path:'note.txt'}, {workspaceRoot:root});
    expect(exists.summary).toBe('true');
  });

  it('hands graph edits to supervisor validation without mutating in the tool executor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-'));
    temporary.push(root);
    const command = {kind:'hold',nodeIds:['n'],reason:'r'};
    const result = await executeSupervisorTool({kind:'tool',tool:'graph_edit',command}, {workspaceRoot:root});
    expect(result.ok).toBe(true);
    expect(result.phase).toBe('tool_completed');
    expect(result.command).toEqual(command);
    expect(supervisorToolReceiptText(result)).not.toContain(root);
  });

  it('decorates and records a receipt before returning it to the turn loop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-broker-'));
    temporary.push(root);
    await writeFile(join(root, 'README.md'), 'broker fixture', 'utf8');
    const durable: unknown[] = [];
    const broker = new SupervisorToolHostBroker({workspaceRoot:root,runId:'run-1',turnId:'turn-1',requestId:'request-1'}, receipt => {
      durable.push(receipt);
    });
    const receipt = await broker.execute({kind:'tool',tool:'shell',operation:'read_file',path:'README.md'}, new AbortController().signal);
    expect(receipt).toMatchObject({ok:true,runId:'run-1',turnId:'turn-1',requestId:'request-1',phase:'tool_completed'});
    expect(receipt.toolCallId).toMatch(/^turn-1:/);
    expect(durable).toHaveLength(1);
    expect(durable[0]).toMatchObject({
      ok: true,
      tool: 'shell',
      operation: 'read_file',
      summary: 'tool_completed',
      runId: 'run-1',
      turnId: 'turn-1',
      requestId: 'request-1',
      phase: 'tool_completed',
      toolCallId: receipt.toolCallId,
    });
    expect(JSON.stringify(durable)).not.toContain('broker fixture');
  });

  it('removes one confirmed zero-byte untracked orphan and refuses every other shape', async () => {
    const root = await repository();
    await writeFile(join(root, 'keep.txt'), 'keep', 'utf8');
    await commitAll(root);
    await mkdir(join(root, 'server'), {recursive: true});
    await writeFile(join(root, 'server', '{'), '', 'utf8');

    const removed = await cleanup(root, 'server/{');
    expect(removed).toMatchObject({ok: true, tool: 'cleanup', operation: 'delete_orphan'});
    await expect(stat(join(root, 'server', '{'))).rejects.toThrow();
    await expect(stat(join(root, 'keep.txt'))).resolves.toBeTruthy();

    // Tracked, non-empty, directory and missing targets are all policy refusals.
    await writeFile(join(root, 'tracked-empty.txt'), '', 'utf8');
    await commitAll(root);
    for (const path of ['tracked-empty.txt', 'keep.txt', 'server', 'absent.txt']) {
      const refused = await cleanup(root, path);
      expect(refused.ok).toBe(false);
      expect(refused.phase).toBe('tool_rejected');
    }
    await expect(stat(join(root, 'tracked-empty.txt'))).resolves.toBeTruthy();

    await writeFile(join(root, 'untracked-note.txt'), 'content', 'utf8');
    const nonEmpty = await cleanup(root, 'untracked-note.txt');
    expect(nonEmpty).toMatchObject({ok: false, phase: 'tool_rejected', summary: 'file is not zero-byte'});
    await expect(stat(join(root, 'untracked-note.txt'))).resolves.toBeTruthy();
  });

  it('never lets a cleanup path escape the pinned workspace', async () => {
    const root = await repository();
    const outside = await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-outside-'));
    temporary.push(outside);
    await writeFile(join(outside, 'victim.txt'), '', 'utf8');
    const relative = join('..', outside.split(/[\\/]/).pop()!, 'victim.txt');
    const refused = await cleanup(root, relative);
    expect(refused.ok).toBe(false);
    await expect(stat(join(outside, 'victim.txt'))).resolves.toBeTruthy();
  });
});
