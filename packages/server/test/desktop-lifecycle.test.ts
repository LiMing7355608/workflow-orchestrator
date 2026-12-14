import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

const cwd = fileURLToPath(new URL('../', import.meta.url));

it.each(['while starting', 'with an open event stream'])(
  'a desktop disconnect %s releases its own data lock and exits cleanly',
  async when => {
    const root = await mkdtemp(join(tmpdir(), 'wo-desktop-close-'));
    const lock = join(root, 'orchestrator.lock');
    const child = fork(join(cwd, 'src/main.ts'), {
      cwd, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env, ORCHESTRATOR_DESKTOP_CREDENTIALS: '1', HOST: '127.0.0.1', PORT: '0',
        AGENT_RUNNER: 'mock', AGENT_WORKSPACE: 'temp', AGENT_DATA_DIR: root, AGENT_TARGET_DIR: root,
        EVENT_LOG_PATH: join(root, 'events.jsonl'), PROCESS_DIR: join(root, 'processes'), LOCK_PATH: lock,
        AGENT_WORKTREE_DIR: join(root, 'worktrees'), AGENT_ARTIFACT_DIR: join(root, 'artifacts'),
      },
    });
    let logs = '';
    child.stdout!.setEncoding('utf8').on('data', data => { logs += data; });
    child.stderr!.resume();
    const exited = once(child, 'exit');
    const controller = new AbortController();
    try {
      if (when === 'with an open event stream') {
        await vi.waitFor(() => expect(logs).toContain('server listening on'), { timeout: 20_000 });
        const record = JSON.parse(await readFile(join(root, 'running.json'), 'utf8'));
        expect(record.pid).toBe(child.pid);
        expect(JSON.parse(await readFile(lock, 'utf8')).pid).toBe(child.pid);
        const response = await fetch(record.url + '/events', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        expect(response.headers.get('content-type')).toContain('text/event-stream');
        await response.body!.getReader().read();
      }
      child.disconnect();
      await vi.waitFor(() => expect(child.exitCode ?? child.signalCode).not.toBeNull(), { timeout: 20_000 });
      expect(await exited).toEqual([0, null]);
      // stdout may drain after exit; an already-disconnected IPC pipe need not emit close.
      await vi.waitFor(() => expect(logs.match(/desktop-disconnect/g)).toHaveLength(1));
      expect(existsSync(lock)).toBe(false);
    } finally {
      controller.abort();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 50_000);
