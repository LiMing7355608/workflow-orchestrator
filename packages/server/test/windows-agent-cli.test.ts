import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { findWindowsAgentCli } from '../src/probe.js';

const roots: string[] = [];

async function locations() {
  const userHome = await mkdtemp(join(tmpdir(), 'agent-clis-'));
  roots.push(userHome);
  return { userHome, roaming: join(userHome, 'Roaming'), local: join(userHome, 'Local'), arch: 'x64' };
}

async function file(path: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '');
  return path;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

it('finds the newest complete OpenCode Desktop CLI for the Windows architecture', async () => {
  const target = await locations();
  const cli = join(target.roaming, 'ai.opencode.desktop', 'cli');
  const executable = 'opencode-cli.exe';
  await file(join(cli, '2.9.2-x64', executable));
  const expected = await file(join(cli, '2.10.1-x64', executable));
  await file(join(cli, '3.0.0-arm64', executable));
  await mkdir(join(cli, '2.11.0-x64'), { recursive: true });
  expect(await findWindowsAgentCli('opencode', target)).toBe(expected);
});

it('finds CodeBuddy in the user npm directory after the desktop process inherits an old PATH', async () => {
  const target = await locations();
  await file(join(target.local, 'CodeBuddy CN', 'bin', 'buddycn.cmd'));
  expect(await findWindowsAgentCli('codebuddy', target)).toBeUndefined();
  const expected = await file(join(target.roaming, 'npm', 'codebuddy.cmd'));
  expect(await findWindowsAgentCli('codebuddy', target)).toBe(expected);
  const deepseek = await file(join(target.roaming, 'npm', 'dsh.cmd'));
  expect(await findWindowsAgentCli('dsh', target)).toBe(deepseek);
});
