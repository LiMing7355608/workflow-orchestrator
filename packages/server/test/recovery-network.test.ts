import { fork, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

const cwd = fileURLToPath(new URL('../', import.meta.url));
async function boot(base: string, phase: string) {
  const child = fork(fileURLToPath(new URL('./recovery-network.host.ts', import.meta.url)), [base, phase],
    { cwd, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let log = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => log = (log + chunk).slice(-4000));
  const exited = once(child, 'exit');
  const kill = async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; };
  const deadline = setTimeout(() => child.kill('SIGKILL'), 30_000);
  try {
    const url = await Promise.race([
      once(child, 'message').then(([msg]) => String(msg.url)),
      exited.then(() => { throw new Error('Fixture server exited during startup: ' + log); }),
    ]);
    return { url, kill };
  } catch (error) { await kill(); throw error; }
  finally { clearTimeout(deadline); }
}
type Frame = { id: string; data: { checkpoint?: true; reset?: true; runId: string; raw?: { type: string; nodeId?: string }; event?: {id:string;message:string} } };
// Read exactly the replay up to the live checkpoint. Abort the actual HTTP socket (not just a callback).
async function catchUp(url: string, lastId?: string): Promise<Frame[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(url + '/events', { signal: controller.signal, headers: lastId ? { 'Last-Event-ID': lastId } : {} });
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const reader = r.body!.getReader(), decoder = new TextDecoder(), frames: Frame[] = [];
    let pending = '';
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('SSE ended before checkpoint');
      pending += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = pending.indexOf('\n\n')) !== -1) {
        const wire = pending.slice(0, end); pending = pending.slice(end + 2);
        const id = /^id: (.+)$/m.exec(wire)?.[1], data = /^data: (.+)$/m.exec(wire)?.[1];
        if (!id || !data) continue;
        const frame = { id, data: JSON.parse(data) } as Frame;
        frames.push(frame);
        if (frame.data.checkpoint) return frames;
      }
    }
  } finally { controller.abort(); clearTimeout(timer); }
}
it('replays same-millisecond output and reset in wire order and projects only the new attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wo-sse-order-'));
  vi.stubEnv('AGENT_DATA_DIR', root);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  try {
    const { buildApp } = await import('../src/app.js');
    const { app, store } = await buildApp({logPath:join(root,'events.jsonl'),logger:false,catalog:[]});
    try {
      const url = await app.listen({port:0,host:'127.0.0.1'});
      const runId='run-fixture-sse-order', at=new Date().toISOString();
      const node={id:'task',type:'implement' as const,title:'fixture',description:'',dependsOn:[],files:[],attempts:0,maxAttempts:2};
      const beforeCreate = (await catchUp(url)).at(-1)!.id;
      await store.emit({type:'run.created',at,runId,run:{id:runId,title:'event ordering fixture',summary:'',goal:'SENTINEL_GOAL',workspaceRoot:root,
        specVersion:'v1',stage:'execute',createdAt:at,nodeOrder:[node.id],nodes:{[node.id]:node}}});
      await store.emit({type:'role.message', at, runId, scope:'review', role:'user', id:'role-id', author:'fixture', text:'SENTINEL_CHAT'});
      await store.emit({type:'node.message', at, runId, nodeId:node.id, role:'user', text:'SENTINEL_INSTRUCTION'});
      store.bus.publish({type:'agent.activity', at, runId, scope:'review', roleControl:true});
      await store.emit({type:'agent.usage',at,runId,record:{id:'call',agentId:'codex',nodeId:node.id,
        title:'SENTINEL_USAGE_TITLE',startedAt:at,status:'pending'}});
      const batch = (await catchUp(url, beforeCreate)).filter(f => f.data.runId === runId);
      expect(JSON.stringify(batch)).not.toContain('SENTINEL_');
      const notices = batch.map(f => f.data.raw);
      expect(notices).toEqual([
        {type:'run.created',at,runId},
        {type:'role.message',at,runId,scope:'review'},
        {type:'node.message',at,runId,nodeId:node.id},
        {type:'agent.activity',at,runId,scope:'review',roleControl:true},
        {type:'agent.usage',at,runId,agentId:'codex',nodeId:node.id,callId:'call'},
      ]);
      expect(JSON.stringify(store.eventsForRun(runId))).toContain('SENTINEL_CHAT');
      const cursor=(await catchUp(url)).at(-1)!.id;
      const append=(chunk:string)=>store.emit({type:'agent.output',at,runId,nodeId:node.id,agentId:'codex',kind:'text',chunk});
      await append('previous attempt');
      await store.emit({type:'node.reset',at,runId,nodeId:node.id,reason:'fixture'});
      await append('current attempt');
      const replay=(await catchUp(url,cursor)).filter(frame=>frame.data.runId===runId);
      expect(replay.map(f=>f.data.raw?.type)).toEqual(['agent.output','node.reset','agent.output']);
      expect(replay[2]!.data.raw).not.toHaveProperty('chunk');
      expect(replay[2]!.data.event?.message).toBe('current attempt');
      expect(replay.map(f=>Number(f.id.split(':').at(-1)))).toEqual([1,2,3].map(i=>Number(cursor.split(':').at(-1))+i));
      const res=await fetch(url+'/api/runs/'+runId+'/events');
      expect(res.ok).toBe(true);
      const snapshot=await res.json() as {id:string;message:string}[];
      expect(snapshot.map(row=>row.message)).not.toContain('previous attempt');
      expect(snapshot.filter(row=>row.message==='current attempt')).toEqual([expect.objectContaining({id:replay[2]!.data.event!.id})]);
      expect((await catchUp(url,replay[2]!.id)).filter(frame=>frame.data.runId===runId)).toEqual([]);
    } finally { app.server.closeAllConnections(); await app.close(); }
  } finally {
    vi.unstubAllEnvs();
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  }
},20_000);

