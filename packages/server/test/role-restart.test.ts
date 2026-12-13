import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

async function boot(base: string, phase: string) {
  const child = fork(fileURLToPath(new URL('./role-restart.host.ts', import.meta.url)), [base, phase], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
  });
  let errorLog = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { errorLog = (errorLog + chunk).slice(-4000); });
  const exited = once(child, 'exit');
  const kill = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  };
  const timeout = setTimeout(() => child.kill('SIGKILL'), 12_000);
  try {
    const url = await Promise.race([
      once(child, 'message').then(([msg]) => String(msg.url)),
      exited.then(() => { throw Error('Fixture exited before startup: ' + errorLog); }),
    ]);
    return { url, kill };
  } catch (error) { await kill(); throw error; }
  finally { clearTimeout(timeout); }
}

it('restores the shown answer across hard process death without replaying the model call or accepting a torn suffix', async () => {
  const base = await mkdtemp(join(tmpdir(), 'wo-role-crash-'));
  const request = { requestId: randomUUID(), expectedAgentId: 'codex', text: '第一条问题' };
  const turnId = 'role-product-' + request.requestId;
  const path = '/api/runs/role-crash/roles/product/messages';
  let host: Awaited<ReturnType<typeof boot>> | undefined;
  const get = async (url = path) => {
    const response = await fetch(host!.url + url, { signal: AbortSignal.timeout(3000) });
    expect(response.status).toBe(200);
    return response.json();
  };
  const submit = async (payload = request, expectedStatus = 202) => {
    const response = await fetch(host!.url + path, { method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    expect(response.status).toBe(expectedStatus);
    return response.json();
  };
  const wire = new AbortController();
  const timer = setTimeout(() => wire.abort(), 15_000);
  const complete = '第一段，第二段。';
  try {
    host = await boot(base, 'first');
    const stream = await fetch(host.url + '/events', { signal: wire.signal });
    const reader = stream.body!.getReader();
    const receipt = await submit();
    expect(receipt).toEqual({ turnId, accepted: true });
    const decoder = new TextDecoder();
    let sse = '';
    while (!sse.includes(complete)) {
      const result = await reader.read();
      if (result.done) throw Error('SSE closed before showing the second fragment');
      sse += decoder.decode(result.value, { stream: true });
    }
    expect(sse).toContain('rolePreview');
    expect(sse).not.toContain('PRIVATE_THINKING_FIXTURE');
    const journal = join(base, 'role-crash', 'events.jsonl');
    const stored = await readFile(journal, 'utf8');
    expect(stored).toContain('"offset":3,"text":"，第二段。"');
    expect(stored).not.toContain('PRIVATE_THINKING_FIXTURE');
    await host.kill();
    host = undefined;
    wire.abort();
    // Recreate the power-loss edge where the next not-yet-published record was only partly written.
    const trustedBackup = await readFile(journal);
    await appendFile(journal, '{"type":"role.preview","text":"NOT_COMMITTED', 'utf8');
    const damaged = await readFile(journal);

    host = await boot(base, 'second');
    expect(await submit(request, 409)).toMatchObject({ error: 'run_recovery_required' });
    expect(await submit({ ...request, requestId: randomUUID() }, 409)).toMatchObject({ error: 'run_recovery_required' });
    expect(await get()).toMatchObject({ pending: false, messages: [
      { role: 'user', turnId, interrupted: true, savedPartial: complete },
    ] });
    expect(await get(path.replace('product', 'review'))).toMatchObject({ messages: [] });
    expect((await readFile(join(base, 'calls'), 'utf8')).trim()).toBe(turnId);

    expect(await readFile(journal)).toEqual(damaged);
    await host.kill();
    host = undefined;
    // Restore the verified fixture backup offline, never repair the live journal from the reader.
    await writeFile(journal, trustedBackup);
    host = await boot(base, 'second');
    for (const result of await Promise.all(Array.from({ length: 6 }, () => submit()))) expect(result).toEqual(receipt);
    const next = { ...request, requestId: randomUUID(), text: '新的独立问题' };
    const nextId = 'role-product-' + next.requestId;
    await submit(next);
    await vi.waitFor(async () => expect(await get()).toMatchObject({ pending: false, messages: [
      { role: 'user', turnId, interrupted: true, savedPartial: complete },
      { role: 'user', turnId: nextId },
      { role: 'agent', turnId: nextId, text: '下一条问题的完整答复。' },
    ] }));
    await host.kill();
    host = await boot(base, 'third');
    expect(await submit(next)).toEqual({ turnId: nextId, accepted: true });
    expect(await get()).toMatchObject({ pending: false, messages: [
      { role: 'user', turnId, interrupted: true, savedPartial: complete },
      { role: 'user', turnId: nextId },
      { role: 'agent', turnId: nextId, text: '下一条问题的完整答复。' },
    ] });
    expect((await readFile(join(base, 'calls'), 'utf8')).trim().split('\n')).toEqual([turnId, nextId]);
  } finally {
    clearTimeout(timer);
    wire.abort();
    await host?.kill();
    const resolved = await realpath(base);
    if (dirname(resolved) === await realpath(tmpdir())) await rm(resolved, { recursive: true, force: true });
  }
}, 45_000);
