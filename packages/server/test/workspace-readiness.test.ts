import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { buildApp, type AppContext } from '../src/app.js';

it('previews a new, existing and blocked workspace without writing or running project scripts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-readiness-'));
  let ctx: AppContext | undefined;
  try {
    vi.stubEnv('AGENT_RUNNER', 'mock');
    vi.stubEnv('AGENT_WORKSPACE', 'temp');
    const target = join(root, 'project');
    const lock = join(root, 'not-a-directory');
    await mkdir(target);
    await writeFile(lock, 'file');
    await writeFile(join(target, 'package.json'), '{"scripts":{"preinstall":"exit 88"}}');
    await writeFile(join(target, 'requirements.txt'), '');
    ctx = await buildApp({ logPath: join(root, 'journal.jsonl'), logger: false });
    const fetch = async (workspaceRoot: string) => {
      const response = await ctx!.app.inject({ method: 'POST', url: '/api/workspace/readiness', payload: { workspaceRoot } });
      expect(response.statusCode).toBe(200);
      return response.json().checks;
    };
    expect(await fetch(join(root, 'new', 'nested'))).toMatchObject([{ status: 'notice' }]);
    expect(existsSync(join(root, 'new'))).toBe(false);
    expect(await fetch(target)).toMatchObject([
      { label: '目标目录', status: 'observed' },
      { label: 'Git', status: 'notice' },
      { label: 'Node.js 依赖', status: 'notice' },
      { label: 'Python 依赖', status: 'notice' },
    ]);
    expect(await fetch(lock)).toMatchObject([{ status: 'blocked' }]);
    expect(await fetch(join(lock, 'child'))).toMatchObject([{ status: 'blocked' }]);
    expect(await fetch('relative')).toMatchObject([{ status: 'blocked' }]);
    expect(existsSync(join(target, '.git'))).toBe(false);
    expect(existsSync(join(target, 'node_modules'))).toBe(false);
    expect(existsSync(join(target, '.workflow-orchestrator'))).toBe(false);
  } finally {
    await ctx?.app.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
  }
}, 15_000);