it('reconnects after deletion with only the tombstone and the other run’s ordered frames', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wo-sse-delete-'));
  vi.stubEnv('AGENT_DATA_DIR', root);
  vi.stubEnv('AGENT_ARTIFACT_DIR', join(root, 'artifacts'));
  vi.stubEnv('AGENT_WORKTREE_DIR', join(root, 'worktrees'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  try {
    const { buildApp } = await import('../src/app.js');
    const { app, store } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false, catalog: [] });
    try {
      const url = await app.listen({ port: 0, host: '127.0.0.1' });
      const at = new Date().toISOString();
      const removed = 'run-sse-deleted', kept = 'run-sse-kept';
      const create = (runId: string) => store.emit({ type:'run.created', at, runId, run: {
        id:runId, title:runId, summary:'', goal:'fixture', workspaceRoot:root,
        specVersion:'v1', stage:'execute', createdAt:at, nodeOrder:[], nodes:{},
      } });
      const output = (runId: string, chunk: string) =>
        store.emit({ type:'agent.output', at, runId, agentId:'codex', kind:'text', chunk });
      const cursor = (await catchUp(url)).at(-1)!.id;
      await create(removed);
      await create(kept);
      await output(removed, 'removed-fixture-text');
      await output(kept, 'surviving-fixture-text');
      const before = await catchUp(url, cursor);
      expect(JSON.stringify(before)).toContain('removed-fixture-text');
      const endpoint = url + '/api/runs/' + removed;
      const deleted = await fetch(endpoint, {method:'DELETE',signal:AbortSignal.timeout(5000)});
      expect(deleted.status).toBe(200);
      expect((await fetch(endpoint)).status).toBe(404);
      await store.emit({type:'run.frozen',at,runId:kept});
      const replay = await catchUp(url, cursor);
      expect(replay.map(f => [f.data.runId, f.data.raw?.type])).toEqual([
        [kept,'run.created'], [kept,'agent.output'], [removed,'run.deleted'], [kept,'run.frozen'], ['',undefined],
      ]);
      expect(JSON.stringify(replay)).not.toContain('removed-fixture-text');
      expect(replay.slice(0,2)).toEqual(before.filter(f => f.data.runId === kept));
      // A valid cursor can now name a removed frame. It must not skip surviving events.
      expect(await catchUp(url, before[2]!.id)).toEqual(replay.slice(1));
      expect(await catchUp(url, replay.at(-1)!.id)).toEqual(replay.slice(-1));
    } finally { app.server.closeAllConnections(); await app.close(); }
  } finally {
    vi.unstubAllEnvs();
    await rm(root, {recursive:true,force:true,maxRetries:5,retryDelay:120});
  }
}, 20_000);

