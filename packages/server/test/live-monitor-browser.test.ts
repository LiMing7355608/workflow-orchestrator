import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { createAgentEventRelay, createParser } from '@orchestrator/core';

/** Opt-in: uses a local Chromium browser and the already built production web assets. */
it.skipIf(!process.env.WORKFLOW_TEST_CHROMIUM)('browser applies the running output without refetching the run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-live-browser-'));
  vi.stubEnv('AGENT_DATA_DIR', root);
  vi.stubEnv('AGENT_ARTIFACT_DIR', join(root, 'artifacts'));
  vi.stubEnv('AGENT_RUNNER', 'mock');
  vi.stubEnv('AGENT_WORKSPACE', 'temp');
  const webRoot = resolve(process.cwd(), '../web/dist');
  const { app, store } = await buildApp({ logPath: join(root, 'events.jsonl'), logger: false, catalog: [], webRoot });
  let browser: ReturnType<typeof spawn> | undefined;
  let socket: WebSocket | undefined;
  try {
    const runId = 'run-live-browser';
    const at = new Date().toISOString();
    await store.emit({ type: 'run.created', at, runId, run: {
      id: runId, title: 'Live streaming check', summary: '', goal: 'Isolated harmless fixture', workspaceRoot: root,
      specVersion: 'v1', stage: 'execute', createdAt: at, nodeOrder: ['sample'],
      nodes: { sample: { id: 'sample', title: 'Sample task', description: '', type: 'implement', dependsOn: [],
        agentId: 'codex', attempts: 0, maxAttempts: 1, files: [] } },
    } });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const profile = join(root, 'browser');
    const route = base + '/runs/' + runId + '?view=monitor';
    browser = spawn(process.env.WORKFLOW_TEST_CHROMIUM!, ['--headless=new', '--disable-gpu',
      '--disable-background-timer-throttling', '--remote-debugging-port=0', '--no-first-run',
      '--user-data-dir=' + profile, route], { windowsHide: true, stdio: 'ignore' });
    const until = async <T>(fn: () => Promise<T>, timeout = 8000): Promise<NonNullable<T>> => {
      const expires = Date.now() + timeout;
      let issue: unknown;
      while (Date.now() < expires) {
        try { const next = await fn(); if (next) return next as NonNullable<T>; } catch (error) { issue = error; }
        await sleep(25);
      }
      throw new Error('Browser fixture did not become ready: ' + String(issue ?? 'timed out'));
    };
    const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\s+/)[0]);
    const tab = await until(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json() as { url: string; webSocketDebuggerUrl: string }[])
      .find((t: { url: string; webSocketDebuggerUrl?: string }) => t.url === route && t.webSocketDebuggerUrl));
    const ws = (socket = new WebSocket(tab.webSocketDebuggerUrl));
    await new Promise<void>((res, rej) => {
      ws.addEventListener('open', () => res(), { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    let id = 0;
    const evaluate = <T>(expression: string): Promise<T> => new Promise((res, rej) => {
      const current = ++id;
      const listener = (e: MessageEvent) => {
        const m = JSON.parse(e.data);
        if (m.id !== current) return;
        ws.removeEventListener('message', listener);
        m.error || m.result.exceptionDetails ? rej(new Error(JSON.stringify(m.error ?? m.result.exceptionDetails))) : res(m.result.result.value);
      };
      ws.addEventListener('message', listener);
      ws.send(JSON.stringify({ id: current, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    await until(() => evaluate<boolean>('!!document.querySelector(".monitor-timeline")'));
    await store.emit({ type: 'node.started', at: new Date().toISOString(), runId, nodeId: 'sample' });
    await sleep(450);
    const snapshots = 'performance.getEntriesByType("resource").filter(e => new URL(e.name).pathname === "/api/runs/' + runId + '").length';
    const before = await evaluate<number>(snapshots);
    await evaluate(`(() => { window.seen = {}; new MutationObserver(() => {
      const text = document.body.textContent || '';
      for (const token of (text.match(/STREAMPING[0-9][0-9]X/g) || []))
        window.seen[token] ??= Date.now();
    }).observe(document.body, { childList: true, subtree: true, characterData: true }); return true; })()`);
    const relay = createAgentEventRelay({ emit: (event) => store.emit(event), now: () => new Date().toISOString() },
      { runId, nodeId: 'sample', agentId: 'codex' });
    const parser = createParser('codex-json');
    const times: number[] = [];
    for (let i = 0; i < 20; ++i) {
      const token = 'STREAMPING' + String(i).padStart(2, '0') + 'X';
      const start = Date.now();
      const chunk = ' ' + token + ' ';
      const record = i === 4 ? { type: 'orchestrator.public_summary', text: chunk } :
        { type: 'item.updated', item: { type: 'agent_message', text: chunk } };
      relay.forward(parser.push(JSON.stringify(record) + '\n'));
      const shown = await until(() => evaluate<number>('window.seen[' + JSON.stringify(token) + ']'));
      times.push(shown - start);
    }
    await relay.flush();
    const after = await evaluate<number>(snapshots);
    expect(after).toBe(before);
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(0.95 * times.length) - 1]!;
    console.log('LIVE_EVENT_TO_DOM', { samples: times.length, p95, maximum: sorted.at(-1), extraRunSnapshots: after - before });
    expect(p95).toBeLessThanOrEqual(200);
  } finally {
    socket?.close();
    if (browser?.pid && browser.exitCode === null) browser.kill();
    await app.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}, 30000);
