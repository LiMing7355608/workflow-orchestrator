import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRunner } from '@orchestrator/core';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';

it('acknowledges stored role messages, reconnects to public preview, and never redispatches the same request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'workflow-role-wire-'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  vi.stubEnv('AGENT_WORKTREE_DIR', join(dir, 'worktrees'));
  const logPath = join(dir, 'events.jsonl');
  const runId = 'role-wire';
  const url = '/api/runs/' + runId + '/roles/product/messages';
  const request = { requestId: randomUUID(), text: '核对需求', expectedAgentId: 'codex' };
  const turnId = 'role-product-' + request.requestId;
  let calls = 0;
  let next!: () => void;
  let finish!: () => void;
  const nextChunk = new Promise<void>(r => { next = r; });
  const endReply = new Promise<void>(r => { finish = r; });
  const runner: AgentRunner = {
    async run(_job, chunk) {
      calls++;
      const send = (value: object) => chunk(JSON.stringify(value) + '\n');
      send({ type: 'agent_reasoning', message: 'PRIVATE_REASONING' });
      send({ type: 'other', unexpected: 'PRIVATE_UNKNOWN_FIELD' });
      send({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'PRIVATE_TOOL_RESULT' } });
      send({ type: 'item.updated', item: { type: 'agent_message', text: '第一段' } });
      await nextChunk;
      send({ type: 'item.updated', item: { type: 'agent_message', text: '，然后第二段。' } });
      await endReply;
      send({ type: 'turn.completed', last_agent_message: '第一段，然后第二段。' });
      return { ok: true, exitCode: 0, output: '第一段，然后第二段。' };
    },
  };
  const wire = new AbortController();
  let ctx: Awaited<ReturnType<typeof buildApp>> | undefined;
  let pump: Promise<void> | undefined;
  try {
    ctx = await buildApp({ logPath, runner, logger: false });
    let { app, store } = ctx;
    const at = new Date().toISOString();
    await store.emit({ type: 'run.created', runId, at, run: {
      id: runId, title: '角色对话传输', goal: '离线测试', summary: '', specVersion: 'v1.0',
      stage: 'execute', workspaceRoot: dir, createdAt: at, nodeOrder: [], nodes: {}, plannerAgentId: 'codex',
    } });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const sse = await fetch(base + '/events', { signal: wire.signal });
    let seen = '';
    pump = (async () => {
      const reader = sse.body!.getReader();
      const decoder = new TextDecoder();
      try { for (;;) {
        const item = await reader.read();
        if (item.done) break;
        seen += decoder.decode(item.value, { stream: true });
      } } catch (e) { if (!wire.signal.aborted) throw e; }
    })();
    const submit = (payload = request) => app.inject({ method: 'POST', url, payload });
    const responses = await Promise.all(Array.from({ length: 6 }, () => submit()));
    for (const r of responses) {
      expect(r.statusCode, r.body).toBe(202);
      expect(r.json()).toEqual({ turnId, accepted: true });
    }
    expect((await submit({ ...request, text: '替换正文' })).statusCode).toBe(409);
    expect((await submit({ ...request, requestId: randomUUID() })).statusCode).toBe(409);
    await vi.waitFor(() => expect(seen).toContain('第一段'));
    expect(seen).not.toMatch(/PRIVATE_REASONING|PRIVATE_UNKNOWN_FIELD|PRIVATE_TOOL_RESULT/);
    expect((await app.inject(url)).json()).toMatchObject({
      pending: true, preview: { turnId, text: '第一段' },
      messages: [{ role: 'user', text: request.text, turnId }],
    });
    wire.abort();
    await pump;
    next();
    await vi.waitFor(async () => {
      const snapshot = await (await fetch(base + url)).json();
      expect(snapshot).toMatchObject({ preview: { text: '第一段，然后第二段。' } });
    });
    const resent = await fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
    expect(resent.status).toBe(202);
    expect(await resent.json()).toEqual({ turnId, accepted: true });
    expect(calls).toBe(1);
    expect((await app.inject(url.replace('product', 'review'))).json()).toMatchObject({ messages: [] });
    finish();
    await vi.waitFor(async () => expect((await app.inject(url)).json()).toMatchObject({
      pending: false, messages: [
        { role: 'user', turnId, text: request.text },
        { role: 'agent', turnId, text: '第一段，然后第二段。' },
      ],
    }));
    const interrupted = { ...request, requestId: randomUUID(), text: '已落盘但进程退出' };
    const interruptedId = 'role-product-' + interrupted.requestId;
    const author = (await app.inject(url)).json().messages[0].author;
    await store.emit({ type: 'role.message', at, runId, scope: 'product', role: 'user',
      id: randomUUID(), turnId: interruptedId, agentId: 'codex', author, text: interrupted.text });
    await app.close();
    ctx = await buildApp({ logPath, runner, logger: false });
    ({ app, store } = ctx);
    expect((await submit()).statusCode).toBe(202);
    expect((await submit(interrupted)).statusCode).toBe(202);
    const recovered = (await app.inject(url)).json();
    expect(recovered.preview).toBeUndefined();
    expect(recovered.messages).toHaveLength(3);
    expect(recovered.messages[2]).toMatchObject({ turnId: interruptedId, interrupted: true });
    expect(calls).toBe(1);
  } finally {
    wire.abort();
    next(); finish();
    await pump;
    await ctx?.app.close();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 15000);