it('keeps a queued meeting turn distinct across rooms, reconnect and slot admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wo-meeting-live-'));
  vi.stubEnv('AGENT_DATA_DIR', root);
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const releases = new Map<string, () => void>();
  const calls: string[] = [];
  const { buildApp } = await import('../src/app.js');
  const { app } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false, runner: {
    async run({ runId, signal }, send) {
      calls.push(runId);
      send(JSON.stringify({ type: 'step_start', sessionID: 'ses_private_fixture' }) + '\n');
      send(JSON.stringify({ type: 'text', part: { type: 'reasoning', text: 'private_fixture' } }) + '\n');
      const output = JSON.stringify({ text: '公开答复：断网时保留草稿。' });
      send(JSON.stringify({ type: 'text', part: { type: 'text', text: output } }) + '\n');
      await new Promise<void>(resolve => {
        releases.set(runId, resolve);
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return { ok: true, exitCode: 0, output };
    },
  } });
  try {
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const post = async (path: string, data: object, method = 'POST') => {
      const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify(data), signal: AbortSignal.timeout(5000) });
      const body = await response.text();
      expect(response.ok, body).toBe(true);
      expect(body).not.toContain('private_fixture');
      return JSON.parse(body);
    };
    await post('/api/agents/model-pool', { total: 1, perModel: 1 }, 'PUT');
    const create = async (title: string, agentId: string) => (await post('/api/meetings', {
      workspaceRoot: root, title, agenda: '检查断网时保存行为', mode: 'manual', host: { agentId },
      roles: [{ name: '验收', responsibility: '复核草稿', prompt: '', agentId }],
    })).id as string;
    const a = await create('持有名额', 'opencode'), b = await create('同模型候补', 'opencode');
    const c = await create('其他模型候补', 'codex');
    const invite = (id: string) => post('/api/meetings/' + id + '/invite', { role: '验收', text: '如何保留草稿？' });
    const snapshot = async (id: string) => {
      const response = await fetch(base + '/api/meetings/' + id, { signal: AbortSignal.timeout(5000) });
      expect(response.headers.get('cache-control')).toContain('no-store');
      const body = await response.text();
      expect(body).not.toContain('private_fixture');
      return JSON.parse(body);
    };
    await invite(a);
    await vi.waitFor(() => expect(calls).toEqual([a]), { timeout: 4000 });
    const cursor = (await catchUp(base)).at(-1)!.id;
    await invite(b);
    await invite(c);
    await vi.waitFor(async () => {
      expect((await snapshot(b)).turns[0]?.queue).toEqual({ reason: 'model', queuedAt: expect.any(String) });
      expect((await snapshot(c)).turns[0]?.queue?.reason).toBe('total');
    }, { timeout: 4000 });
    expect((await snapshot(a)).turns[0].progress).toContain('公开答复');
    expect((await snapshot(a)).turns[0]).not.toHaveProperty('queue');
    const note = await post('/api/meetings/' + b + '/note', { text: '不能丢失草稿。' });
    expect(note.turns[0].queue.reason).toBe('model');
    expect(note.turns[0]).not.toHaveProperty('progress');
    const activity = async (id: string) => (await app.inject('/api/agents/activity?runId=' + id)).json();
    expect(await activity(b)).toMatchObject({ active: 0, pool: { waiting: [{ runId: b, nodeId: note.turns[0].id }] } });
    const disk = (id: string) => readFile(join(root, '.workflow-orchestrator', 'meetings', id, 'meeting.json'), 'utf8');
    expect(JSON.parse(await disk(b)).turns[0]).not.toHaveProperty('queue');
    const missed = await catchUp(base, cursor);
    expect(missed.filter(f => f.data.runId === b).map(f => f.data.raw?.type)).toEqual(
      expect.arrayContaining(['agent.activity', 'meeting.updated']));
    expect(JSON.stringify(missed)).not.toContain('不能丢失草稿');
    const dropped = await post('/api/meetings/' + c + '/pause', {});
    expect(dropped.turns[0].status).toBe('interrupted');
    expect(dropped.turns[0]).not.toHaveProperty('queue');
    releases.get(a)!();
    await vi.waitFor(async () => {
      expect(calls).toEqual([a, b]);
      expect((await snapshot(a)).status).toBe('paused');
      expect((await snapshot(b)).turns[0].progress).toContain('公开答复');
    }, { timeout: 4000 });
    expect((await snapshot(b)).turns[0]).not.toHaveProperty('queue');
    expect((await activity(b)).active).toBe(1);
    expect(await disk(a)).toContain('ses_private_fixture');
    expect(JSON.stringify(await activity(a))).not.toContain('private_fixture');
    await post('/api/meetings/' + a + '/note', { text: '补充结论。' });
    const admitted = await catchUp(base, missed.at(-1)!.id);
    expect(admitted.some(f => f.data.runId === b && f.data.raw?.type === 'agent.activity')).toBe(true);
    releases.get(b)!();
    await vi.waitFor(async () => {
      const room = await snapshot(b);
      expect(room.status).toBe('paused');
      expect(room.messages.at(-1)).toMatchObject({ kind: 'agent', text: '公开答复：断网时保留草稿。' });
    }, { timeout: 4000 });
    expect(calls).toEqual([a, b]);
  } finally {
    for (const release of releases.values()) release();
    app.server.closeAllConnections();
    await app.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
}, 20_000);

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true }).trim();
const impl = (id: string, deps: string[]) => ({ id, title: id, type: 'implement', agentId: 'codex', dependsOn: deps,
  files: [id + '.txt'], deliverables: [{ path: id + '.txt', description: id }], acceptance: ['Inspect file'] });
