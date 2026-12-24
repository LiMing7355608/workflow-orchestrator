import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { RuntimeSession, safeLog } from '../src/app-runtime-session.js';
import type { RuntimePlan } from '../src/app-runtime-plan.js';

it('safeLog preserves loopback URLs while still redacting local filesystem paths', () => {
  expect(safeLog('Open http://127.0.0.1:8000/')).toBe('Open http://127.0.0.1:8000/');
  expect(safeLog('Fetching https://registry.npmjs.org/opt/pkg')).toBe('Fetching https://registry.npmjs.org/opt/pkg');
  expect(safeLog('Read /Users/alice/notes.txt')).toBe('Read <本地路径>');
  expect(safeLog('Read C:\\Users\\alice\\notes.txt')).toBe('Read <本地路径>');
});

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(), spawn,
}));

it.each(['stop', 'timeout'])('does not wait for a backend port after pip cancellation: %s', async cause => {
  const plan: RuntimePlan = { kind: 'fastapi', commands: [], requirements: [], blockers: [], environment: { platform: 'test', tools: [] } };
  const session = new RuntimeSession({ ...plan, runId: 'test', revision: 'test', commit: 'a'.repeat(40) }, 'test');
  const installer = new Promise<EventEmitter>(resolve => {
    spawn.mockReset().mockImplementation((_command: string, args: string[]) => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      if (args.includes('pip')) resolve(child);
      else queueMicrotask(() => child.emit('close', 0));
      return child;
    });
  });
  vi.useFakeTimers();
  try {
    session.start({ plan, python: { dir: '', python: 'mock', module: 'main:app', dependencies: [] } },
      new Map(), 'http://127.0.0.1', () => true);
    const pip = await installer;
    if (cause === 'timeout') await vi.advanceTimersByTimeAsync(240_000);
    const stopped = session.stop();
    pip.emit('close', null);
    await vi.advanceTimersByTimeAsync(0);
    const pending = vi.getTimerCount();
    // Always give a regressed session the chance to dispose of its temporary directory.
    await vi.advanceTimersByTimeAsync(30_000);
    await stopped;
    expect(pending).toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(session.active).toBe(false);
    expect(session.status.state).toBe(cause === 'stop' ? 'stopped' : 'failed');
    if (cause === 'timeout') expect(session.status.error).toContain('安装依赖超时');
  } finally { vi.useRealTimers(); }
});
