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
    await writeFile(join(target, 'package.json'), '{"packageManager":"pnpm@10.0.0","scripts":{"test":"exit 88"}}');
    await writeFile(join(target, 'requirements.txt'), '');
    ctx = await buildApp({ logPath: join(root, 'journal.jsonl'), logger: false });
    const fetch = async (workspaceRoot: string) => {
      const response = await ctx!.app.inject({ method: 'POST', url: '/api/workspace/readiness', payload: { workspaceRoot } });
      expect(response.statusCode).toBe(200);
      return response.json().checks;
    };
    expect(await fetch(join(root, 'new', 'nested'))).toMatchObject([{ status: 'notice' }]);
    expect(existsSync(join(root, 'new'))).toBe(false);
    await writeFile(join(target, 'package-lock.json'), '{}');
    const checks = await fetch(target);
    expect(checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '目标目录', status: 'observed', detail: expect.stringContaining('未试写') }),
      expect.objectContaining({ label: 'Git', status: 'notice' }),
      expect.objectContaining({ label: 'Node.js 运行时', detail: expect.stringContaining('没有运行命令') }),
      expect.objectContaining({ label: '依赖锁文件', status: 'notice', detail: expect.stringContaining('不一致') }),
      expect.objectContaining({ label: 'Node.js 依赖', status: 'notice' }),
      expect.objectContaining({ label: 'Python 运行时', detail: expect.stringContaining('未启动解释器') }),
      expect.objectContaining({ label: 'Python 依赖', status: 'notice' }),
      expect.objectContaining({ label: '验收入口', status: 'observed', detail: expect.stringContaining('test 脚本') }),
    ]));
    const frontend = join(target, 'frontend');
    await mkdir(frontend);
    await writeFile(join(frontend, 'package.json'), '{"packageManager":"pnpm@10.0.0"}');
    await writeFile(join(frontend, 'pnpm-lock.yaml'), '');
    await writeFile(join(frontend, 'test.html'), '');
    expect(await fetch(target)).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '前端 · 依赖锁文件', status: 'observed' }),
      expect.objectContaining({ label: '验收入口', status: 'observed', detail: expect.stringContaining('前端 · test.html') }),
    ]));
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