const review = (id: string) => ({ id: id + '-review', title: id + ' review', type: 'review', agentId: 'codex', dependsOn: [id], acceptance: ['Verify file'] });
const cases = { title: 'Recover a real Git delivery', nodes: [impl('first', []), review('first'), impl('second', ['first-review']), review('second'),
  { id: 'gate', type: 'approval', executor: 'tester', title: 'Accept', dependsOn: ['second-review'] },
  { id: 'release', type: 'route', action: 'merge', title: 'Publish', dependsOn: ['gate'] }] };
type Facts = { events: { type: string; nodeId?: string }[]; run: { completedAt?: string; nodes: Record<string, { interruptedAt?: string; publishedCommit?: string }> } };

it('recovers after real SSE disconnection and hard process death; duplicate resume never replays committed work or release', async () => {
  const base = await mkdtemp(join(tmpdir(), 'wo-net-')), repo = join(base, 'repo');
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  const request = async (path: string, body?: object) => {
    const res = await fetch(host!.url + path, { method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15_000) });
    const text = await res.text(); expect(res.ok, res.status + ': ' + text).toBe(true); return JSON.parse(text);
  };
  const wait = async (f: () => Promise<void>) => vi.waitFor(f, { timeout: 25_000, interval: 75 });
  try {
    execFileSync('git', ['init', '-q', repo]); git(repo, 'config', 'user.name', 'Recovery Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, 'baseline'), 'seed'); git(repo, 'add', 'baseline'); git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed');
    host = await boot(base, 'before');
    const initial = (await catchUp(host.url)).at(-1)!.id; // user loses connection here
    const { id } = await request('/api/runs', { workspaceRoot: repo, title: cases.title, goal: 'Publish files', dag: cases,
      plannerAgentId: 'codex', reviewAgentId: 'codex', implementAgentId: 'codex', concurrency: 1, requireDeliverables: true });
    const route = '/api/runs/' + id, facts = async (): Promise<Facts> => request('/fixture/facts/' + id);
    await wait(async () => expect((await readFile(join(base, 'calls'), 'utf8')).split('\n')).toContain('second'));
    const before = await facts(), prior = before.run.nodes.first!.publishedCommit;
    expect(prior).toMatch(/^[0-9a-f]{40}$/);
    const replay = await catchUp(host.url, initial);
    const unseen = replay.filter(f => f.data.runId === id);
    expect(unseen.map(f => f.data.raw?.type)).toContain('run.created');
    expect(unseen.some(f => f.data.raw?.type === 'node.completed' && f.data.raw.nodeId === 'first')).toBe(true);
    expect(new Set(unseen.map(f => f.id)).size).toBe(unseen.length);
    const cursor = replay.at(-1)!.id;
    expect((await catchUp(host.url, cursor)).map(f => f.data)).toEqual([{ runId: '', checkpoint: true }]);
    await host.kill(); host = undefined; // no stop API, no graceful shutdown, no shared JS object
    host = await boot(base, 'after');
    const reset = await catchUp(host.url, cursor);
    expect(reset.map(f => f.data.reset ? 'reset' : f.data.checkpoint ? 'checkpoint' : 'other')).toEqual(['reset','checkpoint']);
    expect(reset[0]!.id.split(':')[0]).not.toBe(cursor.split(':')[0]);
    const restored = await facts(); expect(restored.events.slice(0, before.events.length)).toEqual(before.events);
    expect(restored.run.nodes.first!.publishedCommit).toBe(prior);
    expect(restored.run.nodes.second!.interruptedAt).toBeTruthy();
    const history = await request(route + '/events'); expect(history.length).toBeGreaterThan(0);
    const resume = () => request(route + '/resume', {});
    await Promise.all(Array.from({ length: 4 }, resume));
    await wait(async () => expect((await facts()).events.some(e => e.nodeId === 'gate' && e.type === 'approval.requested')).toBe(true));
    expect((await facts()).events.filter(e => e.type === 'run.resumed')).toHaveLength(1);
    expect((await facts()).events.filter(e => e.type === 'node.completed' && e.nodeId === 'first-review')).toHaveLength(1);
    await request(route + '/nodes/gate/approval', { expectedApprovalId:(await request(route)).pendingApprovals[0].id, decision: 'approve', actor: 'fixture operator' });
    const head = () => git(repo, 'rev-parse', 'refs/heads/run/' + id);
    const refHistory = () => git(repo, 'reflog', 'show', '--format=%H %gs', 'refs/heads/run/' + id);
    await wait(async () => expect(await readFile(join(base, 'pre-journal-commit'), 'utf8')).toEqual(head()));
    expect((await facts()).events.filter(e => e.type === 'node.merged')).toHaveLength(0);
    const beforeCrash = head(), beforeReflog = refHistory();
    expect(beforeReflog).not.toBe('');
    await host.kill(); host = undefined;
    host = await boot(base, 'finish');
    await Promise.all([resume(), resume()]);
    await wait(async () => expect((await facts()).run.completedAt).toBeTruthy());
    expect(head()).toBe(beforeCrash);
    expect(refHistory()).toBe(beforeReflog); // even same-second duplicate merge with identical SHA would change the reflog
    const commit = head(); expect(git(repo, 'show', commit + ':second.txt')).toBe('second');
    await Promise.all([resume(), resume()]);
    const final = await facts();
    expect(final.events.filter(e => e.type === 'node.merged' && e.nodeId === 'release')).toHaveLength(1);
    expect(final.events.filter(e => e.type === 'run.completed')).toHaveLength(1);
    expect(final.events.filter(e => e.type === 'node.started' && e.nodeId === 'second')).toHaveLength(2);
    expect(head()).toBe(commit);
    expect((await readFile(join(base, 'calls'), 'utf8')).trim().split('\n')).toEqual(['first','first-review','second','second','second-review']);
  } finally { await host?.kill(); await rm(base, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }); }
}, 120_000);

