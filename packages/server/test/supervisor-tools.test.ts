import { execFile } from 'node:child_process';
import { readFile, link, symlink, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { GitWorktreeWorkspace } from '../src/workspace.js';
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
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orchestrator-supervisor-git-')));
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

describe('direct project repair',()=>{
  const change={kind:'tool',tool:'project',operation:'edit_file',path:'settings.json',before:'8088',after:'8080'} as const;
  it('writes only for a live host grant and refuses stale and ambiguous edits',async()=>{
    const root=await repository();
    const file=join(root,change.path);
    await writeFile(file,'8088');
    const context={workspaceRoot:root,canWrite:()=>true};
    expect((await executeSupervisorTool(change,{workspaceRoot:root})).ok).toBe(false);
    expect((await executeSupervisorTool(change,context)).ok).toBe(true);
    expect(await readFile(file,'utf8')).toBe('8080');
    expect((await executeSupervisorTool(change,context)).ok).toBe(false);
    await writeFile(file,'8088 8088');
    expect((await executeSupervisorTool(change,context)).ok).toBe(false);
    expect(await readFile(file,'utf8')).toBe('8088 8088');
    const create={...change,path:'src/nested/main.ts',before:null};
    expect((await executeSupervisorTool(create,context)).ok).toBe(true);
    expect((await executeSupervisorTool(create,context)).ok).toBe(false);
    expect(await readFile(join(root,create.path),'utf8')).toBe(change.after);
  });
  it('blocks control files, links and cancellation and never journals the patch',async()=>{
    const root=await repository(),outside=await repository();
    await writeFile(join(outside,'victim'),'8088');
    await symlink(outside,join(root,'escape'),'junction');
    await link(join(outside,'victim'),join(root,'alias'));
    const log:unknown[]=[];
    const host=new SupervisorToolHostBroker({runId:'r',requestId:'request',turnId:'t',workspaceRoot:root,canWrite:()=>true},r=>{log.push(r);});
    for(const path of ['.git/config','.workflow-orchestrator/journal','escape/victim','alias','../victim','note:stream']){
      expect((await host.execute({...change,path},new AbortController().signal)).ok).toBe(false);
    }
    expect((await host.execute({...change,before:null},AbortSignal.abort())).ok).toBe(false);
    expect((await host.execute({...change,before:null},new AbortController().signal)).ok).toBe(true);
    expect(await readFile(join(outside,'victim'),'utf8')).toBe('8088');
    expect(JSON.stringify(log)).not.toContain('8080');
  });
  it('carries a committed repair once into an isolated Git retry worktree',async()=>{
    const root=await repository();
    await writeFile(join(root,change.path),'8088');
    await commitAll(root);
    const space=new GitWorktreeWorkspace(root,join(root,'.worktrees'));
    const dir=await space.prepare('run-repair','task',[]);
    const peer = await space.prepare('run-repair','peer',[]);
    expect(peer).not.toBe(dir);
    space.queueRepair('run-repair','task',[change],()=>true);
    await space.prepare('run-repair','task',[]);
    expect(await readFile(join(dir,change.path),'utf8')).toBe('8080');
    await space.prepare('run-repair','task',[]);
    expect(await readFile(join(peer,change.path),'utf8')).toBe('8088');
    expect(await readFile(join(root,change.path),'utf8')).toBe('8088');
  });
});

describe('recoverable supervisor project deletion',()=>{
  it('pins the observed bytes, current grant and committed recovery; reports actual success and preserves raw evidence',async()=>{
    const root=await repository(), outside=await repository();
    await mkdir(join(root,'src'));await writeFile(join(root,'src','old.txt'),'obsolete asset');
    await writeFile(join(root,'src','keep.txt'),'needed');await writeFile(join(root,'dirty.txt'),'committed');
    await writeFile(join(root,'.env'),'not shared');await commitAll(root);
    await writeFile(join(root,'dirty.txt'),'uncommitted edit');await writeFile(join(root,'untracked'),'user work');
    await writeFile(join(outside,'outside'),'outside');await symlink(outside,join(root,'escape'),'junction');
    const ws=new GitWorktreeWorkspace(root,join(outside,'worktrees'));const cwd=await ws.prepare('run-delete-safe','build',[]);
    let canWrite=true;const audit:unknown[]=[];
    const host=new SupervisorToolHostBroker({runId:'r',turnId:'t',requestId:'a',workspaceRoot:root,canWrite:()=>canWrite},e=>{audit.push(e)});
    const exec=(call: Parameters<SupervisorToolHostBroker['execute']>[0])=>host.execute(call,new AbortController().signal);
    const info=(path:string)=>exec({kind:'tool',tool:'shell',operation:'file_info',path});
    const del=(path:string,expectedSha256:string)=>exec({kind:'tool',tool:'project',operation:'delete_file',path,expectedSha256});
    const name='src/old.txt', digest=JSON.parse((await info(name)).summary).sha256 as string;
    expect(digest).toMatch(/^[a-f0-9]{64}$/);expect((await info('.env')).ok).toBe(false);
    expect((await del(name,'0'.repeat(64))).ok).toBe(false);canWrite=false;expect((await del(name,digest)).ok).toBe(false);canWrite=true;
    for(const path of ['dirty.txt','untracked'])expect((await del(path,JSON.parse((await info(path)).summary).sha256)).ok).toBe(false);
    for(const path of ['.env','.workflow-orchestrator/events.jsonl','escape/outside'])expect((await del(path,digest)).ok).toBe(false);
    expect(await readFile(join(outside,'outside'),'utf8')).toBe('outside');
    expect((await del(name,digest)).ok).toBe(true);await expect(stat(join(root,name))).rejects.toMatchObject({code:'ENOENT'});
    expect((await git(root,'show','HEAD:'+name)).stdout).toBe('obsolete asset');
    const op={path:name,operation:'delete_file' as const,expectedSha256:digest};
    expect(await ws.scopedRepairs([op],['other.ts'])).toEqual([]);expect(await ws.scopedRepairs([op],['src'])).toEqual([op]);
    ws.queueRepair('run-delete-safe','build',[op],()=>true);await ws.prepare('run-delete-safe','build',[]);
    await expect(stat(join(cwd,name))).rejects.toMatchObject({code:'ENOENT'});expect(await readFile(join(cwd,'src/keep.txt'),'utf8')).toBe('needed');
    expect(await readFile(join(root,'dirty.txt'),'utf8')).toBe('uncommitted edit');expect(JSON.stringify(audit)).not.toContain('obsolete asset');
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({tool:'project',operation:'delete_file',phase:'tool_completed'})]));
  });
});