it.each(['published', 'pre-receipt', 'pre-ref', 'changed-ref', 'changed-base', 'dirty-worktree', 'changed-input'])('recovers Git publication after hard exit (%s) without repeating the producer', async phase => {
  const base = await mkdtemp(join(tmpdir(), 'wo-publish-')), repo = join(base, 'repo');
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  async function post(path: string, data: object) {
    const response = await fetch(host!.url + path, { method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify(data),signal:AbortSignal.timeout(15000) });
    const body = await response.text();
    expect(response.ok,body).toBe(true);
    return JSON.parse(body);
  }
  try {
    execFileSync('git',['init','-q',repo]);
    git(repo,'config','user.name','Recovery Fixture');
    git(repo,'config','user.email','fixture@example.invalid');
    git(repo,'-c','commit.gpgsign=false','commit','--allow-empty','-qm','seed');
    host = await boot(base, phase === 'published' || phase === 'pre-ref' ? phase : 'pre-receipt');
    const run = await post('/api/runs',{workspaceRoot:repo,title:cases.title,goal:'Save first.txt',dag:cases,
      implementAgentId:'codex',reviewAgentId:'codex',concurrency:1,artifactGate:'nonempty-files-v1'});
    const checkpoint = await vi.waitFor(async () => JSON.parse(await readFile(join(base,'checkpoint'),'utf8')),
      {timeout:20000,interval:80});
    expect(checkpoint.nodeId).toBe('first');
    const ref = 'refs/orchestrator/published/' + run.id + '/first/commit';
    const baseRef = 'refs/orchestrator/node-base/' + run.id + '/first';
    const branch = 'refs/heads/node/' + run.id + '/first';
    const originalBase = git(repo, 'rev-parse', baseRef);
    expect(git(repo, 'rev-parse', branch)).toBe(checkpoint.commit);
    if (phase === 'pre-ref') expect(git(repo, 'for-each-ref', ref)).toBe('');
    else expect(git(repo, 'rev-parse', ref)).toBe(checkpoint.commit);
    await host.kill();
    if (phase === 'changed-ref') git(repo, 'update-ref', ref, 'HEAD', checkpoint.commit);
    if (phase === 'changed-base') git(repo, 'update-ref', baseRef, checkpoint.commit, originalBase);
    const worktree = git(repo, 'for-each-ref', '--format=%(worktreepath)', branch);
    if (phase === 'dirty-worktree') await writeFile(join(worktree,'first.txt'), 'manual change');
    host = await boot(base,'restored');
    const path='/api/runs/'+run.id;
    const read=async()=> (await (await fetch(host!.url+path)).json() as {nodes:unknown[]}).nodes[0];
    const facts = async () => (await (await fetch(host!.url + '/fixture/facts/' + run.id)).json()) as Facts;
    const receipts = async () => (await facts()).events.filter(e => e.nodeId === 'first' && e.type === 'node.published');
    expect(await receipts()).toHaveLength(phase === 'published' ? 1 : 0);
    if (phase === 'published') expect(await read()).toMatchObject({pendingPublication:checkpoint.commit});
    else {
      expect(await read()).not.toHaveProperty('pendingPublication');
      const first = (await facts()).run.nodes.first!;
      expect(first).toMatchObject({ publication: { prepared: {
        commit: checkpoint.commit, fingerprint: checkpoint.fingerprint, base: originalBase, previous: null,
        attempt: 0,
      } } });
    }
    if (phase === 'changed-input') {
      await post(path+'/nodes/first/messages', {text:'Change the requested deliverable',applyOnNextRun:true});
    }
    await post(path+'/resume',{});
    if (['changed-ref', 'changed-base', 'dirty-worktree', 'changed-input'].includes(phase)) {
      await vi.waitFor(async()=>expect(await read()).toMatchObject({status:'failed'}),{timeout:15000,interval:100});
      expect(git(repo, 'rev-parse', ref)).toBe(phase === 'changed-ref' ? originalBase : checkpoint.commit);
      expect(git(repo, 'rev-parse', baseRef)).toBe(phase === 'changed-base' ? checkpoint.commit : originalBase);
      if (phase === 'dirty-worktree') expect(await readFile(join(worktree,'first.txt'),'utf8')).toBe('manual change');
      expect(await receipts()).toHaveLength(0);
    } else {
      await vi.waitFor(async()=>expect(await read()).toMatchObject({
        publishedCommit:checkpoint.commit,status:'completed',verification:{status:'passed',commit:checkpoint.commit}
      }),{timeout:15000,interval:100});
      expect(await receipts()).toHaveLength(1);
      expect(git(repo,'rev-parse',ref)).toBe(checkpoint.commit);
    }
    expect(git(repo, 'rev-parse', branch)).toBe(checkpoint.commit);
    const calls=(await readFile(join(base,'calls'),'utf8')).trim().split('\n');
    expect(calls.filter(id=>id==='first')).toHaveLength(1);
  } finally {
    await host?.kill();
    await rm(base,{recursive:true,force:true,maxRetries:4});
  }
},60000);
